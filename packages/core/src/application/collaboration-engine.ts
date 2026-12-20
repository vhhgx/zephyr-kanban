import { cardProjectId } from '../domain/card.js'
import { existsSync, realpathSync } from 'node:fs'
import { posix, relative, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { AgentAdapter, AgentRunOptions } from '../domain/agent.js'
import { capabilitiesOf } from '../domain/agent.js'
import type { Card, ReviewFixBatch } from '../domain/card.js'
import type { Project } from '../domain/project.js'
import { invariant } from '../domain/errors.js'
import type { WorkflowEngine, OrchestrationOutcome } from './workflow-engine.js'
import {
  CollaborationStore,
  sameRepository,
  writePermissionFailure,
  criteria,
  strings,
  type Flow,
  type Part,
  type Phase,
  type Plan,
  type Step,
  type Reason,
} from './collaboration-store.js'
import {
  CollaborationConfig,
  parseBlock,
  digest,
  type Block,
  type Config,
  type Template,
} from './collaboration-config.js'
import { WorktreePool } from './worktree-pool.js'
import { checkMergeChoice, mergeHold, readMergeRefs, type MergeChoice, type DeliveryPlan } from './git/delivery.js'
import { mergePreflight } from './git/rehearsal.js'
import { git as readGit } from './git/runner.js'
import { integrateRefs } from './git/branches.js'
import { hasReviewEvidence, withReviewSnapshot } from './review-snapshot.js'
import { environmentProblem, pendingSuiteNote, requestedChecks, type TargetedCheck } from './verification-policy.js'
import { git, head, inspectProject, snapshot, read, testFile, weaker, verify, type Snapshot, type Level } from './verification.js'
import { extractReferencedFilePaths, requestedAuditDocument } from './code-context-extractor.js'
import { linkedRegressionTests, namedTest, needsTests } from './regression-tests.js'
import { matchesAny, scopesOverlap, outOfScope } from './path-scope.js'
import {
  DANGEROUS_PERMISSION_MODES,
  branchMergeDefaults,
  isDangerousPermissionMode,
  MASTER_ADAPTER_KEY,
  MASTER_MODEL_KEY,
  ORCHESTRATION_MAX_WORKERS_KEY,
  orchestrationAllowsDangerousPermissionModes,
} from './settings-service.js'

interface TestScopeRequest {
  group: string
  base: string
  step: string
  files: string[]
  allow: string
}

interface ScopeReview {
  step: string
  files: string[]
  requested?: boolean
  writes?: string[]
}

class Pause extends Error {}
interface AgentQuestion {
  kind: string
  question: string
  options: string[]
  blocking: boolean
  scopeFiles?: unknown
}
class DocumentRequest extends Pause {
  constructor(readonly question: AgentQuestion) { super() }
}
class Failure extends Error {
  constructor(
    readonly reason: Reason,
    message: string,
  ) {
    super(message)
  }
}
interface Context {
  card: Card
  project: Project
  flow: Flow
  cfg: Config
  group: string
  signal: AbortSignal
  adapter: string
  lead: string
  cwd: string
  source: Card
  base: string
  files: string[]
  model?: string
  permissionMode?: string
  resumedWip?: boolean
  parkedBase?: string
  parkedFiles?: string[]
  checksPassed?: number
  reviewSnapshot?: boolean
  verificationBaseline?: Snapshot
  delegated?: boolean
}
const runRequested = '由验收器执行并回传结果'
const skipRequested = '继续交付，保留原定验收'
interface LeadVerdict {
  summary: string
  decision: 'pass' | 'rework'
  evidence: string[]
  issues?: unknown[]
}
interface ReviewFinding { step: string; file: string; text: string }

/** 兼容旧版纯文本意见。主审给出的文件用于分配责任，不会追加到写入范围。 */
function reviewFindings(issues: unknown): ReviewFinding[] {
  if (!Array.isArray(issues)) return []
  return issues.map((issue: unknown) => {
    if (typeof issue === 'string') return { step: '', file: '', text: issue.trim() }
    const values = issue && typeof issue === 'object' ? issue as Record<string, unknown> : {}
    const field = (name: string) => typeof values[name] === 'string' ? values[name].trim() : ''
    const step = field('step')
    const file = field('file')
    const line = typeof values.line === 'number' && Number.isSafeInteger(values.line) && values.line > 0 ? ':' + values.line : ''
    const detail = [step, file ? file + line : field('location'), field('description') || field('message'),
      field('reproduction'), field('evidence'), field('suggestion') || field('recommendation')]
    return { step, file, text: detail.filter(Boolean).join(' · ') }
  }).filter(issue => issue.text)
}
function reviewFeedback(verdict: LeadVerdict, findings: ReviewFinding[]) {
  return ['主审要求返工 ' + verdict.summary, ...findings.map(f => '- ' + f.text), ...verdict.evidence].join('\n')
}

function mentionsFile(text: string, path: string) {
  const esc = path.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')
  return new RegExp('(?:^|[^a-zA-Z0-9_./-])' + esc + '(?![a-zA-Z0-9_./-])').test(text)
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const potentialWrites = (step: Step) => [...step.scope, ...(step.testCandidates ?? [])]
const plannedFiles = (plan: Plan) => [...new Set(plan.steps.flatMap(step => step.scope))]
function scopeLimit(count: number, limit: number) {
  return new Failure('scope_limit',
    `计划需要修改 ${count} 个文件，超过单卡上限 ${limit}。请拆分任务，或在「卡片设置」调整本卡文件上限后重试。`)
}
function finishedCheckpoint(flow: Flow) {
  return !!flow.checkpoint?.writes.length && !!flow.plan?.steps.length &&
    flow.plan.steps.every(step => flow.done?.includes(step.key) && flow.checkpoint?.done.includes(step.key))
}
// 仓库根下的同名测试与被测文件属于同一模块，不能因多了一份验收文档而误判跨模块。
function writeModuleCount(files: readonly string[]): number {
  const sources = files.filter(file => !testFile(file))
  return new Set(files.filter(file => file.includes('/') || !namedTest(sources, file)).map(file => file.split('/')[0])).size
}
/** 分支切换/合并安全判定：未跟踪文件里只忽略 kanban 自己的 .zephyr/，其余用户文件仍视为脏。 */
const ZEPHYR_UNTRACKED = /^\?\? \.zephyr(?:\/|$)/
const dirtyTracked = (cwd: string) =>
  git(cwd, 'status', '--porcelain')
    .split('\n')
    .some((line) => line.trim() !== '' && !ZEPHYR_UNTRACKED.test(line))
/** .zephyr/ 是 kanban 私有目录（知识库/工作树），不计入 agent 的写入范围和改动清单。 */
const isZephyrPath = (path: string) => path === '.zephyr' || path.startsWith('.zephyr/')
const validPath = (p: string) =>
  !!p && !p.startsWith('/') && !p.includes('\\') && !p.includes(':') && !p.split('/').includes('..')
// 新协议只读取显式的文件清单。旧提问须完整列出文档，不能从问题背景推断授权范围。
function requestedDocuments(q: AgentQuestion): string[] {
  if (q.kind !== 'implementation' || !q.blocking) return []
  const list = q.scopeFiles !== undefined ? q.scopeFiles :
    /(?:是否|请问)(?:允许|授权|可以)?(?:扩展|扩大)(?:修改|写入|文件)?范围[，,]\s*(?:更新|补充|同步|修改)\s*([^\n？?]+)[？?]$/u
    .exec(q.question)?.[1]?.split(/[、，,]|\s+[和及]\s+/u).map(path => path.trim().replace(/^`(.+)`$/, '$1'))
  if (!strings(list) || !list.length || !list.every(file => validPath(file) && file.endsWith('.md') &&
    file.split('/').every(part => /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(part)))) return []
  return [...new Set(list)]
}
function locate(cwd: string, file: string, symbol?: string) {
  invariant(validPath(file), 'validation', '非法文件路径')
  const path = resolve(cwd, file)
  if (!existsSync(path) || relative(realpathSync(cwd), realpathSync(path)).startsWith('..')) return undefined
  const lines = read(path).split('\n')
  // 规划和复核都定位声明；更早出现的导入、类型引用或子串不是同一个定位点。
  const declaration = /\b(?:class|function|const|def|func|interface)\s+([\w$]+)/
  const index = lines.findIndex(line => {
    const name = line.match(declaration)?.[1]
    return !!name && (!symbol || name === symbol)
  })
  if (symbol && index < 0) return undefined
  const start = Math.max(0, index)
  return {
    file,
    symbol: lines[start]?.match(declaration)?.[1] ?? '',
    line: start + 1,
    endLine: Math.min(start + 5, lines.length),
    hash: digest(lines.slice(start, start + 5).join('\n')),
  }
}
function validContract(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const endpoints = (value as { endpoints?: unknown }).endpoints
  if (endpoints === undefined) return !Object.keys(value).length
  return (
    Array.isArray(endpoints) &&
    endpoints.every(
      (item) =>
        item &&
        typeof item.path === 'string' &&
        item.path.startsWith('/') &&
        item.request &&
        typeof item.request === 'object' &&
        item.response &&
        typeof item.response === 'object' &&
        strings(item.errors),
    )
  )
}
function valid(kind: Block, value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  switch (kind) {
    case 'RUN_PLAN':
      return (
        validContract(v.contract) &&
        Array.isArray(v.steps) &&
        v.steps.length > 0 &&
        v.steps.length <= 50 &&
        v.steps.every(
          (s) =>
            s &&
            ['backend', 'frontend', 'docs', 'test'].includes(s.role) &&
            typeof s.key === 'string' &&
            /^[\w-]+$/.test(s.key) &&
            typeof s.instruction === 'string' &&
            s.instruction.trim() &&
            (s.parallel === undefined || typeof s.parallel === 'boolean') &&
            strings(s.scope) &&
            s.scope.length &&
            s.scope.every(validPath) &&
            strings(s.dependsOn),
        )
      )
    case 'VERDICT':
      return (
        (v.decision === 'pass' || v.decision === 'rework') &&
        strings(v.evidence) &&
        v.evidence.length > 0 &&
        typeof v.summary === 'string'
      )
    case 'QUESTION':
      return (
        ['implementation', 'requirement'].includes(String(v.kind)) &&
        typeof v.question === 'string' &&
        !!v.question.trim() &&
        strings(v.options) &&
        typeof v.blocking === 'boolean'
      )
    case 'LOCATE_MISMATCH':
      return strings([v.target, v.actual, v.reason])
    case 'STEP_REPORT':
      return strings(v.changedFiles) && strings(v.unfinished) && strings(v.assumptions) && strings(v.deviations)
    case 'TRIAGE':
      return (v.mode === 'Solo' || v.mode === 'Lead') && typeof v.reason === 'string'
    case 'TASKS':
      return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((part) => {
          if (
            !part ||
            typeof part.title !== 'string' ||
            typeof part.body !== 'string' ||
            !part.reason ||
            !strings(part.files) ||
            !part.files.every(validPath)
          )
            return false
          try {
            criteria(part.criteria)
          } catch {
            return false
          }
          return part.noAutomation === true || part.criteria.some((item: { type: string }) => item.type === 'command')
        })
      )
    case 'HANDOFF':
      return (
        typeof v.summary === 'string' &&
        !!v.summary.trim() &&
        validContract(v.contract) &&
        strings(v.deviations) &&
        strings(v.remaining)
      )
    default:
      return typeof v.summary === 'string' && !!v.summary.trim()
  }
}
export class CollaborationEngine {
  readonly pool: WorktreePool
  readonly config: CollaborationConfig
  private writers = new Map<string, { project: string; branch: string; files: string[] }>()
  private merging = new Set<string>()
  private integrating = new Set<string>()
  private serialReviews = new Map<string, string>()
  private isolatedReviews = new Map<string, string>()
  private scheduled = new Set<string>()
  private alarms = new Map<string, NodeJS.Timeout>()
  constructor(
    readonly store: CollaborationStore,
    dir: string | null,
    private workflow: WorkflowEngine,
    private adapters: Map<string, AgentAdapter>,
    private schedule: (id: string) => void,
    private complete: (id: string, group: string) => Promise<void>,
    private track: (job: Promise<void>) => void,
  ) {
    store.wake = (project) => this.wake(project)
    this.pool = new WorktreePool(store)
    this.config = new CollaborationConfig(store, dir)
  }
  close() {
    this.pool.close()
    for (const alarm of this.alarms.values()) clearTimeout(alarm)
  }
  private shift(id: string, flow: Flow, phase: Phase, note = '') {
    flow.phase = phase
    flow.note = note
    flow.since = this.store.now()
    if (phase !== 'blocked') delete flow.reason
    this.store.put(id, flow)
  }
  private block(id: string, flow: Flow, reason: Reason, text: string) {
    flow.reason = reason
    this.shift(id, flow, 'blocked', text)
    const attempt = this.store.latest<{ report: { summary?: string } }>(id, 'step_handoff')?.report?.summary
    this.store.comments.add(
      id,
      '[阻塞 ' + reason + '] ' + text.slice(-4000) + (attempt ? '\n上次修改 ' + attempt.slice(0, 500) : ''),
      'system',
    )
  }
  // 外部会话修复后，经原工作树的只读复查送测，旧执行只留历史，不再被恢复或超时唤醒。
  finishReviewedFix(id: string, since: number) {
    const state = this.store.state(id)
    invariant(state && state.since === since && this.store.isWriteBlocked(id, state), 'conflict', '执行状态已变化，请刷新后复查')
    this.store.record(id, 'reviewed_fix', state, state.group)
    this.store.db.prepare('DELETE FROM collaboration_cards WHERE card_id=?').run(id)
    clearTimeout(this.alarms.get(id))
    this.alarms.delete(id)
  }

  private alarm(id: string, minutes: number) {
    clearTimeout(this.alarms.get(id))
    const timer = setTimeout(
      () => {
        const state = this.store.state(id)
        if (state?.phase === 'awaiting_answer') this.block(id, state, 'answer_timeout', '等待回答超时')
        this.alarms.delete(id)
      },
      Math.min(2147483647, Math.max(1, minutes * 60000)),
    )
    this.alarms.set(id, timer)
    timer.unref()
  }
  private adapter(name: string) {
    const adapter = this.adapters.get(name)
    invariant(adapter, 'unavailable', '未配置 CLI ' + name)
    return adapter
  }
  private documentOf(feature: Card) {
    if (feature.type !== 'feature' || !feature.sourceCardId || feature.gitBranch) return null
    const doc = this.store.repo.getCard(feature.sourceCardId)
    return doc?.gitBranch && sameRepository(feature, doc) ? doc : null
  }

  private sharedFeatures(card: Card, flow: Flow) {
    if (!flow.owner || flow.owner !== this.documentOf(card)?.id) return []
    return this.store.repo
      .findCardsBySource(flow.owner, 'feature')
      .filter(
        (peer) =>
          peer.id !== card.id &&
          this.documentOf(peer)?.id === flow.owner &&
          ['dev', 'test', 'release'].includes(peer.columnKey) &&
          this.store.state(peer.id)?.phase !== 'merged',
      )
  }

  private acceptanceGroup(card: Card, source: Card, flow: Flow) {
    const features = [source, ...this.sharedFeatures(source, flow).filter((f) => f.columnKey === 'dev')]
    const siblings = card.parentCardId
      ? features.flatMap((f) => this.store.repo.developmentChildren(f.id))
      : [card]
    return { features, siblings }
  }

  private dependencies(card: Card) {
    const deps = this.store.deps(card.id)
    return deps.filter((id) => {
      const upstream = this.store.repo.getCard(id)
      const phase = this.store.state(id)?.phase
      if (phase === 'merged') return false
      if (!phase && upstream?.columnKey === 'done') return false
      if (
        !card.parentCardId ||
        !upstream?.parentCardId ||
        !sameRepository(card, upstream) ||
        !['verified', 'in_acceptance', 'merging'].includes(phase ?? '')
      )
        return true
      if (upstream.parentCardId === card.parentCardId) return false
      const doc = this.documentOf(this.store.card(card.parentCardId))
      return !doc || !!card.gitBranch || this.store.state(id)?.owner !== doc.id
    })
  }
  private batchHold(card: Card, batch: ReviewFixBatch, states: Record<string, Flow>, files?: string[]) {
    const config = this.config.get(cardProjectId(card), card.id)
    const policy = config.batchFailure
    // 新任务可以先取得只读规划位置。下发写入前必须用明确的文件列表再检查一次。
    const canPlan = policy === 'continue' && files === undefined && !states[card.id]?.plan
    const current = states[card.id]
    const resumed = current?.resumeRequested
    const waiting = current?.waitingForTests
    // 共享分支先验完已写完并明确要求恢复的检查点。后来仅做了只读规划的任务
    // 还没有占用工作树。它的审批保持有效性检查，分支变动后仍须重新核对计划。
    const finishing = policy === 'continue' && batch.mode === 'shared' && resumed && current.wip && finishedCheckpoint(current)
    const amendment = policy === 'continue' && batch.mode === 'shared' && resumed && current.wip &&
      current.approved && current.scopeRetryGroup
      ? this.store.latest<ScopeReview>(card.id, 'scope_review', current.scopeRetryGroup)
      : undefined
    const owner = waiting?.owners.find(id => batch.memberIds.includes(id) && states[id] &&
      !['verified', 'in_acceptance', 'merged'].includes(states[id]!.phase))
    if (waiting && owner) return '等待 #' + this.store.card(owner).cardNumber + ' 修复测试后自动复验 · ' + waiting.files.join('、')
    for (const id of batch.memberIds) {
      const other = states[id]
      if (card.id === id || !other || other.waitingForTests?.owners.includes(card.id)) continue
      // 恢复时等待重新定位或审批的临时提交也占用文件，避免后续任务覆盖它。
      const queuedWip = batch.mode === 'shared' && other.phase === 'waiting' && !!other.wip
      if (!queuedWip && !other.waitingForTests && !['blocked','cancelled','awaiting_answer','awaiting_approval','interrupted'].includes(other.phase)) continue
      const reason = '#' + this.store.repo.getCard(id)?.cardNumber
      if (!queuedWip && policy === 'pause' && !resumed) return '整批暂停，等待 ' + reason + ' 处理完成'
      if (batch.mode === 'independent') continue
      const prospective = other.phase === 'awaiting_approval' && !other.scopeReview && !other.writeBase &&
        !other.wip && !other.done?.length && !other.pendingFiles?.length && !other.checkpoint
      if (finishing && prospective) continue
      const scope = [...(other.writeScope ?? []), ...(other.plan?.steps.flatMap(s => s.scope) ?? []),
        ...(other.pendingFiles ?? this.store.latest<{ files: string[] }>(id, 'actual')?.files ?? [])]
      if (!scope.length && ['awaiting_approval','awaiting_answer'].includes(other.phase))
        return '等待 ' + reason + ' 确认文件范围'
      if (!scope.length) continue
      files ??= states[card.id]?.plan?.steps.flatMap(potentialWrites) ?? this.targetFiles(this.withReviewTasks(card))
      if (!files.length && canPlan) continue
      if (!files.length) return '本项范围未确定，等待 ' + reason + ' 释放文件'
      // 对方只有未执行的计划时，允许在共享分支上串行复用同一个普通测试文件。
      // 带 WIP 的返工须经明确恢复。步骤中途申请文档时还没有检查点，另核对本次已记录的实际写入。
      const recheck = batch.mode === 'shared' && policy === 'continue' && prospective &&
        config.pendingTestFiles === 'recheck'
      const overlap = files.find(file => {
        if (!scopesOverlap([file], scope)) return false
        // 刚获批的文档可以排在未动工的计划之前。另一项开工时仍要核对变更后的基线。
        const exact = scope.includes(file) && !scope.some(path => path !== file && scopesOverlap([file], [path]))
        if (prospective && exact && amendment?.requested && amendment.files.includes(file) &&
          current?.writeScope?.includes(file)) return false
        if (!recheck || !testFile(file) || /[?*]/.test(file) || matchesAny(file, [...config.sensitive, ...config.glue])) return true
        const recorded = current?.checkpoint?.writes.includes(file) || (amendment?.requested && amendment.writes?.includes(file))
        if (current?.wip && !(resumed && current.writeScope?.includes(file) &&
          current.pendingFiles?.includes(file) && recorded)) return true
        return !exact
      })
      if (overlap) return '与 ' + reason + ' 共用 ' + overlap + '，等待该项处理'
    }
    return ''
  }

  // 串行只限制写入者数量。跳过失败项和真正依赖它的任务，不把队列顺序写成依赖链。
  private reviewTurn(parent: string, batch: ReviewFixBatch, states: Record<string, Flow>) {
    const active = this.serialReviews.get(parent)
    if (active) return active
    // 验收退回和整体验证生成的返工任务也必须可以取得写入位置。
    const members = this.store.repo.developmentChildren(parent)
    for (const { id } of members) {
      const state = states[id]
      if (!state) continue
      if (['analyzing', 'running', 'merging'].includes(state.phase)) return id
    }
    for (const card of members) {
      const state = states[card.id]
      if (state && !['waiting', 'rejected'].includes(state.phase)) continue
      if (card.columnKey !== 'dev') continue
      if (this.dependencies(card).length) continue
      if (this.batchHold(card, batch, states)) continue
      return card.id
    }
    return null
  }

  private turnNote(turn: string | null) {
    if (!turn) return '等待依赖或重叠文件释放'
    const current = this.store.repo.getCard(turn)
    return current ? '批次串行，等待 #' + current.cardNumber + ' 完成当前轮次' : '等待批次内的执行位置'
  }

  /** 保留子任务归属，批量执行时将要求一起交给该缺陷的执行者。 */
  private withReviewTasks(card: Card): Card {
    if (card.type !== 'bug' || !card.parentCardId || !this.store.repo.reviewFix(card.parentCardId)) return card
    const children = this.store.repo.listSubtasks(card.id)
    if (!children.length) return card
    return {
      ...card,
      body: [card.body, ...children.map(t => '子任务 #' + t.cardNumber + ' ' + t.title + '\n' + t.body)].join('\n'),
      acceptanceCriteria: [card.acceptanceCriteria, ...children.map(t => t.acceptanceCriteria)].filter(Boolean).join('\n'),
    }
  }

  private targetFiles(card: Card, cwd = this.store.repo.projectForCard(card).path) {
    const cfg = this.config.get(cardProjectId(card), card.id)
    const audit = requestedAuditDocument(cwd, card.body, card.acceptanceCriteria)
    return [...new Set([
      ...(this.store.latest<string[]>(card.id, 'targets') ?? []),
      ...extractReferencedFilePaths(cwd, [card.title, card.body, card.acceptanceCriteria].join('\n'), cfg.maxFiles + 1)
        .filter(file => !file.split('/').includes('node_modules')),
      ...(audit ? [audit] : []),
    ])]
  }

  wake(project: string) {
    const states = this.store.states(project)
    const turns = new Map<string, string | null>()
    for (const [id, flow] of Object.entries(states)) {
      if (flow.phase !== 'waiting' && flow.reason !== 'dependency_failed') continue
      const card = this.store.card(id)
      const parent = card.parentCardId
      const batch = parent && this.store.repo.reviewFix(parent)
      if (batch) {
        const deps = this.dependencies(card)
        let hold = deps.length ? '等待依赖 ' + deps.map(dep => '#' + this.store.repo.getCard(dep)?.cardNumber).join('、') :
          this.batchHold(card, batch, states)
        if (!hold && parent && batch.mode !== 'independent') {
          if (!turns.has(parent)) turns.set(parent, this.reviewTurn(parent, batch, states))
          const turn = turns.get(parent) ?? null
          if (turn !== id) hold = this.turnNote(turn)
        }
        if (hold) {
          // 更新排队原因不代表重新排队，保留原始等待时间和恢复检查点。
          if (flow.phase === 'waiting' && flow.note !== hold) this.store.put(id, { ...flow, note: hold })
          continue
        }
      }
      const missing = this.dependencies(card)
      if (missing.length) {
        if (
          flow.phase !== 'blocked' &&
          !(card.parentCardId && this.store.repo.reviewFix(card.parentCardId)) &&
          missing.some((dep) => ['cancelled', 'blocked'].includes(states[dep]?.phase ?? ''))
        )
          this.block(id, flow, 'dependency_failed', '等待失败的依赖 ' + missing.join(', '))
        continue
      }
      if (this.scheduled.has(id) || card.columnKey !== 'dev') continue
      const gate = this.workflow.systemHooks?.schedule(card)
      if (gate) {
        if (flow.phase === 'waiting' && flow.note !== gate) this.store.put(id, { ...flow, note: gate })
        continue
      }
      this.scheduled.add(id)
      this.track(
        Promise.resolve().then(() => {
          this.scheduled.delete(id)
          if (
            this.store.repo.getCard(id)?.archivedAt === null &&
            ['waiting', 'blocked'].includes(this.store.state(id)?.phase ?? '') &&
            !this.store.db.prepare('SELECT 1 FROM collaboration_runs WHERE card_id=? AND ended_at IS NULL').get(id)
          )
            this.schedule(id)
        }),
      )
    }
  }
  recover() {
    const states = this.store.states()
    const projects = new Map(
      this.store.repo.listProjects().map((project) => [project.id + ':' + project.path, project]),
    )
    for (const id of Object.keys(states)) {
      const card = this.store.card(id)
      if (card.repoScope?.length) {
        const project = this.store.repo.projectForCard(card)
        projects.set(project.id + ':' + project.path, project)
      }
    }
    for (const project of projects.values()) this.pool.recover(project)
    const resumeProjects = new Set<string>()
    for (const [id, state] of Object.entries(this.store.states())) {
      const card = this.store.card(id)
      if (card.type==='integration') {
        if(state.phase==='running') this.shift(id,state,'waiting','联调中断，请核对环境后重试')
        continue
      }
      if (state.phase === 'verified' && !state.repairOf && card.columnKey === 'dev') {
        const source = this.store.card(card.parentCardId ?? id)
        const { siblings } = this.acceptanceGroup(card, source, state)
        // 兼容旧版未记录 L3 进度的快照。只恢复组内最后一张完成验证的卡。
        if (siblings.length && siblings.every((s) => states[s.id]?.phase === 'verified')) {
          const last = siblings.sort(
            (a, b) =>
              Number(!!states[b.id]?.pendingL3) - Number(!!states[a.id]?.pendingL3) ||
              states[b.id]!.since - states[a.id]!.since ||
              a.id.localeCompare(b.id),
          )[0]!
          if (last.id === id) {
            state.pendingL3 = true
            this.shift(id, state, 'waiting', '服务重启，恢复整体验证')
            this.store.comments.add(id, '服务重启，仅恢复中断的整体验证。', 'system')
            resumeProjects.add(cardProjectId(card))
            continue
          }
        }
      }
      if (state.phase === 'merging' && !state.refs?.length) this.merge(card)
      if (state.phase === 'awaiting_answer' && this.store.isWriteBlocked(id, state)) {
        const reason = state.question ?? state.note ?? '工作区写入失败'
        delete state.question
        this.block(id, state, 'write_permission', reason.split('\n')[0]!)
        continue
      }
      if (state.phase === 'awaiting_answer' && state.group && state.wip && card.columnKey === 'dev' &&
          !card.archivedAt && !state.answer) {
        const q = this.store.latest<AgentQuestion>(id, 'QUESTION', state.group)
        if (q && valid('QUESTION', q) && [q.question, ...q.options].join('\n') === state.question &&
            this.reviewDocuments(card, state, q)) {
          resumeProjects.add(cardProjectId(card))
          continue
        }
      }
      if (state.phase === 'awaiting_answer')
        this.alarm(id, this.config.get(card.projectId, id).answerMinutes - (this.store.now() - state.since) / 60000)
      if (state.phase === 'waiting') {
        resumeProjects.add(cardProjectId(card))
      } else if (['analyzing', 'running', 'interrupted', 'rejected'].includes(state.phase)) {
        this.shift(id, state, 'waiting', '服务重启，从已保存的阶段恢复')
        this.store.comments.add(id, '服务重启，已保留上次执行的产物。', 'system')
        resumeProjects.add(cardProjectId(card))
      }
    }
    // 先还原整批状态再调度，避免旧快照覆盖刚计算出的等待原因。
    for (const project of resumeProjects) this.wake(project)
  }
  private context(card: Card, group: string, signal: AbortSignal, options: AgentRunOptions): Context {
    card = this.withReviewTasks(card)
    const cfg = this.config.get(cardProjectId(card), card.id)
    const project = this.store.repo.projectForCard(card)
    const prior = this.store.state(card.id)
    // 退回待开发后改选工作树时，不能复用当前目录下的计划、会话和已完成步骤。
    const changedWorkspace = prior?.directBranch && (options.gitIsolation === 'worktree' || card.gitBranch)
    const flow: Flow = prior && prior.phase !== 'merged' && !changedWorkspace
      ? prior : { phase: 'waiting', since: this.store.now() }
    flow.group = group
    const source = this.store.card(flow.repairOf ?? card.parentCardId ?? card.id)
    const batch = card.parentCardId && this.store.repo.reviewFix(card.parentCardId)
    if (batch) {
      if (batch.mode !== 'direct' && options.gitBase) flow.target ??= options.gitBase
      cfg.parallel = false
      cfg.worktree = batch.mode === 'direct' ? 'off' : 'auto'
      // 本次显式选择的写入 Agent 优先于角色默认值。
      if (options.adapterType) cfg.roles = {}
    }
    if (flow.retryAdapter) cfg.roles = {}
    const adapter = flow.retryAdapter ?? cfg.roles.backend?.adapter ?? options.adapterType ?? this.workflow.defaultAdapterType()
    const lead =
      cfg.roles.lead?.adapter ??
      (this.store.repo.getSetting(MASTER_ADAPTER_KEY)?.trim() || undefined) ??
      [adapter, ...this.adapters.keys()].find((id) => {
        const a = this.adapters.get(id)
        return a && capabilitiesOf(a).level !== 'C'
      }) ??
      adapter
    const files = this.targetFiles(card)
    return {
      cfg,
      project,
      card,
      source,
      flow,
      group,
      signal,
      adapter,
      lead,
      files,
      cwd: project.path,
      base: '',
      ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
      ...((cfg.roles.backend?.model ?? options.model) ? { model: cfg.roles.backend?.model ?? options.model! } : {}),
    }
  }

  private async call<T>(c: Context, name: Template, kind: Block, input: unknown, step?: Step, attempt = 0): Promise<T> {
    c.signal.throwIfAborted()
    if (!c.reviewSnapshot) this.assertDirectBranch(c.cwd, c.flow)
    const a = this.adapter(step?.adapter ?? c.lead)
    const cap = capabilitiesOf(a)
    const key = step?.key ?? (name === 'protocol.repair' ? kind : name)
    const saved = c.flow.sessions?.[key]
    const session =
      !c.reviewSnapshot && saved && saved.adapter === a.type && (saved.cwd === c.cwd || cap.crossDirectoryResume) && cap.resume
        ? saved.session
        : null
    const model =
      step?.model ??
      (step
        ? c.model
        : kind === 'TASKS'
          ? c.cfg.roles.split?.model
          : (c.cfg.roles.lead?.model ?? this.store.repo.getSetting(MASTER_MODEL_KEY)))
    const rendered = this.config.render(c.card, name, kind, input)
    const selfCheck = cap.level === 'C' ? 'none' : c.cfg.selfCheck
    const environment = JSON.parse(this.store.repo.getSetting('collaboration.environment') ?? 'null') as {
      adapters: { type: string; shell: string; rules?: string[] }[]
    } | null
    const host = environment?.adapters.find((item) => item.type === a.type)
    const hints =
      step && selfCheck !== 'none' && host
        ? '\n命令环境 ' + JSON.stringify({ shell: host.shell, rules: host.rules }).slice(0, 1500)
        : ''
    const instruction =
      rendered.prompt + hints + (step ? (selfCheck === 'none' ?
        '\n本步骤只修改文件，禁止执行命令。验收器负责运行项目检查。完成后按协议交付，在 summary 标明未自测。unfinished 或 remaining 只填仍需处理的问题，不要填等待验收器执行的检查，也不要仅因无法自测而请求授权。' :
        '\n自检档位 ' + selfCheck + '，禁止全量构建和测试。') : '') +
      (kind === 'STEP_REPORT' && step
        ? '\nunfinished 只列本步骤尚未完成的工作。downstream 仅说明依赖本步的后续分工，写入范围仍以本步骤为准。交接说明写入 summary。' : '') +
      (step?.testCandidates?.length && !c.flow.approved && c.cfg.testScope === 'related'
        ? '\ntestCandidates 是已核对直接引用的测试。只按本项验收要求选择必要的文件修改，保留其他任务的改动。' : '') +
      (name === 'lead.answer' ? '\n只解答已有计划内的实现问题。不能代表用户批准扩大修改范围、改变自检策略或跳过验收。' : '') +
      (c.reviewSnapshot ? '\n当前目录是本次验收的独立快照。只读检查，不得提交或改动任何文件。' :
        c.flow.directBranch ? '\n在当前分支直接开发。保留用户已有修改，不要创建或切换分支、创建工作树或自行提交。' : '')
    const explicitMode = c.permissionMode !== undefined
      && (a.permissionModes === undefined || a.permissionModes.includes(c.permissionMode))
      && (orchestrationAllowsDangerousPermissionModes(this.store.repo) || !isDangerousPermissionMode(c.permissionMode, a.type))
      ? c.permissionMode
      : undefined
    const write = a.silentModes?.write
    const fallbackMode = write && !DANGEROUS_PERMISSION_MODES.has(write) ? write : a.defaultPermissionMode
    const mode = step ? (explicitMode ?? fallbackMode) : explicitMode
    const started = this.store.now()
    const result = await this.workflow.launchWorker(
      c.card.id,
      instruction,
      {
        adapterType: a.type,
        ...(model ? { model } : {}),
        ...(mode ? { permissionMode: mode } : {}),
      },
      {
        id: c.group,
        role: step ? 'worker' : kind === 'VERDICT' || kind === 'HANDOFF' ? 'synth' : 'master',
        cwd: c.cwd,
        ...(session ? { session } : {}),
        ...(step ? { selfCheck } : {}),
      },
      c.cfg.timeoutMinutes * 60000,
    )
    c.signal.throwIfAborted()
    const sessions = (c.flow.sessions ??= {})
    if (result.sessionId) {
      sessions[key] = { adapter: a.type, cwd: c.cwd, session: result.sessionId }
      if (!step) sessions[kind] = sessions[key]!
    }
    this.store.record(
      c.card.id,
      'execution',
      {
        template: name,
        version: rendered.version,
        hash: rendered.hash,
        capability: cap.level,
        constrained: cap.level !== 'C',
        ...(step ? { selfCheck } : {}),
        role: key,
        duration: this.store.now() - started,
        readFiles: result.readFiles,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        estimated: result.estimated,
      },
      c.group,
      result.executionId,
    )
    if (result.exitCode !== 0) {
      if (/command not found|不是内部或外部命令|syntax error|语法错误/i.test(result.summary)) {
        const rule = '优先使用内置文件读写和搜索工具，运行命令前核对当前 shell 和已安装工具。'
        c.flow.suggestion = { adapter: a.type, rule }
        this.store.record(
          c.card.id,
          'environment_suggestion',
          { adapter: a.type, rule, evidence: result.summary.slice(-500) },
          c.group,
        )
      }
      if (step && writePermissionFailure(result.summary)) throw new Failure('write_permission', result.summary)
      throw new Failure('environment', result.summary || 'CLI 执行失败')
    }
    const output = result.summary
    const actual: Block = output.includes('<<<QUESTION>>>')
      ? 'QUESTION'
      : output.includes('<<<LOCATE_MISMATCH>>>')
        ? 'LOCATE_MISMATCH'
        : kind
    const value = parseBlock(output, actual)
    if (!valid(actual, value)) {
      if (attempt >= 1) throw new Failure('protocol_error', actual + ' 格式纠偏失败，检查执行 ' + result.executionId)
      return this.call(
        c,
        session || cap.resume ? 'protocol.repair' : name,
        kind,
        { error: '缺失或无效 ' + actual + '，请逐项核对必填字段、枚举与证据。', output: output.slice(-5000) },
        step,
        attempt + 1,
      )
    }
    this.store.record(c.card.id, actual, value, c.group, result.executionId)
    if (actual === 'STEP_REPORT' || actual === 'HANDOFF') {
      const findings = (value as { findings?: unknown }).findings
      if (findings !== undefined) this.workflow.systemHooks?.findings(c.card, findings,result.executionId)
    }
    if (actual === 'QUESTION' && kind !== 'QUESTION') {
      const q = value as AgentQuestion
      if (q.kind === 'implementation' && writePermissionFailure(q.question)) {
        throw new Failure('write_permission', q.question)
      }
      // 等 perform 的 finally 留下本次实际改动后再送审。主 Agent 不能代替用户扩大写入范围。
      if (kind === 'STEP_REPORT' && step && !step.parallel && requestedDocuments(q).length)
        throw new DocumentRequest(q)
      if (step && selfCheck === 'none' && c.verificationBaseline && (q.kind === 'implementation' ||
          /验收器|没有终端|无法自测/.test(q.question))) {
        const tasks = requestedChecks(q.question, c.verificationBaseline, snapshot(c.cwd))
        if (tasks.length) {
          if (c.delegated) throw new Failure('protocol_error', '验收器已回传检查结果，开发步骤仍重复请求相同检查')
          if (c.cfg.verificationQuestions === 'ask') {
            if (step.parallel) throw new Failure('environment', '并行步骤需要确认定向验收，请改为串行执行或启用自动代跑')
            const question = '本步骤不能直接运行命令。是否由验收器执行 ' +
              tasks.map(task => [task.id, ...task.files].join(' ')).join('、') + '？'
            const options = [runRequested, skipRequested]
            c.flow.pendingVerification = { step: step.key, base: c.base, tasks }
            this.store.record(c.card.id, 'QUESTION', { kind: 'implementation', question, options, blocking: true }, c.group)
            c.flow.question = [question, ...options].join('\n')
            this.shift(c.card.id, c.flow, 'awaiting_answer', c.flow.question)
            this.alarm(c.card.id, c.cfg.answerMinutes)
            throw new Pause()
          }
          const verification = await this.runTargeted(c, step, tasks)
          return this.call({ ...c, delegated: true }, name, kind, { input, verification }, step, attempt + 1)
        }
      }
      if (q.kind === 'implementation' && step && !attempt && capabilitiesOf(this.adapter(c.lead)).level !== 'C') {
        const answer = await this.call<{ summary: string }>(c, 'lead.answer', 'HANDOFF', {
          question: q,
          plan: c.flow.plan,
        })
        this.store.record(c.card.id, 'answer', answer, c.group)
        return this.call(c, name, kind, { input, answer }, step, attempt + 1)
      }
      this.awaitAnswer(c, q)
      throw new Pause()
    }
    if (actual === 'LOCATE_MISMATCH') throw new Failure('locate_failed', JSON.stringify(value))
    return value as T
  }

  private awaitAnswer(c: Context, q: AgentQuestion) {
    c.flow.question = [q.question, ...q.options].join('\n')
    this.shift(c.card.id, c.flow, 'awaiting_answer', c.flow.question)
    this.alarm(c.card.id, c.cfg.answerMinutes)
  }

  private reviewDocuments(card: Card, flow: Flow, q: AgentQuestion) {
    const { group, plan, writeScope } = flow
    const files = requestedDocuments(q)
    if (!files.length || !group || !writeScope?.length || plan?.mode !== 'Lead' || plan.codemodHash ||
        flow.scopeReview || flow.repairOf || flow.pendingVerification || plan.base !== flow.writeBase) return false
    const actual = this.store.latest<{ step: string; base: string; files: string[] }>(card.id, 'actual', group)
    const step = plan.steps.find(s => s.key === actual?.step)
    if (!actual || !step || step.parallel || flow.done?.includes(step.key) || actual.base !== flow.writeBase ||
        !strings(actual.files) || outOfScope(actual.files, step.scope).length ||
        outOfScope(flow.pendingFiles ?? [], writeScope).length || scopesOverlap(files, plan.steps.flatMap(potentialWrites))) return false
    const cfg = this.config.get(cardProjectId(card), card.id)
    const proposed = [...plannedFiles(plan), ...files]
    if (proposed.length > cfg.maxFiles) return false
    step.scope = [...step.scope, ...files]
    plan.sensitiveFiles = proposed.filter(file => matchesAny(file, cfg.sensitive))
    flow.scopeReview = group
    delete flow.approved
    delete flow.question
    clearTimeout(this.alarms.get(card.id))
    this.alarms.delete(card.id)
    this.store.record(card.id, 'scope_review', { requested: true, question: q.question, files, step: step.key,
      writes: actual.files }, group)
    const reason = q.question.split(/[。？?\n]/)[0]!
    const context = !files.some(file => reason.includes(file)) && reason.length <= 100 ? reason : ''
    this.shift(card.id, flow, 'awaiting_approval', '步骤 ' + step.key + ' 申请新增 ' + files.length + ' 份文档' +
      (context ? '。' + context : '，请核对新增范围'))
    return true
  }

  async suggest(card: Card, group: string, signal: AbortSignal) {
    const c = this.context(card, group, signal, {})
    c.lead = c.cfg.roles.split?.adapter ?? c.lead
    const parts = await this.call<Part[]>(c, 'split.feature', 'TASKS', {
      body: card.body,
      limit: c.cfg.maxFiles,
      scripts: Object.keys(snapshot(c.cwd).scripts),
      criteria: this.store.items(card),
      inherit: card.type === 'task' ? '每条原验收项至少分配一次，inheritedFrom 指向原 id。' : null,
    })
    for (const p of parts) {
      criteria(p.criteria)
      invariant(
        p.reason &&
          strings(p.files) &&
          p.files.length <= c.cfg.maxFiles &&
          (p.noAutomation === true || p.criteria.some((x) => x.type === 'command')),
        'validation',
        '拆分须含理由、目标文件和可执行验收项或无自动化标记',
      )
    }
    return parts
  }

  private async readPlan(c: Context, input: Record<string, unknown>) {
    const limit = c.cfg.maxFiles
    const canRevise = c.cfg.maxRework > 0 && c.cfg.reviewRework === 'auto'
    let excess: string[] = []
    for (let attempt = 0; ; attempt++) {
      const plan = await this.call<Plan>(c, 'lead.analyze', 'RUN_PLAN', {
        ...input, maxFiles: limit,
        scopeRule: `所有步骤去重后最多修改 ${limit} 个文件。只列出必要的写入，保留验收要求和相关测试。禁止用目录、通配符或省略必需文件规避上限。`,
        ...(attempt ? { revision: `上一份计划共 ${excess.length} 个文件。请只读复核一次，移除无关改动。若均为必需，请保留完整范围，由用户决定。`, priorFiles: excess } : {}),
      })
      excess = plannedFiles(plan)
      if (excess.length <= limit) return plan
      this.store.record(c.card.id, 'scope_limit', { files: excess, limit, attempt }, c.group)
      if (!canRevise || attempt) throw scopeLimit(excess.length, limit)
    }
  }

  private async analyze(c: Context, needsScope = false): Promise<Plan> {
    const { card, cfg, flow, files } = c
    const codemod = this.workflow.systemHooks?.shouldCodemod(card)
    const trial = codemod ? this.store.latest<{ script: { paths: string[] } }>(card.id, 'codemod') : null
    if (trial) {
      invariant(
        strings(trial.script.paths) && trial.script.paths.length && trial.script.paths.every(validPath),
        'validation',
        '批量迁移缺少有效文件范围',
      )
      files.splice(0, files.length, ...trial.script.paths)
    }
    const before = flow.plan
    // 已挂起的共享 WIP 可能没有预估范围。核对它实际写过的文件，避免把同批另一项
    // 的无关提交当成当前项重做的理由。准备工作树时已逐一核实 WIP 的所有路径。
    const planned = before?.steps.flatMap(step => step.scope) ?? []
    const tracked = !planned.length && c.parkedBase && c.parkedBase === before?.base && finishedCheckpoint(flow)
      ? flow.checkpoint!.writes : planned
    // 旧版本的单步计划可能漏掉验收明确要求更新的审计文档。仅重算未经审批、还没有交付步骤的自动计划。
    const missingAudit = before?.mode === 'Solo' && !flow.approved && !flow.scopeReview && !flow.done?.length &&
      files.some(file => file.endsWith('.md') && !before.steps.some(step => step.scope.includes(file)) &&
        file === requestedAuditDocument(c.cwd, card.body, card.acceptanceCriteria))
    if (
      !codemod &&
      !missingAudit &&
      !before?.codemodHash &&
      before &&
      (before.base === c.base ||
        (before.base &&
          c.base &&
          !git(c.cwd, 'diff', '--name-only', before.base, c.base, '--', ...tracked)))
    ) {
      before.base = c.base
      if (flow.approved || cfg.testScope !== 'related') for (const step of before.steps) delete step.testCandidates
      this.risks(c, before)
      return before
    }
    if (before && flow.approved && before.base !== c.base) flow.approvalStale = true
    if (
      !codemod ||
      !before ||
      before.codemodHash !== digest(JSON.stringify(trial ?? null)) ||
      before.mode !== 'Solo' ||
      before.base !== c.base ||
      JSON.stringify(before.steps[0]?.scope) !== JSON.stringify(files)
    )
      delete flow.approved
    // 新计划的两个范围一起生效，旧计划已完成的步骤不可沿用。
    delete flow.checkpoint
    delete flow.deferredCheck
    delete flow.reworkSteps
    flow.done = []
    // 只有同批存在暂停项且本项没有文件线索时才做额外规划。沿用只读主 Agent，
    // Solo 仍按一个步骤执行，候选测试、审批和实际写入检查与普通计划相同。
    let scopedPlan: Plan | undefined
    const refreshScope = !!before && !!planned.length && before.base !== c.base && !!card.parentCardId &&
      !!this.store.repo.reviewFix(card.parentCardId)
    if ((needsScope || refreshScope) && !codemod && !files.length && cfg.mode !== 'Lead' && capabilitiesOf(this.adapter(c.lead)).level !== 'C') {
      scopedPlan = await this.readPlan(c, {
        body: card.body,
        files: [],
        roles: Object.keys(cfg.roles),
        goal: (refreshScope ? '同批任务已更新相关文件。' : '同批有任务暂停。') +
          '只读定位本项所需的实际文件，列出最小写入范围，包含需要修改的测试。禁止写入。',
      })
      const paths = [...new Set(scopedPlan.steps.flatMap(step => step.scope))]
      files.push(...paths)
    }
    const modules = new Set(files.map((f) => f.split('/').slice(0, 2).join('/')))
    const cross = files.some((f) => /frontend|web\//.test(f)) && files.some((f) => /backend|server\//.test(f))
    let mode =
      cfg.mode === 'auto'
        ? files.length > cfg.soloFiles || cross || modules.size > cfg.maxModules
          ? 'Lead'
          : 'Solo'
        : cfg.mode
    let reason = '文件数 ' + files.length + '，模块数 ' + modules.size
    if (
      !codemod &&
      cfg.mode === 'auto' &&
      !files.length &&
      card.body.length > 1500 &&
      capabilitiesOf(this.adapter(c.lead)).level !== 'C'
    ) {
      const triage = await this.call<{ mode: 'Lead' | 'Solo'; reason: string }>(c, 'lead.triage', 'TRIAGE', {
        body: card.body,
      })
      mode = triage.mode
      reason = triage.reason
    }
    if (flow.repairOf || codemod) mode = 'Solo'
    this.store.record(card.id, 'triage', { mode, reason, files }, c.group)
    const plan: Plan = { mode, base: c.base, contract: {}, risks: [], steps: [] }
    if (codemod) plan.codemodHash = digest(JSON.stringify(trial ?? null))
    if (mode === 'Lead') {
      const parsed = scopedPlan ?? await this.readPlan(c, {
        body: card.body,
        files,
        roles: Object.keys(cfg.roles),
        feedback: flow.feedback,
        answer: flow.answer,
      })
      const keys = new Set<string>()
      for (const step of parsed.steps) {
        invariant(
          !keys.has(step.key) && step.dependsOn.every((dep) => keys.has(dep)),
          'validation',
          '步骤编号重复或依赖无效',
        )
        keys.add(step.key)
        const role = cfg.roles[step.role]
        plan.steps.push({
          key: step.key,
          role: step.role,
          scope: [...new Set(step.scope)],
          dependsOn: step.dependsOn,
          instruction: step.instruction,
          adapter: role?.adapter ?? c.adapter,
          ...(role?.model ? { model: role.model } : {}),
          parallel: cfg.parallel && step.parallel === true,
        })
      }
      plan.contract = parsed.contract
    } else {
      plan.steps = [
        {
          key: 'solo',
          role: 'backend',
          instruction: card.body || card.title,
          scope: files,
          dependsOn: [],
          adapter: c.adapter,
          ...(c.model ? { model: c.model } : {}),
        },
      ]
    }
    if (['related', 'named'].includes(cfg.testScope) && needsTests(card.acceptanceCriteria) && !codemod && !flow.repairOf) {
      const tests = snapshot(c.cwd).tests
      const links = cfg.testScope === 'related'
        ? linkedRegressionTests(c.cwd, tests, plan.steps.flatMap(step => step.scope)) : new Map<string, string[]>()
      for (const step of plan.steps) {
        const extra: string[] = []
        const linked: string[] = []
        for (const path of tests) {
          const sources = links.get(path)
          const sameName = namedTest(step.scope, path)
          if (!sameName && !sources?.some(source => step.scope.includes(source))) continue
          if (plan.steps.some(other => matchesAny(path, other.scope) ||
              (other !== step && sources?.some(source => matchesAny(source, other.scope))))) continue
          if (!this.eligibleTests(c, step, [path], plan)) continue
          if (sameName) extra.push(path)
          else linked.push(path)
        }
        // 一个公共模块可能被很多测试引用，不能因此把它们全部列入写入范围。
        if (linked.length === 1 && !extra.length) extra.push(linked[0]!)
        else if (linked.length) step.testCandidates = linked
        if (!extra.length || !this.eligibleTests(c, step, extra, plan)) continue
        step.scope = [...step.scope, ...extra]
        this.store.record(card.id, 'regression_tests', { files: extra, step: step.key, planned: true }, c.group)
      }
    }
    this.risks(c, plan)
    return plan
  }

  private risks(c: Context, plan: Plan) {
    const risks = new Set<string>()
    const sensitive = new Set<string>()
    for (const step of plan.steps) {
      if (!this.workflow.systemHooks?.shouldCodemod(c.card) && capabilitiesOf(this.adapter(step.adapter)).level === 'C')
        risks.add('受限 CLI')
      if (step.parallel) risks.add('并行步骤')
      for (const file of step.scope) if (matchesAny(file, c.cfg.sensitive)) sensitive.add(file)
      step.locations = step.scope.flatMap((file) => locate(c.cwd, file) ?? [])
    }
    if (writeModuleCount(plan.steps.flatMap(step => step.scope)) > c.cfg.maxModules)
      risks.add('跨模块')
    if (sensitive.size) risks.add('敏感路径')
    plan.sensitiveFiles = [...sensitive]
    plan.risks = [...risks].filter((r) => r === '受限 CLI' || c.cfg.conditions.includes(r))
  }

  private async runTargeted(c: Context, step: Step, tasks: TargetedCheck[]) {
    const before = c.verificationBaseline!
    const loss = weaker(before, snapshot(c.cwd), c.cfg.scriptAdditions)
    if (loss.length) throw new Failure('rework_exhausted', '验收配置强度下降 ' + loss.join('、'))
    const results: { command: string; exitCode: number; fragment: string }[] = []
    const failure = await verify(c.cwd, before, 'L1', [], [], c.cfg, c.signal, result => {
      this.store.record(c.card.id, 'verification', { level: 'targeted', ...result }, c.group)
      results.push({ command: result.command, exitCode: result.exitCode, fragment: result.fragment })
    }, new Set(), tasks, c.project.path)
    this.store.record(c.card.id, 'delegated_check', { step: step.key, tasks, passed: !failure }, c.group)
    if (failure && environmentProblem(failure)) throw new Failure('environment', environmentProblem(failure) + '\n' + failure)
    return { results, instruction: '这是验收器的实际结果。修复未通过项并交付，无需再申请命令权限。' }
  }

  private async checks(c: Context, level: Level, before: Snapshot, files: string[], skip = new Set<string>()) {
    c.signal.throwIfAborted()
    const after = snapshot(c.cwd)
    const loss = weaker(before, after, c.cfg.scriptAdditions)
    this.store.record(c.card.id, 'snapshot', { level, before, after, loss }, c.group)
    const exception =
      c.cfg.allowValidationChanges && /验证配置|测试配置|验证脚本|lint 配置/.test(c.card.acceptanceCriteria)
    if (loss.length && !exception) return 'V9 验证强度下降 ' + loss.join(', ')
    if (level === 'L1' && !c.flow.directBranch && !c.flow.inPlace) {
      await this.pool.prepareDependencies(c.project, c.card.id, c.cwd, c.cfg, c.signal, files)
    }
    if (level !== 'merge') {
      const failure = await this.workflow.systemHooks?.verify(c.card, c.cwd, level, files, c.signal)
      if (failure) return failure
      // 批量迁移由系统使用事先冻结的验证档案执行，不依赖根目录 package.json。
      if (level === 'L2' && c.flow.appliedCodemod && this.workflow.systemHooks) c.checksPassed = (c.checksPassed ?? 0) + 1
    }
    let failedTests: string[] | undefined
    const failure = await verify(
      c.cwd,
      exception ? after : before,
      level,
      files,
      this.store.items(c.card),
      c.cfg,
      c.signal,
      (result) => {
        if (!result.exitCode) c.checksPassed = (c.checksPassed ?? 0) + 1
        failedTests = result.failedTests
        this.store.record(c.card.id, 'verification', { level, ...result }, c.group)
        this.store.saveMeasurements(c.project.id, c.cfg.sampleSize)
      },
      skip,
      undefined,
      c.project.path,
    )
    const environment = failure && environmentProblem(failure)
    if (environment) throw new Failure('environment', environment + '\n' + failure)
    if (failure && failedTests) this.deferBatchTests(c, failedTests, files)
    return failure
  }

  /** 当前目录的整套测试会包含同批暂停项的改动。只延后归属清楚的失败，不能跳过验收。 */
  private deferBatchTests(c: Context, tests: string[], files: string[]) {
    const { card, flow } = c
    if (!flow.directBranch || !card.parentCardId || !flow.done?.length || !tests.length) return
    const batch = this.store.repo.reviewFix(card.parentCardId)
    if (batch?.mode !== 'direct' || !batch.memberIds.includes(card.id)) return
    const states = this.store.states(c.project.id)
    const owners = new Set<string>()
    for (const test of tests) {
      if (files.includes(test) || flow.pendingFiles?.includes(test) || matchesAny(test, flow.writeScope ?? [])) return
      const ids = batch.memberIds.filter(id => id !== card.id && states[id]?.pendingFiles?.includes(test))
      const id = ids[0]
      if (ids.length !== 1 || !id) return
      const owner = states[id]!
      if (owner.directBranch !== flow.directBranch || owner.waitingForTests ||
          !['blocked', 'awaiting_answer', 'awaiting_approval', 'interrupted'].includes(owner.phase)) return
      owners.add(id)
    }
    flow.waitingForTests = { owners: [...owners], files: tests }
    this.store.record(card.id, 'deferred_batch_tests', flow.waitingForTests, c.group)
    if (!flow.checkpoint) this.saveProgress(c, files)
    this.shift(card.id, flow, 'waiting', this.batchHold(card, batch, { ...states, [card.id]: flow }))
    throw new Pause()
  }

  private committedFiles(cwd: string, base: string) {
    if (!base || head(cwd) === base) return []
    return git(cwd, 'diff', '--no-renames', '--name-only', '-z', base, 'HEAD').split('\0').filter((f) => Boolean(f) && !isZephyrPath(f))
  }

  // 兼容旧版已回答的范围问题。只认用户实际选中的文件清单，且必须与当次实际改动匹配。
  private legacyTestAnswer(c: Context, step: Step) {
    const answer = c.flow.answer?.trim()
    const names = answer?.match(/^允许\s+([\w./-]+(?:\s*(?:和|、|,|，)\s*[\w./-]+)*)[，,]\s*保留(?:完整)?(?:回归)?测试$/)?.[1]
    if (!names || !answer || !c.base) return []
    const history = this.store.history(c.card.id)
    const human = history.find(item => item.kind === 'answer' && (item.payload as { answer?: string }).answer === answer)
    if (!human?.group_id) return []
    const prior = history.filter(item => item.group_id === human.group_id && item.id < human.id)
    const question = prior.find(item => item.kind === 'QUESTION')?.payload as { options: string[] } | undefined
    if (!question?.options.includes(answer)) return []
    const actual = prior.find(item => item.kind === 'actual')?.payload as
      { base: string; step: string; files: string[] } | undefined
    if (actual?.base !== (c.parkedBase ?? c.base) || actual.step !== step.key) return []
    const files: string[] = []
    for (const name of names.split(/\s*(?:和|、|,|，)\s*/)) {
      const matches = actual.files.filter(path => path === name || posix.basename(path) === name)
      const path = matches[0]
      if (matches.length !== 1 || !path || (path !== name && !step.scope.some(f => posix.dirname(f) === posix.dirname(path)))) return []
      files.push(path)
    }
    return files
  }

  private eligibleTests(c: Context, step: Step, files: readonly string[], plan = c.flow.plan) {
    const { flow, cfg } = c
    if (!step.scope.length || !plan || flow.approved || plan.codemodHash ||
        flow.repairOf || cfg.testScope === 'strict' || step.parallel ||
        plan.steps.some(other => other !== step && scopesOverlap(other.scope, files))) return false
    if (!files.length || new Set([...plan.steps.flatMap(s => s.scope), ...files]).size > cfg.maxFiles) return false
    if (writeModuleCount([...step.scope, ...files]) > cfg.maxModules) return false
    return files.every(path => validPath(path) && !matchesAny(path, [...cfg.sensitive, ...cfg.glue]) &&
      /^(?:[\w-]+\/)*[\w.-]+\.(?:[cm]?[jt]sx?|html|kt|java|cs|go|py|rs)$/.test(path) && testFile(path))
  }

  // 已批准的范围仍需重新审批。未批准的测试增量必须同时满足测试策略和文件约束。
  private includeRegressionTests(c: Context, step: Step, before: Snapshot, files: string[], confirmed = false) {
    const { flow, card } = c
    const extra = outOfScope(files, step.scope)
    if (!this.eligibleTests(c, step, extra)) return
    if (!confirmed) {
      if (!needsTests(card.acceptanceCriteria) || c.cfg.testScope === 'ask' || flow.answer) return
      const related = (path: string) => {
        // 现有测试的关联只在计划阶段认定，不能通过这次新加的 import 为自己扩权。
        if (before.tests.includes(path)) return (c.cfg.testScope === 'related' && step.testCandidates?.includes(path)) ||
          (['related', 'named'].includes(c.cfg.testScope) && namedTest(step.scope, path))
        if (namedTest(step.scope, path)) return true
        if (/\.html$/.test(path)) {
          const dir = path.match(/^(.*\/)?(?:tests?|__tests__)\//)?.[1] ?? ''
          return step.scope.some(file => file.startsWith(dir)) &&
            extra.some(test => test.startsWith(dir) && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(test))
        }
        if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)) return false
        if (/^(?:tests?|__tests__)\//.test(path)) return true
        return step.scope.some(file => {
          const dir = posix.dirname(file)
          if (dir === posix.dirname(path)) return true
          return dir !== '.' && path.startsWith(dir + '/') && /\/(?:tests?|__tests__)\//.test(path.slice(dir.length))
        })
      }
      if (!extra.every(related)) return
    }
    const now = snapshot(c.cwd)
    if (!extra.every(path => now.tests.includes(path))) return
    step.scope = [...step.scope, ...extra]
    if (flow.writeScope) flow.writeScope = [...new Set([...flow.writeScope, ...extra])]
    this.store.record(card.id, confirmed ? 'scope_extension' : 'regression_tests', {
      files: confirmed ? files : extra, step: step.key, ...(confirmed ? { approvedBy: 'human' } : {}),
    }, c.group)
    this.store.put(card.id, flow)
  }

  // 首次发现需授权的测试文件就提问，避免模型自答后重复返工。选项和真实路径由引擎生成，回答后直接复核已有交付。
  private askTestScope(c: Context, step: Step, outside: readonly string[]) {
    if (c.flow.plan?.mode !== 'Solo' || c.flow.answer || !this.eligibleTests(c, step, outside)) return
    const now = snapshot(c.cwd)
    if (!outside.every(file => now.tests.includes(file))) return
    const allow = '允许本卡修改以上测试文件，保留并重新验证'
    const request: TestScopeRequest = { group: c.group, base: c.base, step: step.key, files: [...outside], allow }
    const question = '以下测试文件超出原计划，是否保留这些改动？ ' + outside.join('、')
    const options = [allow, '维持原范围，撤回本卡对以上测试文件的修改']
    this.store.record(c.card.id, 'test_scope_request', request, c.group)
    this.store.record(c.card.id, 'QUESTION', { kind: 'requirement', question, options, blocking: true }, c.group)
    c.flow.question = [question, ...options].join('\n')
    this.shift(c.card.id, c.flow, 'awaiting_answer', c.flow.question)
    this.alarm(c.card.id, c.cfg.answerMinutes)
    throw new Pause()
  }

  private async perform(c: Context, step: Step, before: Snapshot, skip: Set<string>) {
    c.verificationBaseline = before
    c.delegated = false
    const { card, flow } = c
    const solo = flow.plan?.mode === 'Solo'
    const gitService = this.pool.git
    const old = gitService.snapshotDirtyFingerprints(c.cwd)
    const start = c.base ? head(c.cwd) : ''
    let verification
    const pending = flow.pendingVerification
    if (pending && pending.step === step.key && flow.answer) {
      if (flow.answer === runRequested) {
        invariant(pending.base === (c.parkedBase ?? c.base), 'conflict', '定向验收版本已变化，请核对后重试')
        verification = await this.runTargeted(c, step, pending.tasks)
      }
      c.delegated = true
      delete flow.pendingVerification
    }
    const predecessors = this.store
      .history(card.id)
      .filter((x) => x.kind === 'step_handoff' && step.dependsOn.includes((x.payload as { key: string }).key))
      .slice(0, step.dependsOn.length)
      .map((x) => x.payload)
    const upstream = this.store.deps(card.id).map((id) => this.store.latest(id, 'HANDOFF'))
    const downstream = flow.plan?.steps
      .filter(next => next.dependsOn.includes(step.key) && !flow.done?.includes(next.key))
      .map(({ key, role, scope }) => ({ key, role, scope }))
    let error = '',
      previous = ''
    for (let attempt = 0; attempt <= c.cfg.maxRework; attempt++) {
      const locations = step.locations?.map((s) => locate(c.cwd, s.file, s.symbol))
      if (!attempt) {
        const stale = step.locations?.find((expected, i) => expected.hash !== locations?.[i]?.hash)
        if (stale) throw new Failure('locate_failed', '基线定位失效 ' + step.key + ' · ' + stale.file + ':' + stale.line + ' ' + stale.symbol)
      }
      let files: string[] = []
      let report: { summary: string; unfinished?: string[]; verificationPending?: string[] }
      const hooks = this.workflow.systemHooks
      const scripted = hooks?.shouldCodemod(card)
      try {
        invariant(!!scripted === !!flow.plan?.codemodHash, 'conflict', '批量迁移状态变化，请重新审批')
        if (hooks && scripted) {
          c.signal.throwIfAborted()
          const hash = digest(JSON.stringify(this.store.latest(card.id, 'codemod') ?? null))
          invariant(hash === flow.plan?.codemodHash, 'conflict', '批量迁移方案变化，请重新审批')
          if (flow.appliedCodemod) {
            invariant(
              flow.appliedCodemod.hash === hash &&
                flow.appliedCodemod.files.every((file) => old.get(file) === flow.appliedCodemod!.fingerprints[file]),
              'conflict',
              '迁移或工作区已变化，请重新试运行',
            )
          } else {
            const changed = hooks.codemod(card, c.cwd)
            invariant(changed, 'conflict', '迁移试运行已失效')
            flow.appliedCodemod = {
              hash,
              files: changed,
              fingerprints: Object.fromEntries(gitService.snapshotDirtyFingerprints(c.cwd)),
            }
            this.store.put(card.id, flow)
          }
          const handoff = {
            summary: '已执行试运行通过的批量迁移',
            changedFiles: flow.appliedCodemod.files,
            contract: {},
            remaining: [],
            deviations: [],
          }
          this.store.record(card.id, 'HANDOFF', handoff, c.group)
          report = handoff
        } else
          report = await this.call<{ summary: string; unfinished?: string[] }>(
            c,
            error || flow.reworkSteps?.includes(step.key)
              ? 'lead.rework'
              : flow.feedback
                ? 'lead.reject'
                : solo
                  ? 'solo.execute'
                  : (('worker.' + step.role) as Template),
            solo ? 'HANDOFF' : 'STEP_REPORT',
            {
              step,
              locations,
              upstream,
              predecessors,
              downstream: downstream?.length ? downstream : undefined,
              contract: flow.plan?.contract,
              answer: flow.answer,
              verification,
              deferredCheck: flow.deferredCheck?.targets.includes(step.key) ? flow.deferredCheck.failure : undefined,
              feedback: flow.feedback,
              error,
              prior: flow.done,
              expected: this.store.items(card),
            },
            step,
          )
      } finally {
        // 失败、定位失效或自行提交都必须留下实际改动记录，不能直接刷新基线。
        const after = gitService.snapshotDirtyFingerprints(c.cwd)
        // 隔离工作树中，Solo 返工只核对相对本卡 HEAD 仍存在的净改动。
        // 回退已越界的文件会令它从脏文件列表消失，不能把回退本身再次判为越界。
        const isolatedRework = solo && flow.branch && !flow.inPlace && (flow.feedback || c.resumedWip)
        files = [
          ...new Set([
            ...(flow.appliedCodemod?.files ?? []),
            ...this.committedFiles(c.cwd, start),
            ...(isolatedRework ? [...after.keys()] : [...after.keys(), ...old.keys()].filter(file => old.get(file) !== after.get(file)))
              .filter(file => !isZephyrPath(file)),
          ]),
        ]
        if (card.parentCardId && this.store.repo.reviewFix(card.parentCardId)) {
          flow.pendingFiles = [...new Set([...(flow.pendingFiles ?? []), ...files])]
        }
        this.store.record(card.id, 'actual', { step: step.key, files, base: start }, c.group)
        if (!start && flow.directBranch && gitService.branchExists(c.cwd, flow.directBranch)) {
          throw new Failure('locate_failed', '写入期间出现首次提交，请重新核对改动')
        }
        if (start && head(c.cwd) !== start) {
          const outside = step.scope.length ? outOfScope(files, step.scope) : []
          if (outside.length) throw new Failure('rework_exhausted', '越界提交 ' + outside.join(', '))
          throw new Failure('locate_failed', '写入期间 HEAD 已变更，停止提交并重新定位')
        }
      }
      this.includeRegressionTests(c, step, before, files)
      const outside = step.scope.length ? outOfScope(files, step.scope) : []
      if (!solo && !outside.length && report.unfinished?.length &&
          (c.cfg.selfCheck === 'none' || capabilitiesOf(this.adapter(step.adapter)).level === 'C')) {
        const pending = report.unfinished.filter(note => pendingSuiteNote(note, before, files))
        if (pending.length) {
          report = { ...report, verificationPending: pending, unfinished: report.unfinished.filter(note => !pending.includes(note)) }
        }
      }
      error = outside.length
        ? '越界写入 ' + outside.join(', ')
        : report.unfinished?.length ? '尚未完成 ' + report.unfinished.join('、')
        : ((await this.checks(c, 'L1', before, files, skip)) ?? '')
      if (error && !outside.length && !report.unfinished?.length && this.deferToLaterStep(c, step, error, files)) error = ''
      if (!error) {
        this.store.record(card.id, 'step_handoff', { key: step.key, report, files }, c.group)
        return files
      }
      skip.clear()
      this.store.record(card.id, 'repair', { step: step.key, error, attempt }, c.group)
      const signature = this.signature(error)
      if (!scripted && outside.length) {
        this.askTestScope(c, step, outside)
        // 已审批的计划不能靠 Agent 的文字回答扩大权限。把实际文件交给同一个计划编辑器核对。
        if (!attempt && flow.plan && !flow.repairOf && !step.parallel &&
            (flow.approved || (!solo && this.eligibleTests(c, step, outside))) &&
            !flow.plan.steps.some(other => other !== step && scopesOverlap(outside, other.scope)) &&
            new Set([...flow.plan.steps.flatMap(s => s.scope), ...outside]).size <= c.cfg.maxFiles &&
            outside.every(path => validPath(path) && !/[?*\r\n]/.test(path) && path.trim() === path)) {
          step.scope = [...step.scope, ...outside]
          this.risks(c, flow.plan)
          flow.scopeReview = c.group
          delete flow.approved
          this.store.record(card.id, 'scope_review', { files: outside, step: step.key }, c.group)
          this.shift(card.id, flow, 'awaiting_approval', '实际改动超出已批准范围，请核对新增的 ' + outside.length + ' 个文件')
          throw new Pause()
        }
      }
      if (signature === previous || scripted) break
      previous = signature
    }
    throw new Failure('rework_exhausted', '步骤 ' + step.key + ' 修复未通过\n' + error)
  }
  private signature(error: string) {
    return error
      .split('\n')
      .slice(0, 3)
      .join(' ')
      .replace(/(?:[A-Za-z]:)?[\\/][^\s]+|\b[a-f0-9]{8,}\b|\d+/gi, '#')
  }
  private refreshLocations(c: Context, files: readonly string[]) {
    if (!files.length) return
    for (const step of c.flow.plan!.steps) {
      const affected = step.scope.filter(path => files.includes(path))
      if (!affected.length) continue
      step.locations = [...(step.locations ?? []).filter(entry => !affected.includes(entry.file)),
        ...affected.flatMap(path => locate(c.cwd, path) ?? [])]
    }
  }
  // 只延后能明确归属某个后续步骤的类型诊断。缺少位置、文件范围重叠或输出不完整时仍在原步骤处理。
  private deferToLaterStep(c: Context, step: Step, failure: string, files: string[]) {
    const { flow, cfg } = c
    const plan = flow.plan
    if (cfg.stepChecks !== 'defer' || plan?.mode !== 'Lead' || step.parallel ||
        !/^(?:npm|pnpm|yarn|bun) run typecheck\n[12]\n/.test(failure) || failure.includes('\n…\n') || failure.length >= 3000) return false
    const diagnostics = failure.split('\n').filter(line => /error TS\d+/.test(line))
    if (!diagnostics.length) return false
    const targets = new Set<string>()
    for (const line of diagnostics) {
      const path = line.trim().match(/^(?:\.\/)?([\w./-]+)(?:\(\d+,\d+\)|:\d+:\d+)\s*[-:]\s*error TS\d+:/)?.[1]
      if (!path || !validPath(path) || files.includes(path)) return false
      const owners = plan.steps.filter(s => matchesAny(path, s.scope))
      const owner = owners[0]
      if (owners.length !== 1 || !owner || owner.parallel || flow.done?.includes(owner.key) ||
          plan.steps.indexOf(owner) <= plan.steps.indexOf(step)) return false
      targets.add(owner.key)
    }
    flow.deferredCheck = { targets: [...targets], failure, files: [...new Set([...(flow.deferredCheck?.files ?? []), ...files])] }
    this.store.record(c.card.id, 'deferred_check', { step: step.key, ...flow.deferredCheck }, c.group)
    return true
  }

  private checkpoint(c: Context, writes: string[], amendment?: ScopeReview) {
    const { flow, card } = c
    const done = [...(flow.done ?? [])]
    const steps = flow.plan!.steps.map(({ locations: _, ...step }) => step)
    // 仅还原申请时尚未完成的步骤范围以核对旧指纹。用户改了其他步骤、指令或输入仍须重跑。
    if (amendment?.requested && !done.includes(amendment.step)) {
      const step = steps.find(s => s.key === amendment.step)
      if (step) step.scope = step.scope.filter(file => !amendment.files.includes(file))
    }
    const scope = steps.filter(step => done.includes(step.key)).flatMap(step => step.scope)
    const dirty = this.pool.git.snapshotDirtyFingerprints(c.cwd)
    const files = Object.fromEntries([...dirty].filter(([path]) => !isZephyrPath(path) &&
      (!scope.length || matchesAny(path, scope))).sort(([a],[b]) => a.localeCompare(b)))
    const input = digest(JSON.stringify([card.title, card.body, card.acceptanceCriteria, this.store.items(card),
      this.store.deps(card.id), flow.plan?.contract, steps, snapshot(c.cwd)]))
    return { input, head: c.base ? head(c.cwd) : '', done, files, writes }
  }

  private saveProgress(c: Context, files: string[]) {
    const prior = c.flow.checkpoint?.writes ?? []
    c.flow.checkpoint = this.checkpoint(c, [...new Set([...prior, ...files])])
    this.store.put(c.card.id, c.flow)
  }

  private resumeProgress(c: Context, initial: Map<string, string> | null) {
    const { flow } = c
    const saved = flow.checkpoint
    if (!flow.done?.length) return
    const amendment = flow.approved && flow.scopeRetryGroup
      ? this.store.latest<ScopeReview>(c.card.id, 'scope_review', flow.scopeRetryGroup) : undefined
    const current = this.checkpoint(c, [], amendment)
    const restored = saved && c.resumedWip && c.parkedBase === saved.head && finishedCheckpoint(flow) &&
      current.head === c.base && flow.plan?.base === c.base
    const match = c.cfg.resumeSteps === 'verified' && saved && current.head && (current.head === saved.head || restored) &&
      saved.input === current.input && current.done.every(key => saved.done.includes(key)) &&
      JSON.stringify(current.files) === JSON.stringify(saved.files)
    if (match) {
      for (const file of saved.writes) if (Object.hasOwn(current.files, file)) initial?.delete(file)
    } else {
      flow.done = []
      delete flow.checkpoint
      delete flow.deferredCheck
    }
    this.store.record(c.card.id, 'resumed_steps', {
      reused: flow.done, reason: match ? '已核对输入、提交和文件' :
        c.cfg.resumeSteps === 'restart' ? '按设置重新执行' : '输入或工作区已变化',
    }, c.group)
  }

  private async steps(c: Context, before: Snapshot) {
    const { flow, cfg, project, card } = c
    const plan = flow.plan!
    const done = (flow.done ??= [])
    const skip = new Set<string>()
    const parallelLimit = Math.min(cfg.maxSize, Number(this.store.repo.getSetting(ORCHESTRATION_MAX_WORKERS_KEY)) || 3)
    while (done.length < plan.steps.length) {
      const ready = plan.steps.filter((s) => !done.includes(s.key) && s.dependsOn.every((key) => done.includes(key)))
      invariant(ready.length, 'validation', '步骤依赖无法满足')
      const parallel: Step[] = []
      if (cfg.parallel && !flow.inPlace && flow.branch && plan.mode === 'Lead') {
        for (const step of ready) {
          if (
            !step.parallel ||
            step.scope.some((f) => matchesAny(f, cfg.glue)) ||
            parallel.some((other) => scopesOverlap(step.scope, other.scope))
          )
            continue
          if (parallel.length >= parallelLimit) break
          parallel.push(step)
        }
      }
      if (parallel.length > 1) {
        c.signal.throwIfAborted()
        this.pool.git.commitAll(c.cwd, '#' + card.cardNumber + ' 并行步骤前序改动')
        const results = await Promise.allSettled(
          parallel.map(async (step) => {
            const branch = 'zk/step-' + digest(c.group + step.key).slice(0, 12)
            const cwd = await this.pool.lease(project, card.id, branch, flow.branch!, cfg, c.signal, true)
            try {
              const worker = { ...c, cwd, checksPassed: 0 }
              const files = await this.perform(worker, step, before, new Set())
              c.checksPassed = (c.checksPassed ?? 0) + worker.checksPassed
              c.signal.throwIfAborted()
              this.pool.git.commitAll(cwd, '#' + card.cardNumber + ' ' + step.key)
              return { step, branch, files }
            } finally {
              this.pool.release(project, cwd)
            }
          }),
        )
        const failed = results.find((item) => item.status === 'rejected')
        if (failed) throw failed.reason
        for (const result of results) {
          if (result.status === 'rejected') continue
          c.signal.throwIfAborted()
          try {
            git(c.cwd, 'merge', '--no-edit', result.value.branch)
          } catch (e) {
            try {
              git(c.cwd, 'merge', '--abort')
            } catch {
              /* 保留分支 */
            }
            throw new Failure('merge_conflict', message(e))
          }
          done.push(result.value.step.key)
          this.refreshLocations(c, result.value.files)
          this.saveProgress(c, result.value.files)
        }
      } else {
        const step = ready[0]!
        const changes = await this.perform(c, step, before, skip)
        this.refreshLocations(c, changes)
        done.push(step.key)
        this.saveProgress(c, changes)
        if (plan.steps.length > 1) skip.clear()
      }
    }
    return skip
  }

  private async integrateTask(c: Context) {
    const { flow, card, source, project, cfg, signal } = c
    if (!flow.featureBranch || !flow.branch) return
    const key = project.path + ':' + flow.featureBranch
    while (this.integrating.has(key)) await sleep(75, undefined, { signal })
    this.integrating.add(key)
    try {
      if (flow.inPlace) {
        invariant(!dirtyTracked(c.cwd), 'conflict', '任务分支尚有未提交改动')
        git(c.cwd, 'switch', flow.featureBranch)
      } else {
        this.pool.release(project, c.cwd)
        c.cwd = await this.pool.lease(project, card.id, flow.featureBranch, flow.target!, cfg, signal, true)
        this.store.repo.setCardWorktreePath(source.id, c.cwd, this.store.now())
      }
      signal.throwIfAborted()
      try {
        git(c.cwd, 'merge', '--no-edit', flow.branch)
      } catch (e) {
        try {
          git(c.cwd, 'merge', '--abort')
        } catch {
          /* 保留现场 */
        }
        throw new Failure('merge_conflict', message(e))
      }
      flow.head = head(c.cwd)
    } finally {
      this.integrating.delete(key)
    }
  }

  private async retryScope(c: Context, before: Snapshot, initial: Map<string, string> | null) {
    const { flow, card } = c
    const group = flow.scopeRetryGroup
    delete flow.scopeRetryGroup
    const step = flow.plan?.steps[0]
    if (!group || !step || flow.plan?.mode !== 'Solo' || flow.plan.steps.length !== 1 ||
        flow.plan.codemodHash || (flow.writeBase ?? '') !== c.base || (!initial && !c.resumedWip)) return
    const history = this.store.history(card.id).filter(item => item.group_id === group)
    const last = history.find(item => item.kind === 'actual')
    const actual = last?.payload as { step: string; base: string; files: string[] } | undefined
    const handoff = history.find(item => item.kind === 'HANDOFF')
    if (!last || !actual || actual.base !== (c.parkedBase ?? c.base) || actual.step !== step.key || !handoff ||
        handoff.id !== history[history.indexOf(last) + 1]?.id || !valid('HANDOFF', handoff.payload)) return
    // 当前目录只复核上次实际改过的文件，保留用户的其他本地变更。隔离树必须完整核对 WIP。
    const dirty = this.pool.git.changedPaths(c.cwd)
    invariant(dirty, 'conflict', '无法核对工作区变更')
    const files = dirty.filter(path => !isZephyrPath(path) && (!initial || actual.files.includes(path)))
    if (initial) for (const file of files) initial.delete(file)
    if (!files.length || !files.some(file => matchesAny(file, step.scope))) return
    this.includeRegressionTests(c, step, before, files)
    const outside = outOfScope(files, step.scope)
    if (outside.length) {
      flow.feedback = '越界写入 ' + outside.join(', ')
      return
    }
    const failure = await this.checks(c, 'L1', before, files)
    if (failure) {
      flow.feedback = failure
      return
    }
    this.store.record(card.id, 'step_handoff', { key: step.key, report: handoff.payload, files, resumedFrom: group }, c.group)
    flow.done = [step.key]
    delete flow.feedback
    this.store.put(card.id, flow)
  }

  /** Replay only the owners of a failed check and steps that depend on them. */
  private assignRework(c: Context, failure: string, issues: ReviewFinding[] = []) {
    const plan = c.flow.plan!
    const keys = new Set<string>()
    // 核对证据经常还列出已通过的文件。只有未明确归属时才从完整日志推断责任步骤。
    let infer = !issues.length
    for (const issue of issues) {
      const owner = plan.steps.find(step => step.key === issue.step)
      if (owner) { keys.add(owner.key); continue }
      const matches = plan.steps.filter(step => issue.file ? matchesAny(issue.file, step.scope) :
        step.scope.some(file => mentionsFile(issue.text, file)))
      if (!matches.length) infer = true
      for (const step of matches) keys.add(step.key)
    }
    if (infer) {
      for (const step of plan.steps) if (step.scope.some(file => mentionsFile(failure, file))) keys.add(step.key)
    }
    for (const step of plan.steps) if (step.dependsOn.some(dep => keys.has(dep))) keys.add(step.key)
    const affected = keys.size ? [...keys] : plan.steps.map(s => s.key)
    c.flow.reworkSteps = affected
    c.flow.done = c.flow.done?.filter(key => !affected.includes(key)) ?? []
    c.flow.feedback = failure
    this.store.record(c.card.id, 'rework_scope', { steps: affected, failure }, c.group)
  }

  private async reviewDelivery(c: Context, files: string[], noChange: boolean) {
    const { card, flow } = c
    const reports = this.store.history(card.id).filter(x => x.group_id === c.group &&
      ['STEP_REPORT','HANDOFF','verification','actual','step_handoff'].includes(x.kind)).slice(0, 25)
    const diff = c.base ? git(c.cwd, 'diff', '--stat', c.base, '--') : ''
    return withReviewSnapshot(this.pool.git, c.cwd, c.signal, async (cwd, verifySnapshot) => {
      const review = { ...c, cwd, reviewSnapshot: true }
      const verdict = await this.call<LeadVerdict>(review, 'lead.review', 'VERDICT', {
        plan: flow.plan, reports, diff, files, noChange,
        ...(noChange ? { requirement: '本次没有文件改动。仅在证明已修复或不适用时通过，在 evidence 中写明仓库相对路径、实际行号（如 src/main.ts:23）和依据。' } : {}),
      })
      verifySnapshot()
      if (verdict.decision === 'pass' && noChange) {
        const explanation = [verdict.summary, ...verdict.evidence].join('\n')
        if (!/已修[复好]|无需修改|已解决|不适用|已满足|已符合|already (?:fixed|resolved)|not applicable/i.test(explanation) ||
            !hasReviewEvidence(cwd, verdict.evidence)) {
          throw new Failure('no_changes', '没有文件改动，复核未提供可核实的文件和行号来证明已修复或不适用')
        }
        this.store.record(card.id, 'no_change_review', verdict, c.group)
        this.store.comments.add(card.id, '[无需改动复核] ' + explanation, 'agent')
      }
      if (verdict.decision === 'pass' && flow.plan!.mode === 'Lead') {
        await this.call(review, 'lead.handoff', 'HANDOFF', { reports, verdict, contract: flow.plan!.contract })
      }
      return verdict
    })
  }

  private async implement(c: Context) {
    const { flow, card, project, cfg } = c
    // 直接开发允许保留用户的本地修改。范围检查只针对这次执行实际改动的文件。
    const initial = flow.directBranch ? new Map(this.pool.git.snapshotDirtyFingerprints(c.cwd)) : null
    const cleanStart = initial?.size === 0 && !flow.scopeRetryGroup
    const before =
      c.resumedWip || flow.scopeRetryGroup || flow.done?.length || flow.feedback || (flow.writeBase && flow.writeBase !== c.base)
        ? (this.store.latest<Snapshot>(card.id, 'baseline') ?? snapshot(c.cwd))
        : snapshot(c.cwd)
    this.store.record(card.id, 'baseline', before, c.group)
    this.resumeProgress(c, initial)
    const solo = flow.plan?.steps[0]
    if (solo && flow.answer && flow.plan?.mode === 'Solo') {
      const request = this.store.latest<TestScopeRequest>(card.id, 'test_scope_request')
      const confirmed = request && request.group === flow.scopeRetryGroup && request.base === (c.parkedBase ?? c.base) &&
        request.step === solo.key && request.allow === flow.answer ? request.files : this.legacyTestAnswer(c, solo)
      if (confirmed.length) this.includeRegressionTests(c, solo, before, confirmed, true)
    }
    if (flow.scopeRetryGroup) await this.retryScope(c, before, initial)
    const failures = (flow.failures ??= [])
    let checkedHead: string | null = null
    while (true) {
      c.checksPassed = 0
      if (flow.done?.length && flow.checkpoint && !flow.deferredCheck) {
        const failure = await this.checks(c, 'L1', before, flow.checkpoint.writes)
        if (failure) this.assignRework(c, failure)
      }
      const skip = await this.steps(c, before)
      const files = [
        ...new Set([
          ...(initial ? this.pool.git.diffFingerprints(initial, c.cwd) : this.pool.git.changedPaths(c.cwd) ?? [])
            .filter((file) => !isZephyrPath(file)),
          ...this.committedFiles(c.cwd, flow.writeBase ?? c.base),
        ]),
      ]
      const scope = flow.writeScope ?? flow.plan!.steps.flatMap((step) => step.scope)
      const outside = scope.length ? outOfScope(files, scope) : []
      let failure: string | null = outside.length ? '越界写入 ' + outside.join(', ') : null
      if (!failure && flow.deferredCheck) {
        failure = await this.checks(c, 'L1', before, [...new Set([...files, ...flow.deferredCheck.files])])
        if (!failure) delete flow.deferredCheck
      }
      if (!failure) failure = await this.checks(c, 'L2', before, files, skip)
      let findings: ReviewFinding[] | undefined
      if (!failure) {
        checkedHead = flow.branch ? head(c.cwd) : null
        const noChange = !files.length && !!card.parentCardId && !!this.store.repo.reviewFix(card.parentCardId)
        if (noChange && cfg.noChange === 'block') throw new Failure('no_changes', '本项没有文件改动，请检查交付内容')
        if (flow.plan?.mode === 'Lead' || noChange) {
          const verdict = await this.reviewDelivery(c, files, noChange)
          if (verdict.decision === 'rework') {
            findings = reviewFindings(verdict.issues)
            failure = reviewFeedback(verdict, findings)
            this.store.comments.add(card.id, failure, 'agent')
          }
        }
      }
      if (!failure) {
        delete flow.reworkSteps
        delete flow.feedback
        flow.manualChecks = !c.checksPassed
        if (flow.manualChecks && cfg.noChecks === 'block') throw new Failure('no_checks', '没有可执行的验收命令，请补充验证脚本')
        if (flow.manualChecks) this.store.record(card.id, 'manual_checks', { files, reason: '无自动验收命令' }, c.group)
        this.store.record(card.id, 'targets', [...new Set([...c.files, ...files])], c.group)
        break
      }
      const signature = this.signature(failure)
      this.store.record(card.id, 'rework', { failure, attempt: failures.length }, c.group)
      this.assignRework(c, failure, findings)
      if (flow.appliedCodemod || failures.length >= cfg.maxRework || failures.at(-1) === signature ||
          findings !== undefined && cfg.reviewRework === 'manual')
        throw new Failure('rework_exhausted', failure)
      failures.push(signature)
      this.store.put(card.id, flow)
    }
    c.signal.throwIfAborted()
    if (flow.directBranch) {
      this.assertDirectBranch(c.cwd, flow)
      if (cleanStart) {
        this.workflow.autoCommitIfEnabled(card, { gitIsolation: 'none', gitBase: flow.directBranch, adapterType: c.adapter })
      }
    }
    if (flow.branch) {
      invariant(
        this.pool.git.currentBranch(c.cwd) === flow.branch && head(c.cwd) === checkedHead,
        'conflict',
        '审查期间分支或 HEAD 发生变化',
      )
      this.pool.git.commitAll(c.cwd, '#' + card.cardNumber + ' ' + card.title)
      flow.head = head(c.cwd)
    }
    delete flow.appliedCodemod
    delete flow.checkpoint
    delete flow.pendingFiles
    delete flow.writeBase
    delete flow.writeScope
    if (flow.repairOf) return
    if (flow.head) flow.integratedHead = flow.head
    await this.integrateTask(c)
    c.signal.throwIfAborted()
    this.shift(card.id, flow, 'verified')
    await this.finishL3(c, before)
  }

  private assertIntegrated(cwd: string, candidate: string, siblings: Card[]) {
    for (const task of siblings) {
      const state = this.store.state(task.id)
      const commit = state?.integratedHead ?? state?.head
      invariant(commit, 'conflict', '任务 #' + task.cardNumber + ' 缺少已验证的提交')
      try {
        git(cwd, 'merge-base', '--is-ancestor', commit, candidate)
      } catch {
        throw new Failure('merge_conflict', '候选版本缺少任务 #' + task.cardNumber + ' 的已验证提交')
      }
    }
  }

  private async finishL3(c: Context, before: Snapshot) {
    const { flow, card, project, cfg } = c
    const { features, siblings } = this.acceptanceGroup(card, c.source, flow)
    if (!siblings.length || !siblings.every((s) => this.store.state(s.id)?.phase === 'verified')) return
    flow.pendingL3 = true
    this.store.put(card.id, flow)
    if (flow.branch) {
      invariant(flow.head && head(c.cwd) === flow.head, 'conflict', '整体验证前候选版本已变化')
      this.assertIntegrated(c.cwd, flow.head, siblings)
    }
    const failure = await this.checks(c, 'L3', before, [])
    c.signal.throwIfAborted()
    if (flow.branch)
      invariant(head(c.cwd) === flow.head && !dirtyTracked(c.cwd), 'conflict', '整体验证期间发生变化')
    delete flow.pendingL3
    this.store.put(card.id, flow)
    if (failure) {
      const matches = siblings.filter((s) =>
        this.store.latest<string[]>(s.id, 'targets')?.some((path) => mentionsFile(failure, path)),
      )
      const culprit = matches.length === 1 ? matches[0] : undefined
      const owner =
        culprit ??
        (card.parentCardId && !card.tags.includes('L3-rework')
          ? this.store.cards.create({
              projectId: project.id,
              parentCardId: card.parentCardId,
              ...(card.repoScope ? { repoScope: card.repoScope } : {}),
              type: 'task',
              title: '修复验收前验证失败',
              columnKey: 'dev',
              body: failure,
              tags: ['L3-rework'],
            }, 'system')
          : card)
      const state: Flow =
        owner.id === card.id ? flow : (this.store.state(owner.id) ?? { phase: 'waiting', since: this.store.now() })
      const errors = (state.failures ??= [])
      const sig = this.signature(failure)
      if (errors.length >= cfg.maxRework || errors.at(-1) === sig) {
        this.block(owner.id, state, 'rework_exhausted', failure)
        return
      }
      errors.push(sig)
      state.feedback = failure
      if (flow.directBranch) state.directBranch = flow.directBranch
      state.done = []
      this.shift(owner.id, state, 'waiting', 'L3 未通过，恢复责任卡')
      return
    }
    for (const sibling of siblings) {
      const state = sibling.id === card.id ? flow : this.store.state(sibling.id)!
      this.shift(sibling.id, state, 'in_acceptance')
    }
    if (card.parentCardId) {
      // 文档分支上的返工会改变所有功能的候选版本，旧审批不能沿用。
      for (const peer of this.sharedFeatures(c.source, flow)) {
        if (peer.columnKey === 'dev') continue
        await this.reopen(peer, flow.head!, c.group)
      }
      for (const feature of features) {
        const task = siblings.find((s) => s.parentCardId === feature.id)
        if (!task) continue
        this.store.put(feature.id, {
          ...flow,
          phase: 'in_acceptance',
          manualChecks: siblings.some(s => s.parentCardId === feature.id && this.store.state(s.id)?.manualChecks),
          ...(flow.featureBranch ? { branch: flow.featureBranch, owner: feature.id } : {}),
        })
        await this.complete(task.id, c.group + '-' + feature.id)
      }
    } else await this.complete(card.id, c.group)
  }

  private async reopen(feature: Card, next: string, group: string) {
    const peer = this.store.state(feature.id)
    if (!peer || peer.head === next) return
    delete peer.approvedHead
    delete peer.mergeChoice
    delete peer.refs
    peer.head = next
    this.endPreviews(feature)
    this.shift(feature.id, peer, 'in_acceptance', '源分支更新，请重新验收')
    this.store.comments.add(feature.id, '源分支已更新，原验收结论失效，请重新验收 ' + next.slice(0, 8) + '。', 'system')
    await this.complete(feature.id, group + '-' + feature.id)
  }

  private async acquire(c: Context) {
    const { card, flow, cfg, project } = c
    const files = flow.pendingL3 ? [] : flow.plan!.steps.flatMap((s) => s.scope).filter((f) => !matchesAny(f, cfg.glue))
    while (true) {
      c.signal.throwIfAborted()
      const current = [...this.writers.values()].filter((w) => w.project === project.path)
      const blocked =
        (flow.inPlace && this.merging.has(project.path)) ||
        current.some(
          (w) =>
            flow.inPlace ||
            !flow.branch ||
            !w.branch ||
            w.branch === flow.branch ||
            !w.files.length ||
            !files.length ||
            scopesOverlap(w.files, files),
        )
      const slots = cfg.poolSize ? Math.min(cfg.poolSize, cfg.maxSize) : cfg.maxSize
      if (!blocked && (current.length < slots || (cfg.exhausted === 'temporary' && current.length < cfg.maxSize))) break
      if (flow.phase !== 'waiting' || flow.note !== '等待工作区或目标文件') this.shift(card.id, flow, 'waiting', '等待工作区或目标文件')
      await sleep(100, undefined, { signal: c.signal })
    }
    this.writers.set(card.id, { project: project.path, branch: flow.inPlace ? '' : (flow.branch ?? ''), files })
  }

  // 共享树只在另一张卡确实要运行时收起失败项的 WIP。私有引用保留提交，避免混入下一项。
  private prepareSharedTree(c: Context, batch: ReviewFixBatch) {
    const { cwd, card, flow } = c
    invariant(flow.branch && !flow.inPlace && this.pool.git.currentBranch(cwd) === flow.branch &&
      !dirtyTracked(cwd), 'conflict', '共享工作树状态已变化')
    const tip = head(cwd)
    const states = this.store.states(c.project.id)
    const paused = batch.memberIds.find(id => id !== card.id && states[id]?.wip === tip && states[id]?.branch === flow.branch)
    if (paused) {
      const base = head(cwd, tip + '^')
      invariant(states[paused]?.writeBase === base && git(cwd, 'show', '-s', '--format=%s', tip).startsWith('WIP '),
        'conflict', '共享分支有未完成的提交，请先复核')
      git(cwd, 'update-ref', 'refs/zephyr/review-wip/' + tip, tip)
      git(cwd, 'reset', '--keep', base)
      this.store.record(paused, 'parked_wip', { commit: tip, base }, states[paused]?.group)
    }
    const current = head(cwd)
    c.base = flow.wip === current ? head(cwd, current + '^') : current
    if (flow.wip && flow.wip !== current) {
      invariant(head(cwd, 'refs/zephyr/review-wip/' + flow.wip) === flow.wip, 'conflict', 'WIP 引用已变化')
      const old = head(cwd, flow.wip + '^')
      invariant(git(cwd, 'merge-base', old, current) === old, 'conflict', '共享分支的历史已变化，保留原 WIP 等待复核')
      const paths = git(cwd, 'diff', '--no-renames', '--name-only', '-z', old, flow.wip).split('\0').filter(Boolean)
      invariant(paths.length && paths.every(validPath) && !git(cwd, '--literal-pathspecs', 'diff', '--name-only',
        old, current, '--', ...paths), 'conflict', '后续任务已修改同一文件，保留原 WIP 等待复核')
      invariant(flow.writeBase === old, 'conflict', 'WIP 基线已变化')
      c.parkedBase = old
      c.parkedFiles = paths
    } else if (!flow.wip && flow.writeBase && flow.writeBase !== current && !flow.done?.length) {
      // 定位失败等未写入的卡重试时，已验证的后续提交属于新基线。
      const last = this.store.latest<{ files: string[] }>(card.id, 'actual')
      if (!last?.files.length) flow.writeBase = current
    }
  }

  private assertDirectBranch(path: string, flow: Flow) {
    if (!flow.directBranch) return
    invariant(this.pool.git.currentBranch(path) === flow.directBranch, 'conflict',
      `当前分支已变化，请切回 ${flow.directBranch} 后重试`)
  }

  async run(card: Card, options: AgentRunOptions, group: string, signal: AbortSignal,
    runStarted = this.store.now(), remainingMs = Infinity): Promise<OrchestrationOutcome> {
    const c = this.context(card, group, signal, options)
    const { cfg, flow, source, project } = c
    const gitService = this.pool.git
    const batch = card.parentCardId ? this.store.repo.reviewFix(card.parentCardId) : null
    let leased = false
    let restore: string | undefined
    const result = (): OrchestrationOutcome => ({
      groupId: group,
      planOnly: false,
      plan: {
        goal: card.title,
        synthesis: '交付',
        workers:
          flow.plan?.steps.map((s) => ({
            ...s,
            title: s.key,
            gitIsolation: flow.branch ? 'worktree' : 'none',
            acceptanceCriteria: card.acceptanceCriteria,
          })) ?? [],
      },
      workers: [],
      synthesis: flow.note ?? null,
    })
    try {
      if (options.gitIsolation === 'none' && (options.gitBase || gitService.isRepo(project.path))) {
        invariant(!flow.branch && !flow.featureBranch, 'conflict', '任务已绑定验收分支，无法直接切换执行方式')
        const branch = options.gitBase ?? gitService.currentBranch(project.path)
        invariant(branch, 'conflict', '请先在项目目录检出要直接开发的分支')
        flow.directBranch ??= branch
      }
      if (flow.directBranch) {
        flow.inPlace = true
        this.assertDirectBranch(project.path, flow)
      }
      const missing = this.dependencies(card)
      if (missing.length) {
        flow.refs = missing
        this.shift(
          card.id,
          flow,
          'waiting',
          '等待依赖 ' + missing.map((id) => '#' + this.store.repo.getCard(id)?.cardNumber).join('、'),
        )
        return result()
      }
      if (batch) {
        const hold = this.batchHold(card, batch, this.store.states(project.id))
        if (hold) {
          this.shift(card.id, flow, 'waiting', hold)
          return result()
        }
      }
      if (batch && card.parentCardId && batch.mode !== 'independent') {
        const turn = this.reviewTurn(card.parentCardId, batch, this.store.states(project.id))
        if (turn !== card.id) {
          this.shift(card.id, flow, 'waiting', this.turnNote(turn))
          return result()
        }
        this.serialReviews.set(card.parentCardId, card.id)
      }
      delete flow.refs
      const wait = this.workflow.systemHooks?.schedule(card)
      if (wait) {
        this.shift(card.id, flow, 'waiting', wait)
        return result()
      }
      invariant(sameRepository(card, source), 'conflict', '跨仓库任务必须以独立卡片执行')
      invariant(
        !options.permissionMode
          || !DANGEROUS_PERMISSION_MODES.has(options.permissionMode)
          || orchestrationAllowsDangerousPermissionModes(this.store.repo),
        'forbidden',
        '编排禁止危险权限档',
      )
      invariant(options.permissionMode !== 'read-only', 'forbidden', '开发任务需要写入权限，不能提升只读请求')
      if (!this.store.repo.getSetting('profile:' + (project.repoId ?? project.id)) && existsSync(project.path)) {
        this.store.repo.setSetting('profile:' + (project.repoId ?? project.id), JSON.stringify(inspectProject(project.path)))
      }
      if (remainingMs <= 0) throw new Failure('timeout', '执行时间已用完，请在编排设置中调整时限或使用分轮计时后重试')
      flow.started ??= runStarted
      flow.roundStarted ??= runStarted
      this.shift(card.id, flow, 'analyzing')
      if (flow.pendingL3) {
        await this.acquire(c)
        this.assertDirectBranch(project.path, flow)
        const branch = flow.featureBranch ?? flow.branch
        if (branch) {
          if (flow.inPlace) {
            const original = gitService.currentBranch(project.path)
            invariant(original && !dirtyTracked(project.path), 'conflict', '工作区无法安全切换分支')
            git(project.path, 'switch', branch)
            restore = original
          } else c.cwd = await this.pool.lease(project, card.id, branch, flow.target!, cfg, signal)
          leased = true
        }
        this.shift(card.id, flow, 'verified')
        await this.finishL3(c, this.store.latest<Snapshot>(card.id, 'baseline') ?? snapshot(c.cwd))
        return result()
      }
      const repo = gitService.isRepo(project.path)
      if (flow.directBranch) {
        // 首次提交前仍以工作区文件快照核对直接开发的写入范围。
        if (gitService.branchExists(project.path, flow.directBranch)) c.base = head(project.path)
      } else if (repo) {
        const pin = batch && card.parentCardId
          ? this.store.latest<{ target: string; commit: string }>(card.parentCardId, 'batch_base') : undefined
        const target = flow.target ?? pin?.target ?? project.devBranch ?? gitService.defaultBase(project.path)
        const startAt = pin?.commit ?? options.gitBase ?? target
        invariant(target, 'validation', '请配置开发分支')
        flow.target = target
        const document = this.documentOf(source)
        const owner = this.store.repo.getCard(
          flow.owner ??
            (card.gitBranch ? card.id : source.gitBranch ? source.id : document?.gitBranch ? document.id : source.id),
        )
        invariant(owner, 'not_found', '验收分支归属卡不存在')
        flow.owner = owner.id
        // 未显式选择当前分支时，保留原有协同验收分支策略。
        flow.inPlace ??= cfg.worktree === 'off' || (cfg.worktree === 'confirm' && !owner.gitBranch)
        const branch = flow.branch ?? owner.gitBranch ?? gitService.suggestBranch(owner)
        if (branch) {
          invariant(branch !== target, 'validation', '验收分支不能与开发分支相同')
          if (card.parentCardId && owner.id === card.id && source.type === 'feature') {
            const feature = source.gitBranch ?? gitService.suggestBranch(source)
            if (!gitService.branchExists(project.path, feature))
              gitService.createBranch(project.path, feature, startAt ?? target)
            if (!source.gitBranch) this.store.repo.setCardGitBranch(source.id, feature, this.store.now())
            if (feature !== branch) flow.featureBranch = feature
          }
          if (!gitService.branchExists(project.path, branch))
            gitService.createBranch(project.path, branch, flow.featureBranch ?? startAt ?? target)
          flow.branch = branch
          if (!owner.gitBranch) this.store.repo.setCardGitBranch(owner.id, branch, this.store.now())
        }
        c.base = head(project.path, branch ?? 'HEAD')
      }
      if (flow.wip && flow.branch && head(project.path, flow.branch) === flow.wip)
        c.base = head(project.path, flow.wip + '^')
      // 修复批次的分析与写入共用同一次租约，避免每张缺陷另建只读树。
      if (batch && flow.branch) {
        // 租约包括安装和分析阶段，不能一次为整个大批次启动依赖安装。
        if (batch.mode === 'independent') {
          const limit = cfg.poolSize && cfg.exhausted !== 'temporary' ? Math.min(cfg.maxSize, cfg.poolSize) : cfg.maxSize
          while ([...this.isolatedReviews.values()].filter(path => path === project.path).length >= limit) {
            if (flow.phase !== 'waiting' || flow.note !== '等待独立工作树') this.shift(card.id, flow, 'waiting', '等待独立工作树')
            await sleep(100, undefined, { signal })
          }
          this.isolatedReviews.set(card.id, project.path)
        }
        c.cwd = await this.pool.lease(project, card.id, flow.branch, flow.target!, cfg, signal, batch.mode === 'shared')
        leased = true
        if (batch.mode === 'shared') this.prepareSharedTree(c, batch)
        this.store.repo.setCardWorktreePath(flow.owner!, c.cwd, this.store.now())
      }
      const detached =
        !batch && repo && !flow.directBranch &&
        (cfg.mode !== 'Solo' || flow.plan?.mode === 'Lead' || flow.branch !== gitService.currentBranch(project.path))
      if (detached) c.cwd = this.pool.detached(project, flow.branch ?? 'HEAD')
      try {
        c.files = this.targetFiles(card, c.cwd)
        this.store.record(card.id, 'checkout', {
          branch: flow.directBranch ?? flow.branch, base: c.base, target: flow.target, files: c.files,
        }, group)
        const needsScope = !!batch && !c.files.length && !flow.plan && cfg.batchFailure === 'continue' &&
          !!this.batchHold(card, batch, this.store.states(project.id), [])
        flow.plan = await this.analyze(c, needsScope)
        // Solo、脚本迁移及重试复用的计划可能未调用只读规划器，写入前统一核对。
        const planned = plannedFiles(flow.plan)
        if (planned.length > cfg.maxFiles) {
          this.store.record(card.id, 'scope_limit', { files: planned, limit: cfg.maxFiles }, group)
          throw scopeLimit(planned.length, cfg.maxFiles)
        }
        this.store.record(card.id, 'contract', flow.plan.contract, group)
        this.store.record(card.id, 'plan', flow.plan, group)
      } finally {
        if (detached) this.pool.freeDetached(project, c.cwd)
        if (!leased) c.cwd = project.path
      }
      signal.throwIfAborted()
      if (batch) {
        const hold = this.batchHold(card, batch, this.store.states(project.id), flow.plan.steps.flatMap(potentialWrites))
        if (hold) {
          this.shift(card.id, flow, 'waiting', hold)
          return result()
        }
      }
      delete flow.resumeRequested
      delete flow.waitingForTests
      const risks = flow.plan.risks
      if (
        !flow.approved &&
        (flow.approvalStale || flow.scopeReview || cfg.approval === 'always' || risks.includes('受限 CLI') || (cfg.approval === 'conditional' && risks.length))
      ) {
        const reason = flow.approvalStale ? '计划涉及的文件已变更，请重新核对' :
          cfg.approval === 'always' ? '已设置始终审批' : risks.includes('受限 CLI') ? '受限 CLI' : '按风险审批'
        this.shift(card.id, flow, 'awaiting_approval', [reason, ...risks.filter(risk => risk !== reason)].join(' · '))
        return result()
      }
      await this.acquire(c)
      this.assertDirectBranch(project.path, flow)
      if (flow.branch) {
        if (flow.inPlace) {
          const original = gitService.currentBranch(project.path)
          invariant(
            original && !dirtyTracked(project.path),
            'conflict',
            '项目目录存在未提交内容或处于游离状态，无法安全切换分支',
          )
          git(project.path, 'switch', flow.branch)
          restore = original
        } else if (!leased) {
          c.cwd = await this.pool.lease(project, card.id, flow.branch, flow.target!, cfg, signal)
          this.store.repo.setCardWorktreePath(flow.owner!, c.cwd, this.store.now())
        }
        leased = true
        if (flow.wip) {
          if (batch?.mode === 'shared' && head(c.cwd) === c.base && flow.wip !== head(c.cwd)) {
            invariant(!dirtyTracked(c.cwd), 'conflict', '恢复 WIP 前工作树已变化')
            invariant(c.parkedFiles?.length && c.parkedBase === head(c.cwd, flow.wip + '^'), 'conflict', '未核实 WIP 基线')
            git(c.cwd, 'cherry-pick', '--no-commit', flow.wip)
            // 计划定位取自干净基线，恢复本卡的改动后必须使用实际内容重新定位。
            // 只刷新准备工作树时核对过、且恢复后与原临时提交完全一致的文件。
            invariant(!git(c.cwd, '--literal-pathspecs', 'diff', '--name-only', flow.wip, '--', ...c.parkedFiles),
              'conflict', '恢复的文件与原 WIP 不一致，请复核')
            this.refreshLocations(c, c.parkedFiles)
            flow.writeBase = c.base
            this.store.record(card.id, 'restored_wip', { commit: flow.wip, base: c.base }, group)
          } else {
            invariant(head(c.cwd) === flow.wip, 'conflict', 'WIP 基线已变化')
            git(c.cwd, 'reset', '--soft', flow.wip + '^')
          }
          c.resumedWip = true
          delete flow.wip
        }
        if (head(c.cwd) !== c.base) {
          delete flow.plan
          this.shift(card.id, flow, 'waiting', '基线变化，重新分析')
          return result()
        }
      }
      flow.writeScope = [...new Set(flow.plan.steps.flatMap(step => step.scope))]
      if (c.base) {
        flow.writeBase ??= c.base
        if (flow.writeScope.length) {
          const outside = outOfScope(this.committedFiles(c.cwd, flow.writeBase), flow.writeScope)
          if (outside.length) throw new Failure('rework_exhausted', '越界提交 ' + outside.join(', '))
        }
      }
      this.shift(card.id, flow, 'running')
      await this.implement(c)
      if (flow.repairOf) {
        this.shift(card.id, flow, 'verified')
        const original = this.store.state(flow.repairOf)!
        delete original.refs
        if (flow.head) {
          original.head = flow.head
          if (original.mergeChoice) original.mergeChoice.sourceOid = flow.head
        }
        const actual = this.store.latest<{ files: string[] }>(card.id, 'actual')?.files ?? []
        if (actual.some((file) => !flow.allowed?.includes(file))) original.requiresAcceptance = true
        this.store.put(flow.repairOf, original)
      }
      return result()
    } catch (error) {
      if (signal.aborted) {
        if (message(signal.reason) === '编排总时长超限') {
          this.block(card.id, flow, 'timeout', '整卡执行时间已达到上限。已完成 ' + (flow.done?.length ?? 0) +
            ' 个步骤，' + (cfg.timeBudget === 'cumulative' ? '请调整累计时限后重试' : '重试会重新计时'))
          throw signal.reason
        }
        this.shift(card.id, flow, 'cancelled', message(signal.reason))
        if (flow.repairOf) this.block(flow.repairOf, this.store.state(flow.repairOf)!, 'merge_conflict', '修复卡已取消')
        throw signal.reason
      }
      if (error instanceof DocumentRequest && !this.reviewDocuments(card, flow, error.question))
        this.awaitAnswer(c, error.question)
      if (error instanceof Pause) return result()
      if (error instanceof Failure && error.reason === 'locate_failed' && (flow.attempts ?? 0) < 1) {
        flow.attempts = (flow.attempts ?? 0) + 1
        this.store.record(card.id, 'locate_error', error.message, group)
        delete flow.plan
        flow.done = []
        this.shift(card.id, flow, 'waiting', '重新分析定位')
        return result()
      }
      this.block(card.id, flow, error instanceof Failure ? error.reason :
        message(error).includes('只读复核期间') ? 'review_modified' : 'environment', message(error))
      throw error
    } finally {
      if (leased) {
        try {
          if (
            (['awaiting_answer', 'blocked', 'waiting'].includes(flow.phase) || flow.scopeReview || (batch && flow.phase === 'cancelled')) &&
            gitService.currentBranch(c.cwd) === flow.branch &&
            gitService.commitAll(c.cwd, 'WIP #' + card.cardNumber)
          ) {
            flow.wip = head(c.cwd)
            this.store.put(card.id, flow)
          }
          if (
            restore &&
            [flow.branch, flow.featureBranch].includes(gitService.currentBranch(c.cwd) ?? '') &&
            !dirtyTracked(c.cwd)
          )
            git(c.cwd, 'switch', restore)
        } catch (e) {
          this.block(card.id, flow, 'environment', 'WIP 保存失败，已保留工作区 ' + message(e))
        } finally {
          if (!restore) this.pool.release(project, c.cwd, batch?.mode === 'shared' && flow.phase !== 'in_acceptance')
        }
      }
      if (card.parentCardId && this.serialReviews.get(card.parentCardId) === card.id) {
        this.serialReviews.delete(card.parentCardId)
      }
      this.isolatedReviews.delete(card.id)
      this.writers.delete(card.id)
      if (flow.repairOf && flow.phase === 'verified') {
        const original = this.store.state(source.id)!
        if (original.requiresAcceptance) {
          delete original.requiresAcceptance
          this.shift(source.id, original, 'in_acceptance', '修复涉及其他文件，需要重新验收')
          await this.complete(source.id, group)
        } else this.merge(source)
      }
    }
  }

  act(id: string, action: 'approve' | 'reject' | 'solo' | 'answer' | 'retry' | 'cancel', text = '', edited?: Step[]) {
    const state = this.store.state(id)
    invariant(state, 'not_found', '没有协同任务')
    const card = this.store.card(id)
    invariant(card.type !== 'integration', 'conflict', '请在系统联调面板操作联调卡')
    if (action === 'cancel') {
      if (
        state.group &&
        this.store.db.prepare('SELECT 1 FROM collaboration_runs WHERE id=? AND ended_at IS NULL').get(state.group)
      ) {
        this.track(this.workflow.stopRunGroup(state.group).then(() => {}))
        return
      }
      invariant(
        ['blocked', 'awaiting_approval', 'awaiting_answer', 'waiting'].includes(state.phase),
        'conflict',
        '当前状态不允许取消',
      )
      this.shift(id, state, 'cancelled')
      if (state.repairOf) this.block(state.repairOf, this.store.state(state.repairOf)!, 'merge_conflict', '修复卡取消')
      this.wake(cardProjectId(card))
      return
    }
    if (action === 'retry') {
      invariant(state.phase === 'blocked' || state.phase === 'cancelled', 'conflict', '当前状态不可重试')
      if (state.reason === 'merge_conflict' && card.columnKey === 'release') {
        delete state.refs
        state.repairs = 0
        this.store.put(id, state)
        this.merge(card)
        return
      }
      if (state.group && state.reason === 'rework_exhausted' && state.note?.includes('越界写入') &&
          card.parentCardId && this.store.repo.reviewFix(card.parentCardId) && state.plan?.mode === 'Solo') {
        state.scopeRetryGroup = state.group
      }
      // 旧版本把 issues 留在原运行组的审查产物中。只补齐完全吻合的旧反馈，不改动人工意见。
      if (state.group && state.reason === 'rework_exhausted' && state.feedback && state.reworkSteps?.length) {
        const verdict = this.store.latest<LeadVerdict>(id, 'VERDICT', state.group)
        if (verdict?.decision === 'rework' && valid('VERDICT', verdict) && state.feedback === reviewFeedback(verdict, [])) {
          state.feedback = reviewFeedback(verdict, reviewFindings(verdict.issues))
        }
      }
      if (this.config.get(card.projectId ?? undefined, id).resumeSteps === 'restart' || !state.checkpoint) {
        state.done = []
        delete state.checkpoint
        delete state.deferredCheck
      }
      state.failures = []
      state.roundStarted = this.store.now()
      if (state.reason === 'locate_failed') delete state.plan
      if (this.store.isWriteBlocked(id, state)) {
        delete state.sessions
        delete state.question
        delete state.answer
      }
    } else if (action === 'answer') {
      invariant(
        state.phase === 'awaiting_answer' && typeof text === 'string' && text.trim(),
        'validation',
        '请提供回答',
      )
      const request = this.store.latest<TestScopeRequest>(id, 'test_scope_request')
      if (request && request.group === state.group && request.allow === text) state.scopeRetryGroup = request.group
      state.answer = text
      this.store.record(id, 'answer', { question: state.question, answer: text }, state.group)
      delete state.question
      clearTimeout(this.alarms.get(id))
    } else {
      invariant(state.phase === 'awaiting_approval' && state.plan, 'conflict', '计划已失效')
      if (action === 'reject') {
        invariant(typeof text === 'string' && text.trim(), 'validation', '请填写驳回意见')
        state.feedback = text
        delete state.approvalStale
        delete state.scopeReview
        delete state.plan
      } else {
        invariant(action === 'approve' || action === 'solo', 'validation', '未知操作')
        if (edited) {
          invariant(Array.isArray(edited) && edited.length === state.plan.steps.length, 'validation', '计划结构无效')
          state.plan.steps = edited.map((step, i) => {
            const old = state.plan!.steps[i]!
            invariant(
              step?.key === old.key &&
                step.adapter === old.adapter &&
                typeof step.instruction === 'string' &&
                step.instruction.trim() &&
                strings(step.scope) &&
                step.scope.every(validPath) &&
                (state.plan!.mode === 'Solo' || step.scope.length),
              'validation',
              '步骤内容无效或更换了 CLI',
            )
            invariant(
              strings(step.dependsOn) &&
                step.dependsOn.every((dep) => edited.slice(0, i).some((s) => s.key === dep)),
              'validation',
              '步骤依赖或范围无效',
            )
            return {
              ...old,
              instruction: step.instruction,
              scope: [...new Set(step.scope)],
              dependsOn: step.dependsOn,
              parallel: step.parallel === true,
              locations: [],
            }
          })
        }
        invariant(plannedFiles(state.plan).length <= this.config.get(card.projectId, id).maxFiles,
          'validation', '计划超出单卡文件上限，请核对步骤或调整本卡设置')
        if (action === 'solo') {
          const steps = state.plan.steps
          state.plan.mode = 'Solo'
          state.plan.steps = [
            {
              ...steps[0]!,
              instruction: card.body || card.title,
              scope: plannedFiles(state.plan),
              parallel: false,
              dependsOn: [],
            },
          ]
        }
        if (state.scopeReview) {
          const scope = state.plan.steps.flatMap(step => step.scope)
          invariant(scope.length && scope.every(path => validPath(path) && !/[?*\r\n]/.test(path)),
            'validation', '请核对并保留具体文件路径')
          state.writeScope = scope
          state.scopeRetryGroup = state.scopeReview
          delete state.scopeReview
        }
        state.writeScope = plannedFiles(state.plan)
        delete state.approvalStale
        state.approved = true
      }
      this.store.record(id, 'approval', { action, text, plan: state.plan }, state.group)
    }
    state.resumeRequested = true
    this.shift(id, state, 'waiting')
    this.schedule(id)
  }

  private endPreviews(card: Card) {
    const project = this.store.repo.projectForCard(card)
    this.pool.releasePreviews(project, [card.id, ...this.store.repo.listSubtasks(card.id).map((task) => task.id)])
  }

  reject(card: Card, feedback: string, targetCardId?: string) {
    this.endPreviews(card)
    const state = this.store.state(card.id)!
    const tasks = this.store.repo.developmentChildren(card.id)
    const numbers = [...feedback.matchAll(/(?:^|[^\w])(#|BUG-|TSK-)0*(\d+)(?!\w)/gi)]
    const candidates = tasks.filter(task => {
      if (targetCardId) return task.id === targetCardId
      if (numbers.length) return numbers.some(([, prefix, id]) => Number(id) === task.cardNumber &&
        (prefix === '#' || prefix?.toUpperCase() === (task.type === 'bug' ? 'BUG-' : 'TSK-')))
      return this.store.latest<string[]>(task.id, 'targets')?.some(path => mentionsFile(feedback, path))
    })
    const owner = (candidates.length === 1 ? candidates[0] : undefined) ??
      (tasks.length
        ? this.store.cards.create({
            projectId: card.projectId,
            parentCardId: card.id,
            ...(card.repoScope ? { repoScope: card.repoScope } : {}),
            type: 'task',
            title: '验收返工 #' + card.cardNumber,
            body: feedback,
            columnKey: 'dev',
          }, 'system')
        : card)
    this.store.record(card.id, 'rejection', {
      projectId: card.projectId, parentId: card.id, ownerId: owner.id, feedback, head: state.head,
    }, state.group)
    delete state.approvedHead
    delete state.mergeChoice
    delete state.refs
    if (owner.id !== card.id) this.shift(card.id, state, 'reworking', '验收驳回，正在返工 #' + owner.cardNumber)
    for (const t of tasks) {
      const task = this.store.state(t.id)
      if (task && t.id !== owner.id) this.shift(t.id, task, 'verified')
    }
    const next = owner.id === card.id ? state : this.store.state(owner.id) ?? { phase: 'waiting', since: this.store.now() }
    if (state.directBranch) next.directBranch = state.directBranch
    next.feedback = feedback
    next.done = []
    next.failures = []
    next.roundStarted = this.store.now()
    delete next.reworkSteps
    delete next.resumeRequested
    delete next.answer
    delete next.pendingVerification
    delete next.checkpoint
    delete next.deferredCheck
    delete next.manualChecks
    delete next.approvedHead
    delete next.mergeChoice
    delete next.approved
    delete next.plan
    this.shift(owner.id, next, 'rejected', feedback)
    this.schedule(owner.id)
  }

  private merged(card: Card, flow: Flow) {
    this.shift(card.id, flow, 'merged')
    for (const task of this.store.repo.listSubtasks(card.id)) {
      const state = this.store.state(task.id)
      if (state) this.shift(task.id, state, 'merged')
    }
    for (const fix of this.store.repo.findCardsBySource(card.id, 'bug')) {
      const state = this.store.state(fix.id)
      if (state?.repairOf === card.id && state.phase === 'verified') {
        this.shift(fix.id, state, 'merged')
        this.store.cards.archive(fix.id)
      }
    }
    this.store.comments.add(card.id, flow.directBranch
      ? `验收与验证通过，改动保留在当前分支 ${flow.directBranch}。`
      : '验收与合并验证通过，已完成合并。', 'system')
    this.workflow.systemHooks?.merged(card)
    this.wake(cardProjectId(card))
    this.refreshProfile(card)
  }

  private refreshProfile(card: Card) {
    try {
      const project = this.store.repo.projectForCard(card)
      const key = 'profile:' + (project.repoId ?? project.id)
      const prev = JSON.parse(this.store.repo.getSetting(key) ?? 'null') as ReturnType<typeof inspectProject> | null
      const count = Number(this.store.repo.getSetting(key + ':merges') ?? 0) + 1
      const cfg = this.config.get(project.id)
      const changes = prev?.commit ? git(project.path, 'diff', '--numstat', prev.commit, 'HEAD') : ''
      const lines = changes
        .split('\n')
        .map((x) => x.split('\t'))
        .reduce((n, row) => n + (Number(row[0]) || 0) + (Number(row[1]) || 0), 0)
      if (
        prev &&
        count < cfg.reassessMerges &&
        lines * 100 < cfg.reassessPercent * Math.max(prev.lines, 1) &&
        !/package\.json|workspace|lock\./.test(changes)
      ) {
        this.store.repo.setSetting(key + ':merges', String(count))
        return
      }
      const profile = inspectProject(project.path)
      this.store.repo.setSetting(key, JSON.stringify(profile))
      this.store.repo.setSetting(key + ':merges', '0')
      if (prev && prev.size !== profile.size)
        this.store.comments.add(card.id, '项目规模已变为' + profile.size + '，请检查自检、并发与工作树设置。', 'system')
    } catch {
      /* 合并已提交，画像读取失败不能导致再次合并 */
    }
  }

  isMerging(path: string) {
    return this.merging.has(path)
  }

  private canReopen(card: Card, flow: Flow, path: string, current: string): boolean {
    if (!flow.head || flow.head === current || this.isMerging(path)) return false
    const ready = [card, ...this.sharedFeatures(card, flow)].every(item => {
      const peer = this.store.state(item.id)
      return !!peer && peer.branch === flow.branch && peer.head === flow.head && peer.target === flow.target &&
        (peer.phase === 'in_acceptance' || peer.phase === 'awaiting_merge' ||
          (peer.phase === 'merging' && peer.refs?.length && peer.refs.every(id => this.store.state(id)?.branch === flow.branch)))
    })
    if (!ready) return false
    try { git(path, 'merge-base', '--is-ancestor', flow.head, current); return true }
    catch { return false }
  }

  async reopenAcceptance(card: Card, previousOid: unknown, sourceOid: unknown) {
    const flow = this.store.state(card.id)
    const { path } = this.store.repo.projectForCard(card)
    invariant(flow?.head && flow.head === previousOid && (flow.phase === 'in_acceptance' || flow.phase === 'awaiting_merge'),
      'conflict', '验收状态已变化，请刷新')
    const refs = readMergeRefs(path, this.pool.git, flow)
    invariant(refs && refs.sourceOid === sourceOid && this.canReopen(card, flow, path, refs.sourceOid),
      'conflict', '请确认源分支仍包含原验收提交，刷新后再试')
    const items = [card, ...this.sharedFeatures(card, flow)]
    for (const item of items) await this.reopen(item, refs.sourceOid, 'updated-' + refs.sourceOid)
  }

  private unapprovedPeers(card: Card, flow: Flow) {
    return this.sharedFeatures(card, flow).filter(f => {
      const peer = this.store.state(f.id)
      return !peer || !['merging', 'awaiting_merge'].includes(peer.phase) ||
        peer.head !== flow.head || peer.approvedHead !== flow.head
    })
  }

  async deliveryPlan(card: Card, flow: Flow): Promise<DeliveryPlan> {
    const { path } = this.store.repo.projectForCard(card)
    const current = this.pool.git.currentBranch(path)
    if (!flow.branch) return {
      kind: 'direct', branch: flow.directBranch ?? current,
      ...(flow.manualChecks ? { manualChecks: true } : {}),
      error: flow.directBranch && flow.directBranch !== current ? '请先切回 ' + flow.directBranch + ' 再验收' : null,
    }
    const refs = readMergeRefs(path, this.pool.git, flow)
    invariant(refs, 'conflict', '源分支或目标分支不存在，请在 Git 管理中检查本地分支')
    const { sourceOid, targetOid } = refs
    const choice = { ...(flow.mergeChoice ?? branchMergeDefaults(this.store.repo)), ...refs }
    const range = targetOid + '...' + sourceOid
    const counts = await readGit(path, ['rev-list', '--count', '--left-right', range, '--'])
    const [behind = 0, ahead = 0] = counts.split(/\s+/).map(Number)
    const files = await readGit(path, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '-z', '--find-renames', range, '--'])
    const { conflicts, impact } = await mergePreflight(path, sourceOid, { name: refs.target, oid: targetOid })
    const reopen = this.canReopen(card, flow, path, sourceOid)
    return {
      kind: 'branch', current, choice, behind, ahead, files: files.split('\0').filter(Boolean).length,
      ...(flow.inPlace ? { inPlace: true } : {}),
      ...(flow.manualChecks ? { manualChecks: true } : {}),
      ...(reopen ? { previousOid: flow.head! } : {}),
      conflicts: conflicts.slice(0, 8), ...(impact ? { impact } : {}), shared: this.sharedFeatures(card, flow).length,
      pending: this.unapprovedPeers(card, flow).length,
      error: sourceOid === flow.head ? null : reopen
        ? '源分支有新提交。重新发起验收将撤销同一分支的原验收结论，不会合并。'
        : '源分支已变化，请在 Git 管理中核对并恢复原验收版本 ' + (flow.head?.slice(0,8) ?? ''),
      hold: impact?.collisions.length ? '请先移走与合并结果重名的未跟踪文件，普通 Stash 不会保存这些文件'
        : mergeHold(path, this.pool.git, { ...choice, method: 'rebase-merge' }, !!flow.inPlace),
    }
  }

  prepareAcceptance(card: Card, value?: unknown): MergeChoice | undefined {
    const flow = this.store.state(card.id)
    if (!flow || !flow.branch) {
      invariant(value === undefined, 'conflict', '这张卡没有待合并的分支')
      if (flow?.directBranch) this.assertDirectBranch(this.store.repo.projectForCard(card).path, flow)
      return
    }
    const { path } = this.store.repo.projectForCard(card)
    const refs = readMergeRefs(path, this.pool.git, flow)
    // Older clients didn't send a preview. Preserve their existing re-acceptance path:
    // merge() reopens the card if the verified commit moved, without merging it.
    if (value === undefined && refs && refs.sourceOid !== flow.head) return
    invariant(refs && refs.sourceOid === flow.head, 'conflict', '源分支或提交已变化，请重新检查验收版本')
    return value === undefined ? { ...branchMergeDefaults(this.store.repo), ...refs }
      : checkMergeChoice(path, this.pool.git, flow, value)
  }

  confirmMerge(card: Card, value: unknown) {
    const flow = this.store.state(card.id)
    invariant(card.columnKey === 'release' && flow?.phase === 'awaiting_merge' &&
      flow.approvedHead && flow.approvedHead === flow.head, 'conflict', '请先完成验收，或刷新卡片状态')
    invariant(!this.unapprovedPeers(card, flow).length, 'conflict', '请先验收共享分支的其他功能卡')
    const { path } = this.store.repo.projectForCard(card)
    const choice = checkMergeChoice(path, this.pool.git, flow, value)
    const hold = mergeHold(path, this.pool.git, choice, !!flow.inPlace)
    invariant(!hold, 'conflict', hold ?? '')
    this.merge(card, choice, true)
  }

  merge(card: Card, choice?: MergeChoice, confirmed = false) {
    this.endPreviews(card)
    const flow = this.store.state(card.id)!
    const project = this.store.repo.projectForCard(card)
    const cfg = this.config.get(cardProjectId(card), card.id)
    // 文档粒度的多张功能卡共享提交。只有每张卡都通过同一版本的验收才可合并。
    const shared = this.sharedFeatures(card, flow)
    if (choice) flow.mergeChoice = choice
    if (flow.head) flow.approvedHead = flow.head
    const hold = (note: string) => {
      delete flow.refs
      this.shift(card.id, flow, 'awaiting_merge', note)
      for (const feature of shared) {
        const peer = this.store.state(feature.id)
        if (peer?.phase !== 'merging' || !peer.refs?.includes(card.id) || peer.head !== flow.head) continue
        delete peer.refs
        this.shift(feature.id, peer, 'awaiting_merge', note)
      }
    }
    if (choice?.timing === 'manual' && !confirmed) {
      hold('验收已通过，等待手动合并')
      return
    }
    if (shared.length) {
      const pending = this.unapprovedPeers(card, flow)
      if (pending.length) {
        flow.refs = pending.map((f) => f.id)
        this.shift(card.id, flow, 'merging', '等待同一文档下的其他功能验收')
        return
      }
      if (!confirmed && shared.some(feature => {
        const peer = this.store.state(feature.id)!
        return peer.phase === 'awaiting_merge' || peer.mergeChoice?.method !== flow.mergeChoice?.method ||
          peer.mergeChoice?.cleanup !== flow.mergeChoice?.cleanup || peer.mergeChoice?.targetOid !== flow.mergeChoice?.targetOid
      })) {
        hold('共享分支的合并选择不同，请确认后再合并')
        return
      }
      for (const feature of shared) {
        const peer = this.store.state(feature.id)!
        peer.refs = [card.id]
        if (flow.mergeChoice) peer.mergeChoice = flow.mergeChoice
        this.shift(feature.id, peer, 'merging', '等待共享分支合并')
      }
      delete flow.refs
    }
    this.shift(card.id, flow, 'merging')
    const run = async () => {
      while (
        this.merging.has(project.path) ||
        [...this.writers.values()].some((w) => w.project === project.path && !w.branch)
      )
        await sleep(100)
      this.merging.add(project.path)
      const signal = AbortSignal.timeout(cfg.timeoutMinutes * 60000)
      let cwd = project.path
      let createFix: Card | undefined
      let restore: string | undefined
      let included = false
      try {
        const branch = flow.branch
        this.assertDirectBranch(cwd, flow)
        if (branch) {
          invariant(flow.target && branch !== flow.target, 'conflict', '合并目标无效')
          const refs = readMergeRefs(project.path, this.pool.git, flow)
          if (!refs) return hold('源分支或目标分支不存在，请先检查本地分支')
          const current = refs.sourceOid
          if (current !== flow.head) {
            for (const item of [card, ...shared]) await this.reopen(item, current, flow.group ?? '')
            return
          }
          const selection = flow.mergeChoice ?? { ...branchMergeDefaults(this.store.repo), ...refs }
          if (selection.targetOid !== refs.targetOid || selection.target !== refs.target ||
              selection.sourceOid !== current || selection.source !== refs.source)
            return hold('分支在等待期间更新，请检查最新提交后再确认合并')
          const reason = mergeHold(project.path, this.pool.git, selection, !!flow.inPlace)
          if (reason) return hold(reason)
          flow.mergeChoice = selection
          const children = card.type === 'feature'
            ? [card, ...shared].flatMap(feature => this.store.repo.developmentChildren(feature.id)) : []
          if (children.length) {
            try {
              this.assertIntegrated(project.path, current, children)
            } catch (error) {
              this.block(card.id, flow, 'merge_conflict', message(error))
              return
            }
          }
          if (flow.inPlace) {
            const original = this.pool.git.currentBranch(cwd)
            invariant(
              original && !dirtyTracked(cwd),
              'conflict',
              '项目目录存在未提交内容，无法安全合并',
            )
            try { git(cwd, 'switch', '--no-overwrite-ignore', '--no-guess', branch) }
            catch (e) { return hold('无法切换到源分支，请先检查工作区。' + message(e)) }
            restore = original
          } else cwd = await this.pool.lease(project, card.id, branch, flow.target, cfg, signal)
          if (head(cwd) !== current || this.pool.git.currentBranch(cwd) !== branch || dirtyTracked(cwd))
            return hold('合并工作树内容已变化，请检查后重试')
          // Already integrated by the user: never advance the source to unrelated
          // target commits. Only diverged histories need to rewrite commits.
          const counts = git(cwd, 'rev-list', '--count', '--left-right', selection.targetOid + '...' + current, '--')
          const [behind, ahead] = counts.split(/\s+/).map(Number)
          included = ahead === 0
          try {
            if (selection.method === 'rebase-merge' && behind && ahead)
              git(cwd, 'rebase', '--no-update-refs', '--no-autostash', selection.targetOid)
          } catch (e) {
            const conflicts = git(cwd, 'diff', '--name-only', '--diff-filter=U')
            const fragment = git(cwd, 'diff', '--cc').slice(0, 3000)
            try {
              git(cwd, 'rebase', '--abort')
            } catch {
              /* 保留工作区 */
            }
            throw new Error('合并冲突\n' + conflicts + '\n' + fragment + '\n' + message(e))
          }
          flow.head = head(cwd)
          flow.approvedHead = flow.head
          selection.sourceOid = flow.head
          this.store.put(card.id, flow)
          if (current !== flow.head) {
            // A later retry (e.g. the target moved during checks) must use the
            // rebased integration point, while retaining each task's original head.
            for (const child of children) {
              const member = this.store.state(child.id)!
              member.integratedHead = flow.head
              this.store.put(child.id, member)
            }
            for (const feature of shared) {
              const peer = this.store.state(feature.id)!
              peer.head = peer.approvedHead = flow.head
              peer.mergeChoice = selection
              this.store.put(feature.id, peer)
            }
          }
        }
        const before = snapshot(cwd)
        const failure = await verify(cwd, before, 'merge', [], this.store.items(card), cfg, signal, (e) => {
          this.store.record(card.id, 'merge', e, flow.group)
          this.store.saveMeasurements(project.id, cfg.sampleSize)
        }, undefined, undefined, project.path)
        if (failure) throw new Error(failure)
        for (const item of [card, ...shared]) {
          const error = await this.workflow.systemHooks?.beforeMerge(item, cwd,signal)
          if (error) {
            this.block(card.id, flow, 'merge_conflict', error)
            return
          }
        }
        if (branch) {
          invariant(head(cwd) === flow.head && !dirtyTracked(cwd), 'conflict', '合并验证期间发生变化')
          const selection = flow.mergeChoice!
          if (!included) git(cwd, 'merge-base', '--is-ancestor', selection.targetOid, 'HEAD')
          if (restore) {
            try { git(cwd, 'switch', '--no-overwrite-ignore', '--no-guess', restore) }
            catch { return hold('无法切回原分支 ' + restore + '，请先检查工作区') }
            restore = undefined
          }
          const finish = (mergedDirectory: string) => {
            git(project.path, 'merge-base', '--is-ancestor', selection.sourceOid, 'refs/heads/' + selection.target)
            this.pool.release(project, cwd)
            if (selection.cleanup !== 'delete') return
            try {
              invariant(head(project.path, 'refs/heads/' + branch) === selection.sourceOid, 'conflict', '源分支已变化')
              // Keep Git's normal -d guards, evaluating containment against the
              // actual result even when another branch is open in the main directory.
              git(mergedDirectory, 'branch', '-d', branch)
              const owner = this.store.repo.getCard(flow.owner ?? card.id)
              if (owner?.gitBranch === branch) this.store.repo.clearCardGit(owner.id, this.store.now())
            } catch {
              this.store.comments.add(card.id, '已合并，分支仍保留 ' + branch, 'system')
            }
          }
          try {
            if (this.pool.git.currentBranch(project.path) === selection.target) {
              this.pool.git.mergeBranch(project.path, branch, flow.target!, selection)
              finish(project.path)
            } else {
              const refs = readMergeRefs(project.path, this.pool.git, flow)
              invariant(refs?.targetOid === selection.targetOid && refs.sourceOid === selection.sourceOid,
                'conflict', '分支在验证期间更新，请重新确认')
              await integrateRefs(project.path,
                { name: branch, ref: 'refs/heads/' + branch, oid: selection.sourceOid },
                { name: selection.target, ref: 'refs/heads/' + selection.target, oid: selection.targetOid },
                selection.method === 'ff-only' ? 'ff-only' : 'no-ff', false, finish)
            }
          } catch (error) {
            return hold(message(error))
          }
        }
        this.merged(card, flow)
        for (const feature of shared) {
          const peer = this.store.state(feature.id)
          if (!peer || peer.phase === 'merged') continue
          delete peer.refs
          this.merged(feature, peer)
        }
      } catch (e) {
        const error = message(e)
        this.store.record(card.id, 'merge_failure', { error, head: flow.head }, flow.group)
        if (flow.directBranch || (flow.repairs ?? 0) >= cfg.maxRepairs) {
          this.block(card.id, flow, 'merge_conflict', error)
        } else {
          flow.repairs = (flow.repairs ?? 0) + 1
          const fix = this.store.cards.create(
            {
              type: 'bug',
              sourceCardId: card.id,
              ...(card.repoScope ? { repoScope: card.repoScope } : {}),
              projectId: project.id,
              columnKey: 'ready',
              tags: ['merge-fix'],
              title: '合并修复 #' + card.cardNumber + ' · ' + flow.repairs,
              body: error,
              acceptanceCriteria: '消除冲突并通过合并验证',
            },
            'system',
          )
          flow.refs = [fix.id]
          this.shift(card.id, flow, 'merging', '等待修复 #' + fix.cardNumber)
          this.store.put(fix.id, {
            phase: 'waiting',
            since: this.store.now(),
            repairOf: card.id,
            owner: flow.owner ?? card.id,
            allowed: error.split('\n').filter((line) => validPath(line) && /^[^\s]+\.\w+$/.test(line)),
            ...(flow.branch ? { branch: flow.branch, inPlace: !!flow.inPlace } : {}),
            ...(flow.target ? { target: flow.target } : {}),
          })
          createFix = fix
        }
      } finally {
        if (restore) {
          try {
            if (!dirtyTracked(cwd) && this.pool.git.currentBranch(cwd) === flow.branch)
              git(cwd, 'switch', '--no-overwrite-ignore', '--no-guess', restore)
          } catch {
            this.store.comments.add(card.id, '请手动恢复原分支 ' + restore, 'system')
          }
        }
        if (cwd !== project.path) this.pool.release(project, cwd)
        this.merging.delete(project.path)
      }
      if (createFix)
        await this.workflow.move(createFix.id, {
          toColumnKey: 'dev',
          requestId: 'merge-fix:' + createFix.id,
          triggeredBy: 'automatic',
        })
    }
    this.track(run().catch((e) => this.block(card.id, flow, 'merge_conflict', message(e))))
  }
}

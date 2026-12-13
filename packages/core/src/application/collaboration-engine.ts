import { existsSync, realpathSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { AgentAdapter, AgentRunOptions } from '../domain/agent.js'
import { capabilitiesOf } from '../domain/agent.js'
import type { Card } from '../domain/card.js'
import type { Project } from '../domain/project.js'
import { invariant } from '../domain/errors.js'
import type { WorkflowEngine, OrchestrationOutcome } from './workflow-engine.js'
import {
  CollaborationStore,
  sameRepository,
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
import { git, head, inspectProject, snapshot, read, weaker, verify, type Snapshot, type Level } from './verification.js'
import { extractReferencedFilePaths } from './code-context-extractor.js'
import { matchesAny, scopesOverlap, outOfScope } from './path-scope.js'
import {
  DANGEROUS_PERMISSION_MODES,
  MASTER_ADAPTER_KEY,
  MASTER_MODEL_KEY,
  ORCHESTRATION_MAX_WORKERS_KEY,
} from './settings-service.js'

class Pause extends Error {}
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
  resumedWip?: boolean
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const validPath = (p: string) =>
  !!p && !p.startsWith('/') && !p.includes('\\') && !p.includes(':') && !p.split('/').includes('..')
function locate(cwd: string, file: string, symbol?: string) {
  invariant(validPath(file), 'validation', '非法文件路径')
  const path = resolve(cwd, file)
  if (!existsSync(path) || relative(realpathSync(cwd), realpathSync(path)).startsWith('..')) return undefined
  const lines = read(path).split('\n')
  const index = lines.findIndex((line) =>
    symbol ? line.includes(symbol) : /\b(class|function|const|def|func|interface)\s+[\w$]+/.test(line),
  )
  if (symbol && index < 0) return undefined
  const start = Math.max(0, index)
  return {
    file,
    symbol: symbol ?? lines[start]?.match(/\b(?:class|function|const|def|func|interface)\s+([\w$]+)/)?.[1] ?? '',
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
      ? features.flatMap((f) => this.store.repo.listSubtasks(f.id).filter((x) => x.type === 'task'))
      : [card]
    return { features, siblings }
  }

  private dependencies(card: Card) {
    return this.store.deps(card.id).filter((id) => {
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
  wake(project: string) {
    const states = this.store.states(project)
    for (const [id, flow] of Object.entries(states)) {
      if (flow.phase !== 'waiting' && flow.reason !== 'dependency_failed') continue
      const card = this.store.card(id)
      const missing = this.dependencies(card)
      if (missing.length) {
        if (
          flow.phase !== 'blocked' &&
          missing.some((dep) => ['cancelled', 'blocked'].includes(states[dep]?.phase ?? ''))
        )
          this.block(id, flow, 'dependency_failed', '等待失败的依赖 ' + missing.join(', '))
        continue
      }
      if (this.scheduled.has(id) || card.columnKey !== 'dev' || this.workflow.systemHooks?.schedule(card)) continue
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
            this.wake(card.projectId)
            continue
          }
        }
      }
      if (state.phase === 'merging' && !state.refs?.length) this.merge(card)
      if (state.phase === 'awaiting_answer')
        this.alarm(id, this.config.get(card.projectId, id).answerMinutes - (this.store.now() - state.since) / 60000)
      if (['analyzing', 'running', 'interrupted', 'waiting', 'rejected'].includes(state.phase)) {
        this.shift(id, state, 'waiting', '服务重启，从已保存的阶段恢复')
        this.store.comments.add(id, '服务重启，已保留上次执行的产物。', 'system')
        this.wake(card.projectId)
      }
    }
  }
  private context(card: Card, group: string, signal: AbortSignal, options: AgentRunOptions): Context {
    const cfg = this.config.get(card.projectId, card.id)
    const project = this.store.repo.projectForCard(card)
    const prior = this.store.state(card.id)
    const flow: Flow = prior && prior.phase !== 'merged' ? prior : { phase: 'waiting', since: this.store.now() }
    flow.group = group
    const source = this.store.card(flow.repairOf ?? card.parentCardId ?? card.id)
    const adapter = cfg.roles.backend?.adapter ?? options.adapterType ?? this.workflow.defaultAdapterType()
    const lead =
      cfg.roles.lead?.adapter ??
      (this.store.repo.getSetting(MASTER_ADAPTER_KEY)?.trim() || undefined) ??
      [adapter, ...this.adapters.keys()].find((id) => {
        const a = this.adapters.get(id)
        return a && capabilitiesOf(a).level !== 'C'
      }) ??
      adapter
    const files = [
      ...new Set([
        ...(this.store.latest<string[]>(card.id, 'targets') ?? []),
        ...extractReferencedFilePaths(
          project.path,
          [card.title, card.body, card.acceptanceCriteria].join('\n'),
          cfg.maxFiles + 1,
        ),
      ]),
    ]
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
      ...((cfg.roles.backend?.model ?? options.model) ? { model: cfg.roles.backend?.model ?? options.model! } : {}),
    }
  }

  private async call<T>(c: Context, name: Template, kind: Block, input: unknown, step?: Step, attempt = 0): Promise<T> {
    c.signal.throwIfAborted()
    const a = this.adapter(step?.adapter ?? c.lead)
    const cap = capabilitiesOf(a)
    const key = step?.key ?? (name === 'protocol.repair' ? kind : name)
    const saved = c.flow.sessions?.[key]
    const session =
      saved && saved.adapter === a.type && (saved.cwd === c.cwd || cap.crossDirectoryResume) && cap.resume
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
      rendered.prompt + hints + (step ? '\n自检档位 ' + selfCheck + '，禁止全量构建和测试。none 禁止执行命令。' : '')
    const write = a.silentModes?.write
    const mode = write && !DANGEROUS_PERMISSION_MODES.has(write) ? write : a.defaultPermissionMode
    const started = this.store.now()
    const result = await this.workflow.launchWorker(
      c.card.id,
      instruction,
      {
        adapterType: a.type,
        ...(model ? { model } : {}),
        ...(step && mode ? { permissionMode: mode } : {}),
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
      const q = value as { kind: string; question: string; options: string[] }
      if (q.kind === 'implementation' && step && !attempt && capabilitiesOf(this.adapter(c.lead)).level !== 'C') {
        const answer = await this.call<{ summary: string }>(c, 'lead.answer', 'HANDOFF', {
          question: q,
          plan: c.flow.plan,
        })
        this.store.record(c.card.id, 'answer', answer, c.group)
        return this.call(c, name, kind, { input, answer }, step, attempt + 1)
      }
      c.flow.question = [q.question, ...q.options].join('\n')
      this.shift(c.card.id, c.flow, 'awaiting_answer', c.flow.question)
      this.alarm(c.card.id, c.cfg.answerMinutes)
      throw new Pause()
    }
    if (actual === 'LOCATE_MISMATCH') throw new Failure('locate_failed', JSON.stringify(value))
    return value as T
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

  private async analyze(c: Context): Promise<Plan> {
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
    if (
      !codemod &&
      !before?.codemodHash &&
      before &&
      (before.base === c.base ||
        (before.base &&
          c.base &&
          !git(c.cwd, 'diff', '--name-only', before.base, c.base, '--', ...before.steps.flatMap((s) => s.scope))))
    ) {
      before.base = c.base
      this.risks(c, before)
      return before
    }
    if (
      !codemod ||
      !before ||
      before.codemodHash !== digest(JSON.stringify(trial ?? null)) ||
      before.mode !== 'Solo' ||
      before.base !== c.base ||
      JSON.stringify(before.steps[0]?.scope) !== JSON.stringify(files)
    )
      delete flow.approved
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
      const parsed = await this.call<Plan>(c, 'lead.analyze', 'RUN_PLAN', {
        body: card.body,
        files,
        roles: Object.keys(cfg.roles),
        feedback: flow.feedback,
        answer: flow.answer,
      })
      const keys = new Set<string>()
      for (const step of parsed.steps) {
        invariant(
          !keys.has(step.key) && step.dependsOn.every((dep) => keys.has(dep)) && step.scope.length <= cfg.maxFiles,
          'validation',
          '步骤依赖或文件范围无效',
        )
        keys.add(step.key)
        const role = cfg.roles[step.role]
        plan.steps.push({
          key: step.key,
          role: step.role,
          scope: step.scope,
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
    this.risks(c, plan)
    return plan
  }

  private risks(c: Context, plan: Plan) {
    const risks = new Set<string>()
    for (const step of plan.steps) {
      if (!this.workflow.systemHooks?.shouldCodemod(c.card) && capabilitiesOf(this.adapter(step.adapter)).level === 'C')
        risks.add('受限 CLI')
      if (step.parallel) risks.add('并行步骤')
      if (step.scope.some((f) => matchesAny(f, c.cfg.sensitive))) risks.add('敏感路径')
      step.locations = step.scope.flatMap((file) => locate(c.cwd, file) ?? [])
    }
    if (new Set(plan.steps.flatMap((s) => s.scope.map((f) => f.split('/')[0]))).size > c.cfg.maxModules)
      risks.add('跨模块')
    plan.risks = [...risks].filter((r) => r === '受限 CLI' || c.cfg.conditions.includes(r))
  }

  private async checks(c: Context, level: Level, before: Snapshot, files: string[], skip = new Set<string>()) {
    c.signal.throwIfAborted()
    const after = snapshot(c.cwd)
    const loss = weaker(before, after)
    this.store.record(c.card.id, 'snapshot', { level, before, after, loss }, c.group)
    const exception =
      c.cfg.allowValidationChanges && /验证配置|测试配置|验证脚本|lint 配置/.test(c.card.acceptanceCriteria)
    if (loss.length && !exception) return 'V9 验证强度下降 ' + loss.join(', ')
    if (level !== 'merge') {
      const failure = await this.workflow.systemHooks?.verify(c.card, c.cwd, level, files, c.signal)
      if (failure) return failure
    }
    return verify(
      c.cwd,
      exception ? after : before,
      level,
      files,
      this.store.items(c.card),
      c.cfg,
      c.signal,
      (result) => {
        this.store.record(c.card.id, 'verification', { level, ...result }, c.group)
        this.store.saveMeasurements(c.project.id, c.cfg.sampleSize)
      },
      skip,
    )
  }
  private committedFiles(cwd: string, base: string) {
    if (!base || head(cwd) === base) return []
    return git(cwd, 'diff', '--no-renames', '--name-only', '-z', base, 'HEAD').split('\0').filter(Boolean)
  }

  private async perform(c: Context, step: Step, before: Snapshot, skip: Set<string>) {
    const { card, flow } = c
    const solo = flow.plan?.mode === 'Solo'
    const gitService = this.pool.git
    const old = gitService.snapshotDirtyFingerprints(c.cwd)
    const start = c.base ? head(c.cwd) : ''
    const predecessors = this.store
      .history(card.id)
      .filter((x) => x.kind === 'step_handoff' && step.dependsOn.includes((x.payload as { key: string }).key))
      .slice(0, step.dependsOn.length)
      .map((x) => x.payload)
    const upstream = this.store.deps(card.id).map((id) => this.store.latest(id, 'HANDOFF'))
    let error = '',
      previous = ''
    for (let attempt = 0; attempt <= 2; attempt++) {
      const locations = step.locations?.map((s) => locate(c.cwd, s.file, s.symbol))
      if (!attempt && locations?.some((s, i) => !s || s.hash !== step.locations?.[i]?.hash))
        throw new Failure('locate_failed', '基线定位失效 ' + step.key)
      let files: string[] = []
      let report: { summary: string; unfinished?: string[] }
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
            error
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
              contract: flow.plan?.contract,
              answer: flow.answer,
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
        files = [
          ...new Set([
            ...(flow.appliedCodemod?.files ?? []),
            ...this.committedFiles(c.cwd, start),
            ...[...after.keys(), ...old.keys()].filter((file) => old.get(file) !== after.get(file)),
          ]),
        ]
        this.store.record(card.id, 'actual', { step: step.key, files, base: start }, c.group)
        if (start && head(c.cwd) !== start) {
          const outside = step.scope.length ? outOfScope(files, step.scope) : []
          if (outside.length) throw new Failure('rework_exhausted', '越界提交 ' + outside.join(', '))
          throw new Failure('locate_failed', '写入期间 HEAD 已变更，停止提交并重新定位')
        }
      }
      const outside = step.scope.length ? outOfScope(files, step.scope) : []
      error = outside.length
        ? '越界写入 ' + outside.join(', ')
        : ((await this.checks(c, 'L1', before, files, skip)) ?? '')
      if (!error) {
        this.store.record(card.id, 'step_handoff', { key: step.key, report, files }, c.group)
        if (report.unfinished?.length)
          this.store.comments.add(card.id, '未完成项 ' + report.unfinished.join('、'), 'agent')
        return files
      }
      skip.clear()
      this.store.record(card.id, 'repair', { step: step.key, error, attempt }, c.group)
      const signature = this.signature(error)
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
              const files = await this.perform({ ...c, cwd }, step, before, new Set())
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
          this.store.put(card.id, flow)
        }
      } else {
        const step = ready[0]!
        await this.perform(c, step, before, skip)
        done.push(step.key)
        this.store.put(card.id, flow)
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
        invariant(!git(c.cwd, 'status', '--porcelain'), 'conflict', '任务分支尚有未提交改动')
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

  private async implement(c: Context) {
    const { flow, card, project, cfg } = c
    const before =
      c.resumedWip || flow.done?.length || flow.feedback || (flow.writeBase && flow.writeBase !== c.base)
        ? (this.store.latest<Snapshot>(card.id, 'baseline') ?? snapshot(c.cwd))
        : snapshot(c.cwd)
    this.store.record(card.id, 'baseline', before, c.group)
    const failures = (flow.failures ??= [])
    while (true) {
      const skip = await this.steps(c, before)
      const files = [
        ...new Set([
          ...(this.pool.git.changedPaths(c.cwd) ?? []),
          ...this.committedFiles(c.cwd, flow.writeBase ?? c.base),
        ]),
      ]
      const scope = flow.writeScope ?? flow.plan!.steps.flatMap((step) => step.scope)
      const outside = scope.length ? outOfScope(files, scope) : []
      const failure = outside.length
        ? '越界写入 ' + outside.join(', ')
        : await this.checks(c, 'L2', before, files, skip)
      if (!failure) {
        this.store.record(card.id, 'targets', [...new Set([...c.files, ...files])], c.group)
        break
      }
      const signature = this.signature(failure)
      this.store.record(card.id, 'rework', { failure, attempt: failures.length }, c.group)
      if (flow.appliedCodemod || failures.length >= cfg.maxRework || failures.at(-1) === signature)
        throw new Failure('rework_exhausted', failure)
      failures.push(signature)
      flow.feedback = failure
      flow.done = []
      this.store.put(card.id, flow)
    }
    const checkedHead = flow.branch ? head(c.cwd) : null
    if (flow.plan?.mode === 'Lead') {
      const reports = this.store
        .history(card.id)
        .filter((x) => ['STEP_REPORT', 'verification', 'actual'].includes(x.kind))
        .slice(0, 25)
      const diff = c.base ? git(c.cwd, 'diff', '--stat', c.base) : ''
      const verdict = await this.call<{ summary: string; decision: string; evidence: string[] }>(
        c,
        'lead.review',
        'VERDICT',
        { plan: flow.plan, reports, diff },
      )
      if (verdict.decision === 'rework')
        this.store.comments.add(card.id, '[审查建议] ' + verdict.summary + '\n' + verdict.evidence.join('\n'), 'agent')
      await this.call(c, 'lead.handoff', 'HANDOFF', { reports, verdict, contract: flow.plan.contract })
    }
    c.signal.throwIfAborted()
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
      invariant(head(c.cwd) === flow.head && !git(c.cwd, 'status', '--porcelain'), 'conflict', '整体验证期间发生变化')
    delete flow.pendingL3
    this.store.put(card.id, flow)
    if (failure) {
      const culprit = siblings.find((s) =>
        this.store.latest<string[]>(s.id, 'targets')?.some((path) => failure.includes(path)),
      )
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
            })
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
    delete peer.refs
    peer.head = next
    this.endPreviews(feature)
    this.shift(feature.id, peer, 'in_acceptance', '共享分支更新，请重新验收')
    this.store.comments.add(feature.id, '共享分支已更新，原验收结论失效，请重新验收。', 'system')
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
      if (flow.phase !== 'waiting') this.shift(card.id, flow, 'waiting', '等待工作区或目标文件')
      await sleep(100, undefined, { signal: c.signal })
    }
    this.writers.set(card.id, { project: project.path, branch: flow.inPlace ? '' : (flow.branch ?? ''), files })
  }

  async run(card: Card, options: AgentRunOptions, group: string, signal: AbortSignal): Promise<OrchestrationOutcome> {
    const c = this.context(card, group, signal, options)
    const { cfg, flow, source, project } = c
    const gitService = this.pool.git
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
      delete flow.refs
      const wait = this.workflow.systemHooks?.schedule(card)
      if (wait) {
        this.shift(card.id, flow, 'waiting', wait)
        return result()
      }
      invariant(sameRepository(card, source), 'conflict', '跨仓库任务必须以独立卡片执行')
      invariant(
        !options.permissionMode || !DANGEROUS_PERMISSION_MODES.has(options.permissionMode),
        'forbidden',
        '编排禁止危险权限档',
      )
      invariant(options.permissionMode !== 'read-only', 'forbidden', '开发任务需要写入权限，不能提升只读请求')
      if (!this.store.repo.getSetting('profile:' + (project.repoId ?? project.id)) && existsSync(project.path)) {
        this.store.repo.setSetting('profile:' + (project.repoId ?? project.id), JSON.stringify(inspectProject(project.path)))
      }
      flow.started ??= this.store.now()
      this.shift(card.id, flow, 'analyzing')
      if (flow.pendingL3) {
        await this.acquire(c)
        const branch = flow.featureBranch ?? flow.branch
        if (branch) {
          if (flow.inPlace) {
            const original = gitService.currentBranch(project.path)
            invariant(original && !git(project.path, 'status', '--porcelain'), 'conflict', '工作区无法安全切换分支')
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
      if (repo) {
        const target = flow.target ?? project.devBranch ?? gitService.defaultBase(project.path)
        invariant(target, 'validation', '请配置开发分支')
        flow.target = target
        const document = this.documentOf(source)
        const owner = this.store.repo.getCard(
          flow.owner ??
            (card.gitBranch ? card.id : source.gitBranch ? source.id : document?.gitBranch ? document.id : source.id),
        )
        invariant(owner, 'not_found', '验收分支归属卡不存在')
        flow.owner = owner.id
        // 关闭工作树时仍需隔离验收分支，避免直接把未验收代码写到开发分支。
        flow.inPlace ??= cfg.worktree === 'off' || (cfg.worktree === 'confirm' && !owner.gitBranch)
        const branch = flow.branch ?? owner.gitBranch ?? gitService.suggestBranch(owner)
        if (branch) {
          invariant(branch !== target, 'validation', '验收分支不能与开发分支相同')
          if (card.parentCardId && owner.id === card.id && source.type === 'feature') {
            const feature = source.gitBranch ?? gitService.suggestBranch(source)
            if (!gitService.branchExists(project.path, feature))
              gitService.createBranch(project.path, feature, options.gitBase ?? target)
            if (!source.gitBranch) this.store.repo.setCardGitBranch(source.id, feature, this.store.now())
            if (feature !== branch) flow.featureBranch = feature
          }
          if (!gitService.branchExists(project.path, branch))
            gitService.createBranch(project.path, branch, flow.featureBranch ?? options.gitBase ?? target)
          flow.branch = branch
          if (!owner.gitBranch) this.store.repo.setCardGitBranch(owner.id, branch, this.store.now())
        }
        c.base = head(project.path, branch ?? 'HEAD')
      }
      if (flow.wip && flow.branch && head(project.path, flow.branch) === flow.wip)
        c.base = head(project.path, flow.wip + '^')
      const detached =
        repo &&
        (cfg.mode !== 'Solo' || flow.plan?.mode === 'Lead' || flow.branch !== gitService.currentBranch(project.path))
      if (detached) c.cwd = this.pool.detached(project, flow.branch ?? 'HEAD')
      try {
        flow.plan = await this.analyze(c)
        this.store.record(card.id, 'contract', flow.plan.contract, group)
        this.store.record(card.id, 'plan', flow.plan, group)
      } finally {
        if (detached) this.pool.freeDetached(project, c.cwd)
        c.cwd = project.path
      }
      signal.throwIfAborted()
      const risks = flow.plan.risks
      if (
        !flow.approved &&
        (cfg.approval === 'always' || risks.includes('受限 CLI') || (cfg.approval === 'conditional' && risks.length))
      ) {
        this.shift(card.id, flow, 'awaiting_approval', risks.join('、') || '计划待审批')
        return result()
      }
      await this.acquire(c)
      if (flow.branch) {
        if (flow.inPlace) {
          const original = gitService.currentBranch(project.path)
          invariant(
            original && !git(project.path, 'status', '--porcelain'),
            'conflict',
            '项目目录存在未提交内容或处于游离状态，无法安全切换分支',
          )
          git(project.path, 'switch', flow.branch)
          restore = original
        } else {
          c.cwd = await this.pool.lease(project, card.id, flow.branch, flow.target!, cfg, signal)
          this.store.repo.setCardWorktreePath(flow.owner!, c.cwd, this.store.now())
        }
        leased = true
        if (flow.wip) {
          invariant(head(c.cwd) === flow.wip, 'conflict', 'WIP 基线已变化')
          git(c.cwd, 'reset', '--soft', flow.wip + '^')
          c.resumedWip = true
          delete flow.wip
        }
        if (head(c.cwd) !== c.base) {
          delete flow.plan
          this.shift(card.id, flow, 'waiting', '基线变化，重新分析')
          return result()
        }
      }
      if (c.base) {
        flow.writeBase ??= c.base
        flow.writeScope ??= flow.plan.steps.flatMap((step) => step.scope)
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
        if (flow.head) original.head = flow.head
        const actual = this.store.latest<{ files: string[] }>(card.id, 'actual')?.files ?? []
        if (actual.some((file) => !flow.allowed?.includes(file))) original.requiresAcceptance = true
        this.store.put(flow.repairOf, original)
      }
      return result()
    } catch (error) {
      if (signal.aborted) {
        if (message(signal.reason) === '编排总时长超限') {
          this.block(card.id, flow, 'rework_exhausted', '整卡执行时间已达到上限')
          throw signal.reason
        }
        this.shift(card.id, flow, 'cancelled', message(signal.reason))
        if (flow.repairOf) this.block(flow.repairOf, this.store.state(flow.repairOf)!, 'merge_conflict', '修复卡已取消')
        throw signal.reason
      }
      if (error instanceof Pause) return result()
      if (error instanceof Failure && error.reason === 'locate_failed' && (flow.attempts ?? 0) < 1) {
        flow.attempts = (flow.attempts ?? 0) + 1
        this.store.record(card.id, 'locate_error', error.message, group)
        delete flow.plan
        flow.done = []
        this.shift(card.id, flow, 'waiting', '重新分析定位')
        return result()
      }
      this.block(card.id, flow, error instanceof Failure ? error.reason : 'environment', message(error))
      throw error
    } finally {
      if (leased) {
        try {
          if (
            ['awaiting_answer', 'blocked', 'waiting'].includes(flow.phase) &&
            gitService.currentBranch(c.cwd) === flow.branch &&
            gitService.commitAll(c.cwd, 'WIP #' + card.cardNumber)
          ) {
            flow.wip = head(c.cwd)
            this.store.put(card.id, flow)
          }
          if (
            restore &&
            [flow.branch, flow.featureBranch].includes(gitService.currentBranch(c.cwd) ?? '') &&
            !git(c.cwd, 'status', '--porcelain')
          )
            git(c.cwd, 'switch', restore)
        } catch (e) {
          this.block(card.id, flow, 'environment', 'WIP 保存失败，已保留工作区 ' + message(e))
        } finally {
          if (!restore) this.pool.release(project, c.cwd)
        }
      }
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
      this.wake(card.projectId)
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
      state.done = []
      state.failures = []
      state.started = this.store.now()
      if (state.reason === 'locate_failed') delete state.plan
    } else if (action === 'answer') {
      invariant(
        state.phase === 'awaiting_answer' && typeof text === 'string' && text.trim(),
        'validation',
        '请提供回答',
      )
      state.answer = text
      this.store.record(id, 'answer', { question: state.question, answer: text }, state.group)
      delete state.question
      clearTimeout(this.alarms.get(id))
    } else {
      invariant(state.phase === 'awaiting_approval' && state.plan, 'conflict', '计划已失效')
      if (action === 'reject') {
        invariant(typeof text === 'string' && text.trim(), 'validation', '请填写驳回意见')
        state.feedback = text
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
                step.dependsOn.every((dep) => edited.slice(0, i).some((s) => s.key === dep)) &&
                step.scope.length <= this.config.get(card.projectId, id).maxFiles,
              'validation',
              '步骤依赖或范围无效',
            )
            return {
              ...old,
              instruction: step.instruction,
              scope: step.scope,
              dependsOn: step.dependsOn,
              parallel: step.parallel === true,
              locations: [],
            }
          })
        }
        if (action === 'solo') {
          const steps = state.plan.steps
          state.plan.mode = 'Solo'
          state.plan.steps = [
            {
              ...steps[0]!,
              instruction: card.body || card.title,
              scope: steps.flatMap((x) => x.scope),
              parallel: false,
              dependsOn: [],
            },
          ]
        }
        state.approved = true
      }
      this.store.record(id, 'approval', { action, text, plan: state.plan }, state.group)
    }
    this.shift(id, state, 'waiting')
    this.schedule(id)
  }

  private endPreviews(card: Card) {
    const project = this.store.repo.projectForCard(card)
    this.pool.releasePreviews(project, [card.id, ...this.store.repo.listSubtasks(card.id).map((task) => task.id)])
  }

  reject(card: Card, feedback: string) {
    this.endPreviews(card)
    const state = this.store.state(card.id)!
    this.store.record(card.id, 'rejection', { feedback }, state.group)
    const tasks = this.store.repo.listSubtasks(card.id).filter((x) => x.type === 'task')
    const owner =
      tasks.find(
        (x) =>
          feedback.includes('#' + x.cardNumber) ||
          this.store.latest<string[]>(x.id, 'targets')?.some((path) => feedback.includes(path)),
      ) ??
      (tasks.length
        ? this.store.cards.create({
            projectId: card.projectId,
            parentCardId: card.id,
            ...(card.repoScope ? { repoScope: card.repoScope } : {}),
            type: 'task',
            title: '验收返工 #' + card.cardNumber,
            body: feedback,
            columnKey: 'dev',
          })
        : card)
    for (const t of tasks) {
      const task = this.store.state(t.id)
      if (task) this.shift(t.id, task, 'verified')
    }
    const next = this.store.state(owner.id) ?? { phase: 'waiting', since: this.store.now() }
    next.feedback = feedback
    next.done = []
    next.failures = []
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
    this.store.comments.add(card.id, '验收与合并验证通过，已完成合并。', 'system')
    this.workflow.systemHooks?.merged(card)
    this.wake(card.projectId)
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

  merge(card: Card) {
    this.endPreviews(card)
    const flow = this.store.state(card.id)!
    const project = this.store.repo.projectForCard(card)
    const cfg = this.config.get(card.projectId, card.id)
    // 文档粒度的多张功能卡共享提交。只有每张卡都通过同一版本的验收才可合并。
    const shared = this.sharedFeatures(card, flow)
    if (shared.length) {
      const pending = shared.filter((f) => {
        const peer = this.store.state(f.id)
        return (
          peer?.phase !== 'merged' &&
          !(peer?.phase === 'merging' && peer.head === flow.head && peer.approvedHead === flow.head)
        )
      })
      if (flow.head) flow.approvedHead = flow.head
      if (pending.length) {
        flow.refs = pending.map((f) => f.id)
        this.shift(card.id, flow, 'merging', '等待同一文档下的其他功能验收')
        return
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
      try {
        const branch = flow.branch
        if (branch) {
          invariant(flow.target && branch !== flow.target, 'conflict', '合并目标无效')
          const current = head(project.path, branch)
          if (current !== flow.head) {
            for (const item of [card, ...shared]) await this.reopen(item, current, flow.group ?? '')
            return
          }
          if (card.type === 'feature') {
            const children = [card, ...shared].flatMap((feature) =>
              this.store.repo.listSubtasks(feature.id).filter((task) => task.type === 'task'),
            )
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
              original && !git(cwd, 'status', '--porcelain'),
              'conflict',
              '项目目录存在未提交内容，无法安全合并',
            )
            git(cwd, 'switch', branch)
            restore = original
          } else cwd = await this.pool.lease(project, card.id, branch, flow.target, cfg, signal)
          try {
            git(cwd, 'rebase', flow.target)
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
          this.store.put(card.id, flow)
        }
        const before = snapshot(cwd)
        const failure = await verify(cwd, before, 'merge', [], this.store.items(card), cfg, signal, (e) => {
          this.store.record(card.id, 'merge', e, flow.group)
          this.store.saveMeasurements(project.id, cfg.sampleSize)
        })
        if (failure) throw new Error(failure)
        for (const item of [card, ...shared]) {
          const error = await this.workflow.systemHooks?.beforeMerge(item, cwd,signal)
          if (error) {
            this.block(card.id, flow, 'merge_conflict', error)
            return
          }
        }
        if (branch) {
          invariant(head(cwd) === flow.head && !git(cwd, 'status', '--porcelain'), 'conflict', '合并验证期间发生变化')
          git(cwd, 'merge-base', '--is-ancestor', flow.target!, 'HEAD')
          if (restore) {
            git(cwd, 'switch', restore)
            restore = undefined
          }
          this.pool.git.mergeBranch(project.path, branch, flow.target!)
          git(project.path, 'merge-base', '--is-ancestor', flow.head!, flow.target!)
          this.pool.release(project, cwd)
          if (this.store.repo.getSetting('worktreeRetention') === 'merge-and-delete') {
            try {
              git(project.path, 'branch', '-d', branch)
              const owner = this.store.repo.getCard(flow.owner ?? card.id)
              if (owner?.gitBranch === branch) this.store.repo.clearCardGit(owner.id, this.store.now())
            } catch {
              this.store.comments.add(card.id, '已合并，分支仍保留 ' + branch, 'system')
            }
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
        if ((flow.repairs ?? 0) >= cfg.maxRepairs) {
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
            if (!git(cwd, 'status', '--porcelain')) git(cwd, 'switch', restore)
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

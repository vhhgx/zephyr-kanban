import { requireDevelopmentCard } from '../domain/card.js'
import type { KanbanDatabase } from '../storage/database.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { Card } from '../domain/card.js'
import type { CardService } from './card-service.js'
import type { CommentService } from './comment-service.js'
import { writeProfile, type Evidence } from './verification.js'
import { invariant } from '../domain/errors.js'

export type Phase =
  | 'waiting'
  | 'analyzing'
  | 'awaiting_approval'
  | 'running'
  | 'awaiting_answer'
  | 'blocked'
  | 'verified'
  | 'in_acceptance'
  | 'reworking'
  | 'rejected'
  | 'awaiting_merge'
  | 'merging'
  | 'merged'
  | 'cancelled'
  | 'interrupted'
export type Reason =
  | 'dependency_failed'
  | 'merge_conflict'
  | 'rework_exhausted'
  | 'answer_timeout'
  | 'protocol_error'
  | 'locate_failed'
  | 'scope_limit'
  | 'environment'
  | 'write_permission'
  | 'review_modified'
  | 'no_changes'
  | 'no_checks'
  | 'timeout'
export interface Criterion {
  id: string
  type: 'manual' | 'command' | 'ui' | 'api' | 'equivalence' | 'metric' | 'permission'
  check: string
  expect: string
  executable: boolean
  inheritedFrom?: string
}
export interface Step {
  key: string
  role: 'backend' | 'frontend' | 'docs' | 'test'
  instruction: string
  scope: string[]
  /** 多个测试都导入同一模块时，只在实际修改后按策略纳入范围。 */
  testCandidates?: string[]
  dependsOn: string[]
  adapter: string
  model?: string
  parallel?: boolean
  locations?: { file: string; symbol: string; line: number; endLine: number; hash: string }[]
}
export interface Plan {
  mode: 'Solo' | 'Lead'
  codemodHash?: string
  base: string
  steps: Step[]
  risks: string[]
  sensitiveFiles?: string[]
  contract: unknown
}
export interface Flow {
  phase: Phase
  since: number
  group?: string
  plan?: Plan
  approved?: boolean
  /** 旧计划获得审批后，实际检出版本上的相关文件已有变化。 */
  approvalStale?: boolean
  note?: string
  reason?: Reason
  refs?: string[]
  answer?: string
  question?: string
  pendingVerification?: { step: string; base: string; tasks: import('./verification-policy.js').TargetedCheck[] }
  suggestion?: { adapter: string; rule: string }
  repairOf?: string
  repairs?: number
  done?: string[]
  wip?: string
  branch?: string
  target?: string
  inPlace?: boolean
  /** 明确选择当前分支时只记住名称用于校验，不作为待合并的验收分支。 */
  directBranch?: string
  featureBranch?: string
  requiresAcceptance?: boolean
  attempts?: number
  allowed?: string[]
  owner?: string
  head?: string
  approvedHead?: string
  mergeChoice?: import('./git/delivery.js').MergeChoice
  pendingL3?: boolean
  manualChecks?: boolean
  reworkSteps?: string[]
  resumeRequested?: boolean
  /** 本轮与累计运行时间独立于等待用户答复的时长。 */
  roundStarted?: number
  checkpoint?: { head: string; files: Record<string, string>; done: string[]; input: string; writes: string[] }
  deferredCheck?: { targets: string[]; failure: string; files: string[] }
  appliedCodemod?: { hash: string; files: string[]; fingerprints: Record<string, string> }
  writeBase?: string
  writeScope?: string[]
  /** 本卡各步骤已经动过的文件，串行批次调度时供其他卡避让。 */
  pendingFiles?: string[]
  /** 同一目录的其他暂停项留下了失败测试。保留本卡进度，待其验证通过后再验收。 */
  waitingForTests?: { owners: string[]; files: string[] }
  /** 上次只因文件范围失败的批次，重试时先核对已有交付。 */
  scopeRetryGroup?: string
  /** 已审批计划出现额外文件时，等用户核对后再更新实际写入范围。 */
  scopeReview?: string
  retryAdapter?: string
  integratedHead?: string
  feedback?: string
  started?: number
  failures?: string[]
  sessions?: Record<string, { session: string; cwd: string; adapter: string }>
}
// 旧版会把工作区写入失败保存成待回答。只识别实际写入故障，避免误吞业务问题。
export function writePermissionFailure(text: string): boolean {
  return /approval request failed|read-only file system|(?:apply_patch|写入|编辑文件|补丁).{0,45}(?:未获批准|权限不足|权限被拒绝|permission denied|EACCES|EROFS)|(?:当前.{0,12}只读|没有写入权限|无法写入项目文件).{0,60}(?:补丁|写入|写权限|重试)/i.test(text)
}

export interface Part {
  title: string
  body: string
  criteria: Criterion[]
  dependsOn?: string[]
  key?: string
  files?: string[]
  reason?: string
  noAutomation?: boolean
}
export interface Edit {
  requestId: string
  expectedUpdatedAt: Record<string, number> | number
}
export function strings(input: unknown): input is string[] {
  return Array.isArray(input) && input.every((x) => typeof x === 'string' && x.trim())
}
export function criteria(items: unknown): asserts items is Criterion[] {
  invariant(
    Array.isArray(items) &&
      items.length > 0 &&
      items.every(
        (x) =>
          x &&
          typeof x.id === 'string' &&
          x.id.trim() &&
          typeof x.check === 'string' &&
          x.check.trim() &&
          typeof x.expect === 'string' &&
          x.expect.trim() &&
          typeof x.executable === 'boolean' &&
          ['manual', 'api', 'ui', 'command','equivalence','metric','permission'].includes(x.type) &&
          !/需配合\s*#\S+\s*才能验证/.test(x.check),
      ) &&
      new Set(items.map((x) => x.id)).size === items.length,
    'validation',
    '验收项为空、重复或不完整',
  )
}

export function sameRepository(a: Card, b: Card) {
  return (
    a.projectId === b.projectId &&
    JSON.stringify([...(a.repoScope ?? [])].sort()) === JSON.stringify([...(b.repoScope ?? [])].sort())
  )
}

export class CollaborationStore {
  wake?: (project: string) => void
  constructor(
    readonly db: KanbanDatabase,
    readonly repo: KanbanRepository,
    readonly cards: CardService,
    readonly comments: CommentService,
    readonly now: () => number,
    readonly emit: (id: string) => void,
  ) {}

  card(id: string) {
    const card = this.repo.getCard(id)
    invariant(card && card.archivedAt === null, 'not_found', '卡片不存在或已归档')
    requireDevelopmentCard(card)
    return card
  }

  state(id: string): Flow | undefined {
    const row = this.db.prepare('SELECT data FROM collaboration_cards WHERE card_id=?').pluck().get(id)
    return typeof row === 'string' ? (JSON.parse(row) as Flow) : undefined
  }

  states(project?: string): Record<string, Flow> {
    const rows = this.db
      .prepare(
        'SELECT card_id,data FROM collaboration_cards JOIN cards ON cards.id=card_id WHERE archived_at IS NULL AND (? IS NULL OR project_id=?)',
      )
      .all(project ?? null, project ?? null) as { card_id: string; data: string }[]
    return Object.fromEntries(rows.map((row) => [row.card_id, JSON.parse(row.data) as Flow]))
  }

  put(id: string, state: Flow) {
    this.db
      .prepare('INSERT OR REPLACE INTO collaboration_cards(card_id,state,data,updated_at) VALUES(?,?,?,?)')
      .run(id, state.phase, JSON.stringify(state), this.now())
    this.emit(id)
  }

  record(id: string, kind: string, data: unknown, group?: string, execution?: string) {
    this.db
      .prepare(
        'INSERT INTO collaboration_artifacts(card_id,group_id,execution_id,kind,schema_version,payload,created_at) VALUES(?,?,?,?,1,?,?)',
      )
      .run(id, group ?? null, execution ?? null, kind, JSON.stringify(data), this.now())
  }

  measurements(project: string, minimum: number) {
    const rows = this.db
      .prepare(
        `SELECT kind,payload FROM collaboration_artifacts JOIN cards ON cards.id=card_id
      WHERE project_id=? AND kind IN ('install','verification','merge') ORDER BY collaboration_artifacts.id DESC LIMIT 500`,
      )
      .all(project) as { kind: string; payload: string }[]
    const samples = new Map<string, number[]>()
    for (const row of rows) {
      const value = JSON.parse(row.payload) as Evidence & { level?: string }
      if (value.exitCode !== 0) continue
      const key = row.kind === 'install' ? 'install' : (value.level ?? 'merge') + ' ' + value.command
      const times = samples.get(key) ?? []
      if (times.length < 30) times.push(value.duration)
      samples.set(key, times)
    }
    const durations = Object.fromEntries(
      [...samples].map(([key, times]) => {
        times.sort((a, b) => a - b)
        const mid = Math.floor(times.length / 2)
        const median = (times[mid]! + times[Math.floor((times.length - 1) / 2)]!) / 2
        return [key, { medianMs: median, count: times.length }]
      }),
    )
    const l1 = Object.entries(durations)
      .filter(([key]) => key.startsWith('L1 '))
      .map(([, v]) => v)
    const selfCheck =
      l1.length && l1.every((v) => v.count >= minimum)
        ? l1.reduce((sum, v) => sum + v.medianMs, 0) < 10000
          ? 'light'
          : 'none'
        : null
    const poolSize =
      durations.install && durations.install.count >= minimum ? (durations.install.medianMs > 30000 ? 1 : 0) : null
    return { durations, recommendations: { poolSize, selfCheck } }
  }

  saveMeasurements(project: string, minimum: number) {
    const path = this.repo.getProject(project)?.path
    if (!path) return
    try {
      writeProfile(path, 'local', this.measurements(project, minimum))
    } catch {
      /* 只读目录仍可从执行记录查询 */
    }
  }

  history(id: string) {
    return (
      this.db.prepare('SELECT * FROM collaboration_artifacts WHERE card_id=? ORDER BY id DESC LIMIT 200').all(id) as {
        id: number
        group_id: string | null
        kind: string
        payload: string
        created_at: number
      }[]
    ).map((x) => ({ ...x, payload: JSON.parse(x.payload) as unknown }))
  }

  isWriteBlocked(id: string, state: Flow): boolean {
    if (state.phase === 'blocked') return state.reason === 'write_permission'
    if (state.phase !== 'awaiting_answer') return false
    // 旧版把实现错误存成了问题。只迁移原始记录匹配的实现问题，保留需求决策和选项。
    const q = this.latest<{ kind: string; question: string; options: string[] }>(id, 'QUESTION')
    return q?.kind === 'implementation' && typeof q.question === 'string' && Array.isArray(q.options) &&
      [q.question, ...q.options].join('\n') === state.question && writePermissionFailure(q.question)
  }

  latest<T>(id: string, kind: string, group?: string): T | undefined {
    const data = this.db
      .prepare('SELECT payload FROM collaboration_artifacts WHERE card_id=? AND kind=? AND (? IS NULL OR group_id=?) ORDER BY id DESC LIMIT 1')
      .pluck()
      .get(id, kind, group ?? null, group ?? null)
    return typeof data === 'string' ? (JSON.parse(data) as T) : undefined
  }

  items(card: Card): Criterion[] {
    const prior = this.latest<Criterion[]>(card.id, 'criteria')
    if (prior && prior.map((x) => x.check).join('\n') === card.acceptanceCriteria) return prior
    return (card.acceptanceCriteria || card.title)
      .split('\n')
      .filter((x) => x.trim())
      .map((check, i) => ({ id: 'AC-' + (i + 1), check, type: 'manual', executable: false, expect: '符合描述' }))
  }

  deps(id: string) {
    return this.db.prepare('SELECT dependency_id FROM card_dependencies WHERE card_id=?').pluck().all(id) as string[]
  }

  private editable(card: Card, edit: Edit) {
    const expected =
      typeof edit.expectedUpdatedAt === 'number' ? edit.expectedUpdatedAt : edit.expectedUpdatedAt?.[card.id]
    invariant(expected === card.updatedAt, 'conflict', '卡片已变更，请刷新', { cardId: card.id })
    invariant(
      !this.repo.listExecutions(card.id).some((e) => ['pending', 'running'].includes(e.status)) &&
        !this.db.prepare('SELECT 1 FROM collaboration_runs WHERE card_id=? AND ended_at IS NULL').get(card.id) &&
        ['', 'waiting', 'blocked', 'cancelled'].includes(this.state(card.id)?.phase ?? ''),
      'conflict',
      'card_running',
    )
  }

  private replace(id: string, next: string[]) {
    const card = this.card(id)
    invariant(strings(next) && next.length <= 500, 'validation', '依赖列表无效')
    this.db.prepare('DELETE FROM card_dependencies WHERE card_id=?').run(id)
    for (const dep of new Set(next)) {
      const target = this.card(dep)
      invariant(
        target.projectId === card.projectId && ['task', 'bug', 'contract'].includes(target.type),
        'validation',
        '非法依赖',
      )
      invariant(dep !== id, 'conflict', 'cycle_detected')
      this.db.prepare('INSERT INTO card_dependencies VALUES(?,?)').run(id, dep)
    }
    const cycle = this.db
      .prepare(
        'WITH RECURSIVE upstream(id) AS (SELECT dependency_id FROM card_dependencies WHERE card_id=? UNION SELECT dependency_id FROM card_dependencies JOIN upstream ON card_id=upstream.id) SELECT 1 FROM upstream WHERE id=?',
      )
      .get(id, id)
    invariant(!cycle, 'conflict', 'cycle_detected')
    this.db.prepare('UPDATE cards SET updated_at=max(updated_at+1,?) WHERE id=?').run(this.now(), id)
    this.repo.touchProject(card.projectId, this.now())
  }

  private edit<T>(op: string, edit: Edit, work: () => T): T {
    invariant(typeof edit?.requestId === 'string' && edit.requestId.trim(), 'validation', '需要 requestId')
    const fingerprint = JSON.stringify([op, edit])
    return this.repo.transaction(() => {
      const prior = this.db.prepare('SELECT * FROM collaboration_requests WHERE request_id=?').get(edit.requestId) as
        { fingerprint: string; response: string } | undefined
      if (prior) {
        invariant(prior.fingerprint === fingerprint, 'conflict', '重复请求的参数不一致')
        return JSON.parse(prior.response) as T
      }
      const result = work()
      this.db
        .prepare('INSERT INTO collaboration_requests VALUES(?,?,?)')
        .run(edit.requestId, fingerprint, JSON.stringify(result))
      return result
    })
  }

  dependencies(id: string, edit: Edit & { dependencies: string[] }) {
    const result = this.edit('dependencies:' + id, edit, () => {
      this.editable(this.card(id), edit)
      this.replace(id, edit.dependencies)
      return { card: this.card(id), dependencies: this.deps(id) }
    })
    this.emit(id)
    return result
  }

  private redirect(ids: string[], targets: string[]) {
    const affected = new Set<string>()
    for (const id of ids) {
      for (const dep of this.db
        .prepare('SELECT card_id FROM card_dependencies WHERE dependency_id=?')
        .pluck()
        .all(id) as string[]) {
        if (!ids.includes(dep) && !targets.includes(dep)) affected.add(dep)
      }
      this.db.prepare('DELETE FROM card_dependencies WHERE card_id=? OR dependency_id=?').run(id, id)
    }
    for (const id of affected) this.replace(id, [...this.deps(id), ...targets])
  }

  merge(edit: Edit & { primaryId: string; cardIds: string[] }) {
    const result = this.edit('merge', edit, () => {
      const ids = edit.cardIds
      invariant(
        strings(ids) && new Set(ids).size === ids.length && ids.length >= 2 && ids.includes(edit.primaryId),
        'validation',
        '至少选择两张任务卡并指定主卡',
      )
      invariant(
        typeof edit.expectedUpdatedAt === 'object' && edit.expectedUpdatedAt !== null,
        'validation',
        '合并需要每张卡的版本',
      )
      const main = this.card(edit.primaryId)
      const inputs = ids.map((id) => this.card(id))
      for (const card of inputs) {
        this.editable(card, edit)
        invariant(
          card.type === 'task' &&
            main.parentCardId &&
            card.parentCardId === main.parentCardId &&
            sameRepository(card, main) &&
            this.card(main.parentCardId).type === 'feature',
          'conflict',
          'cross_feature',
        )
        invariant(!card.gitBranch && !card.worktreePath, 'conflict', 'has_branch')
      }
      const deps = inputs.flatMap((c) => this.deps(c.id)).filter((id) => !ids.includes(id))
      const items = [
        ...new Map(
          inputs
            .flatMap((c) => this.items(c))
            .map((x) => [JSON.stringify([x.type, x.check, x.expect, x.executable]), x]),
        ).values(),
      ].map((x, i) => ({ ...x, id: 'AC-' + (i + 1), inheritedFrom: x.id }))
      this.cards.update(main.id, {
        body: inputs.map((c) => '## #' + c.cardNumber + ' ' + c.title + '\n' + c.body).join('\n\n'),
        acceptanceCriteria: items.map((x) => x.check).join('\n'),
      })
      this.record(main.id, 'criteria', items)
      const targets = inputs.flatMap((input) => this.latest<string[]>(input.id, 'targets') ?? [])
      this.record(main.id, 'targets', [...new Set(targets)])
      // 旧计划不能覆盖合并后的文件与验收范围。
      const state = this.state(main.id)
      if (state) {
        delete state.plan
        delete state.approved
        delete state.done
        this.put(main.id, state)
      }
      this.redirect(
        ids.filter((id) => id !== main.id),
        [main.id],
      )
      this.replace(main.id, deps)
      for (const c of inputs)
        if (c.id !== main.id) {
          this.comments.add(c.id, '已合并到 #' + main.cardNumber)
          this.comments.add(main.id, '合并来源 #' + c.cardNumber + ' ' + c.title)
          this.cards.archive(c.id)
        }
      return { card: this.card(main.id), criteria: items, dependencies: this.deps(main.id) }
    })
    this.emit(edit.primaryId)
    if (result.card.columnKey === 'dev' && result.card.projectId) this.wake?.(result.card.projectId)
    return result
  }

  split(id: string, edit: Edit & { parts: Part[] }) {
    const result = this.edit('split:' + id, edit, () => {
      const card = this.card(id)
      this.editable(card, edit)
      invariant(card.type === 'task' && !card.gitBranch && !card.worktreePath, 'conflict', 'has_branch')
      invariant(Array.isArray(edit.parts) && edit.parts.length > 1, 'validation', '需要两张以上子卡')
      const originals = this.items(card)
      for (const part of edit.parts) criteria(part?.criteria)
      const assigned = edit.parts.flatMap((p) => p.criteria.map((x) => x.inheritedFrom))
      invariant(
        originals.every((x) => assigned.includes(x.id)),
        'validation',
        'acceptance_unassigned',
      )
      const children = this.createTasks(card, edit.parts, card.parentCardId, this.deps(id))
      if (card.columnKey === 'dev') {
        for (const child of children) this.put(child.id, { phase: 'waiting', since: this.now() })
      }
      this.redirect(
        [id],
        children.map((c) => c.id),
      )
      this.comments.add(id, '已拆分为 ' + children.map((c) => '#' + c.cardNumber).join('、'))
      this.cards.archive(id)
      return { cards: children }
    })
    this.emit(id)
    const first = result.cards[0]
    if (first?.columnKey === 'dev') this.wake?.(first.projectId)
    return result
  }

  createTasks(source: Card, parts: Part[], parent: string | null, upstream: string[] = []) {
    return this.repo.transaction(() => {
      invariant(parts.length > 0 && parts.length <= 100, 'validation', '拆分数量无效')
      const keys = parts.map((p, i) => p.key ?? String(i + 1))
      invariant(new Set(keys).size === keys.length, 'validation', '子卡标识重复')
      const created = parts.map((p) => {
        criteria(p.criteria)
        invariant(
          !p.files ||
            (strings(p.files) && p.files.every((f) => !f.startsWith('/') && !f.includes('..') && !f.includes('\\'))),
          'validation',
          '非法目标路径',
        )
        invariant(typeof p.title === 'string' && typeof p.body === 'string', 'validation', '缺少标题或正文')
        const card = this.cards.create({
          type: 'task',
          projectId: source.projectId,
          ...(source.repoScope ? { repoScope: source.repoScope } : {}),
          ...(!parent && source.sourceCardId ? { sourceCardId: source.sourceCardId } : {}),
          title: p.title,
          body: p.body,
          columnKey: source.columnKey,
          acceptanceCriteria: p.criteria.map((x) => x.check).join('\n'),
          ...(parent ? { parentCardId: parent } : {}),
          ...(source.versionCardId ? { versionCardId: source.versionCardId } : {}),
        })
        this.record(card.id, 'criteria', p.criteria)
        this.record(card.id, 'targets', p.files ?? [])
        return card
      })
      created.forEach((card, i) => {
        const deps = parts[i]!.dependsOn ?? []
        invariant(strings(deps) && deps.every((x) => keys.includes(x)), 'validation', '子卡依赖不存在')
        this.replace(card.id, [...upstream, ...deps.map((x) => created[keys.indexOf(x)]!.id)])
      })
      this.record(source.id, 'split', parts)
      return created.map((c) => this.card(c.id))
    })
  }
}

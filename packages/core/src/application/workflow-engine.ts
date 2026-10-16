import { createHash, randomUUID } from 'node:crypto'
import {
  PROJECT_REVIEW_SCOPES,
  type AgentAdapter,
  type AgentContext,
  type AgentEvent,
  type AgentResult,
  type AgentRunOptions,
  type AgentTask,
  type ProjectReviewScope,
} from '../domain/agent.js'
import type { Card, CardPriority } from '../domain/card.js'
import { DomainError, invariant } from '../domain/errors.js'
import type { Execution, WorkflowTrigger } from '../domain/execution.js'
import type { GitSplitGranularity } from '../domain/git.js'
import type { Project } from '../domain/project.js'
import type { MemoryWriteRequest } from '../domain/knowledge.js'
import { normalizeVersion } from '../domain/version.js'
import type { MoveCardRequest, Transition } from '../contracts/board.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { CardService, MoveCardResult } from './card-service.js'
import type { CommentService } from './comment-service.js'
import { GitService } from './git-service.js'
import type { ExecutionOutputService } from './execution-output-service.js'
import type { KnowledgeService } from './knowledge-service.js'
import type { DocumentReviewService } from './document-review-service.js'
import type { ServiceDependencies } from './project-service.js'
import { DEFAULT_ADAPTER_KEY, DEFAULT_GIT_COMMIT_TEMPLATE, DEFAULT_PERMISSION_MODES_KEY, GIT_AUTO_COMMIT_NON_WORKTREE_KEY, GIT_COMMIT_TEMPLATE_KEY, GIT_SPLIT_GRANULARITY_KEY, WORKTREE_RETENTION_KEY } from './settings-service.js'
import { renderCommitMessage } from '../domain/commit-message.js'

export type WorkflowAction = 'run_development' | 'create_acceptance' | 'split_tasks' | 'conversation' | 'draft_requirement' | 'review_project' | 'digest_memo'

export interface WorkflowMoveResult extends MoveCardResult {
  readonly trigger: WorkflowTrigger | null
}

export interface WorkflowEvent {
  readonly type: 'trigger' | 'execution' | 'agent' | 'board'
  readonly projectId: string
  readonly cardId: string
  readonly payload: unknown
}

export interface WorkflowDependencies extends ServiceDependencies {
  readonly defaultAdapter?: string
  readonly triggerLeaseMs?: number
  readonly git?: GitService
  /** 执行输出落盘服务：传入即把 stdout/stderr 实时写盘，供后打开的窗口回放。 */
  readonly executionOutput?: ExecutionOutputService | null
}

interface ParsedTask {
  title: string
  body?: string
  acceptanceCriteria?: string
  priority?: unknown
  /** 文档里声明的版本号（AI 自由识别后归一化，如 1.6 → 1.6.0）。 */
  version?: unknown
  /** 可验证的实现步骤清单：开发进度按勾选口径计算，agent 完成一项勾一项。 */
  checklist?: unknown
}

const AGENT_PRIORITY_VALUES: ReadonlySet<string> = new Set(['none', 'low', 'medium', 'high'])
/** AI 拆卡输出的优先级只接受合法枚举，缺失或非法时保持默认。 */
function normalizeAgentPriority(value: unknown): CardPriority | undefined {
  return typeof value === 'string' && AGENT_PRIORITY_VALUES.has(value) ? value as CardPriority : undefined
}

/** AI 拆卡输出的 checklist：只收非空字符串条目，去重，单条不超 500（checklist 单项上限）。 */
function normalizeAgentChecklist(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(
    value
      .filter((item): item is string => typeof item === 'string')
      .map(item => item.trim())
      .filter(item => item.length > 0 && item.length <= 500),
  )]
}

/**
 * 把验收标准文本拆成 checklist 条目：按行切分，剥离 markdown 列表前缀
 * （`-`、`- [ ]`、`1.`、`1、`等）。超长行丢弃（checklist 单项上限 500 字符）。
 */
function parseAcceptanceCriteria(criteria: string): string[] {
  return criteria
    .split('\n')
    .map(line => line.replace(/^\s*(?:[-*+]\s*(?:\[(?: |x|X)\])?|\d+[.、)])\s*/, '').trim())
    .filter(line => line.length > 0 && line.length <= 500)
}

const MEMORY_PATTERN = /<<<MEMORY_WRITE>>>\s*([\s\S]*?)\s*<<<END_MEMORY_WRITE>>>/g
const TASKS_PATTERN = /<<<TASKS_JSON>>>\s*([\s\S]*?)\s*<<<END_TASKS_JSON>>>/
const PROJECT_REVIEW_PATTERN = /<<<PROJECT_REVIEW>>>\s*([\s\S]*?)\s*<<<END_PROJECT_REVIEW>>>/
const REQUIREMENT_PATTERN = /<<<REQUIREMENT_DOC>>>\s*([\s\S]*?)\s*<<<END_REQUIREMENT_DOC>>>/
const MEMO_PATTERN = /<<<MEMO_DIGEST>>>\s*([\s\S]*?)\s*<<<END_MEMO_DIGEST>>>/

const AGENT_EXECUTION_ACTIONS: ReadonlySet<string> = new Set([
  'run_development',
  'conversation',
  'split_tasks',
  'review_project',
  'draft_requirement',
  'digest_memo',
])

export class WorkflowEngine {
  private readonly adapters = new Map<string, AgentAdapter>()
  private readonly active = new Set<Promise<void>>()
  private readonly listeners = new Set<(event: WorkflowEvent) => void>()
  private readonly id: () => string
  private readonly now: () => number
  private readonly defaultAdapter: string
  private readonly triggerLeaseMs: number
  private readonly git: GitService
  private readonly executionOutput: ExecutionOutputService | null

  constructor(
    private readonly repository: KanbanRepository,
    private readonly cards: CardService,
    private readonly comments: CommentService,
    private readonly knowledge: KnowledgeService,
    private readonly documents: DocumentReviewService,
    dependencies: WorkflowDependencies = {},
  ) {
    this.id = dependencies.id ?? randomUUID
    this.now = dependencies.now ?? Date.now
    this.defaultAdapter = dependencies.defaultAdapter ?? 'codex'
    this.triggerLeaseMs = dependencies.triggerLeaseMs ?? 30_000
    this.git = dependencies.git ?? new GitService()
    // 执行输出落盘：WS 只推增量，后打开的 Agent 窗口靠它回放正在跑的执行已产出的内容。
    this.executionOutput = dependencies.executionOutput ?? null
  }

  registerAdapter(adapter: AgentAdapter): () => void {
    this.adapters.set(adapter.type, adapter)
    return () => {
      if (this.adapters.get(adapter.type) === adapter) this.adapters.delete(adapter.type)
    }
  }

  adapterTypes(): readonly string[] {
    return [...this.adapters.keys()].sort()
  }

  adapterConfigurations(): readonly {
    readonly type: string
    readonly permissionModes: readonly string[]
    readonly defaultPermissionMode: string | null
    readonly silentModes: { readonly review: string; readonly write: string } | null
  }[] {
    return [...this.adapters.values()]
      .map(adapter => ({
        type: adapter.type,
        permissionModes: adapter.permissionModes ?? ['default'],
        defaultPermissionMode: adapter.defaultPermissionMode ?? null,
        silentModes: adapter.silentModes ?? null,
      }))
      .sort((left, right) => left.type.localeCompare(right.type))
  }

  defaultAdapterType(): string {
    return this.resolveDefaultAdapterType()
  }

  /**
   * 默认 adapter 的解析顺序：全局设置（defaultAdapter，且当前已注册）
   * > 构造时注入的启动参数（--adapter）。设置里指向未注册的 adapter 时
   * 静默回退，避免一个失效配置把所有执行卡死。
   */
  private configuredPermissionModes(): Readonly<Record<string, string>> {
    const raw = this.repository.getSetting(DEFAULT_PERMISSION_MODES_KEY)
    if (raw === null || raw === '') return {}
    try {
      const parsed = JSON.parse(raw) as unknown
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? parsed as Record<string, string>
        : {}
    } catch {
      return {}
    }
  }

  private resolveDefaultAdapterType(): string {
    const configured = this.repository.getSetting(DEFAULT_ADAPTER_KEY)?.trim()
    if (configured !== undefined && configured !== '' && this.adapters.has(configured)) return configured
    return this.defaultAdapter
  }

  subscribe(listener: (event: WorkflowEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async move(cardId: string, request: MoveCardRequest): Promise<WorkflowMoveResult> {
    const before = this.requireCard(cardId)
    if (request.toColumnKey === 'dev') this.assertProjectActive(before.projectId)
    const result = this.cards.move(cardId, request)
    if (result.replayed) {
      return { ...result, trigger: this.triggerForTransition(result.card, result.transition.id, result.transition.fromColumnKey, result.transition.toColumnKey) }
    }
    const action = this.actionForTransition(
      result.card,
      result.transition.fromColumnKey,
      result.transition.toColumnKey,
    )
    const trigger = action === null ? null : this.ensureTrigger(result.card, result.transition.id, action, undefined, request)
    if (trigger !== null) this.dispatch(trigger)
    if (result.card.type === 'feature' && result.transition.toColumnKey === 'dev') {
      // 功能卡自身不产生触发动作；隔离意图先落到维度锚点卡，子任务调度时按链复用。
      this.recordGitIntent(result.card, request)
      this.scheduleFeatureTasks(result.card, request)
    }
    this.noteDoneReversal(result)
    this.emit({ type: 'board', projectId: result.card.projectId, cardId, payload: result })
    return { ...result, trigger }
  }

  /**
   * 「已上线」回流留痕：卡片从 done 退回 backlog/ready 是回退而非新进展，
   * 没有标记时看板统计与回溯都看不出「这张卡曾上线又被打回」。审批路径的复活
   * （`applyReviewOutput`）另有自己的评论，这里只覆盖人工/自动的普通迁移。
   */
  private noteDoneReversal(result: MoveCardResult): void {
    if (result.replayed || result.transition.fromColumnKey !== 'done') return
    const column = this.repository.getColumn(result.card.projectId, result.transition.toColumnKey)
    this.comments.add(result.card.id, `[已上线回流] 卡片从「已上线」退回「${column?.name ?? result.transition.toColumnKey}」。`, 'system')
  }

  approve(cardId: string, requestId: string): WorkflowMoveResult {
    const card = this.requireCard(cardId)
    if (card.columnKey !== 'review' && !(card.type === 'acceptance' && card.columnKey === 'test')) {
      throw new DomainError('invalid_transition', 'Card is not awaiting approval', { cardId })
    }
    if (card.reviewKind === 'knowledge_change') {
      const replayed = this.replayedApproval(cardId, requestId)
      if (replayed !== null) return replayed
      this.knowledge.applyProposal(cardId)
      const result = this.cards.move(cardId, { toColumnKey: 'done', requestId, triggeredBy: 'manual' }, { approvalExit: true })
      this.emit({ type: 'board', projectId: card.projectId, cardId, payload: result })
      return { ...result, trigger: null }
    }
    if (card.reviewKind === 'document') {
      const replayed = this.replayedApproval(cardId, requestId)
      if (replayed !== null) return replayed
      this.documents.approveByCard(cardId)
      // 只有「需求转文档」的审阅卡（sourceCardId 指向原需求卡）批准后才裂变功能卡；
      // 本地文件/远程文档的审阅批准仅归档，不拆卡。
      if (card.sourceCardId !== null) this.fanOutFeatures(card)
      const result = this.cards.move(cardId, { toColumnKey: 'done', requestId, triggeredBy: 'manual' }, { approvalExit: true })
      this.emit({ type: 'board', projectId: card.projectId, cardId, payload: result })
      return { ...result, trigger: null }
    }
    if (card.type === 'acceptance') {
      const replayed = this.replayedApproval(cardId, requestId)
      if (replayed !== null) return replayed
      this.assertProjectActive(card.projectId)
      const source = card.sourceCardId === null ? null : this.repository.getCard(card.sourceCardId)
      // 功能卡先走流转：验收通过即具备发布条件。
      if (source !== null && source.columnKey === 'test') {
        this.cards.move(source.id, {
          toColumnKey: 'release',
          requestId: `acceptance:${card.id}:source-release`,
          triggeredBy: 'automatic',
        })
      }
      // 验收卡是流程脚手架：通过即软归档，结论沉淀到功能卡，不占用待发布列。
      this.cards.archive(card.id)
      if (source !== null) {
        this.cards.noteLinkedEvent(source.id, 'acceptance.passed', {
          acceptanceCardId: card.id,
          acceptanceCardNumber: card.cardNumber,
        })
        this.comments.add(source.id, `[验收通过] 验收卡 #${card.cardNumber} 已通过并归档，本卡进入待发布。`)
      }
      // 验收通过后按留存策略处理工作树：干净才合并，冲突降级为人工提示，不阻塞验收。
      this.applyWorktreeRetention(card.sourceCardId ?? cardId)
      const transition = this.recordApproval(card, requestId)
      const result: WorkflowMoveResult = {
        card: this.requireCard(card.id),
        transition,
        replayed: false,
        trigger: null,
      }
      this.emit({ type: 'board', projectId: card.projectId, cardId, payload: result })
      return result
    }
    invariant(card.type === 'requirement', 'validation', 'Only requirement review cards can be approved')
    this.assertProjectActive(card.projectId)
    const result = this.cards.move(cardId, { toColumnKey: 'ready', requestId, triggeredBy: 'manual' }, { approvalExit: true })
    const trigger = this.ensureTrigger(result.card, result.transition.id, 'split_tasks')
    this.dispatch(trigger)
    this.emit({ type: 'board', projectId: card.projectId, cardId, payload: result })
    return { ...result, trigger }
  }

  reject(cardId: string, requestId: string, feedback: string, options: { resumeDevelopment?: boolean } = {}): WorkflowMoveResult {
    const card = this.requireCard(cardId)
    invariant(
      card.columnKey === 'review' || (card.type === 'acceptance' && card.columnKey === 'test'),
      'invalid_transition',
      'Card is not awaiting review',
    )
    invariant(feedback.trim().length > 0, 'validation', 'Rejection feedback is required')
    if (card.type === 'acceptance') this.assertProjectActive(card.projectId)
    const replayed = card.type === 'acceptance' || card.reviewKind === 'knowledge_change'
      ? this.replayedApproval(cardId, requestId)
      : null
    if (replayed !== null) return replayed
    this.comments.add(cardId, feedback)
    if (card.reviewKind === 'document') this.documents.requestChangesByCard(cardId)
    // 知识修改提案被驳回即作废：清空提案体并归档，不残留在看板。
    if (card.reviewKind === 'knowledge_change') {
      this.cards.update(cardId, { body: '', acceptanceCriteria: '' }, 'human')
      this.cards.archive(cardId)
      const transition = this.recordApproval(card, requestId)
      this.emit({ type: 'board', projectId: card.projectId, cardId, payload: this.requireCard(cardId) })
      return { card: this.requireCard(cardId), transition, replayed: false, trigger: null }
    }
    // 验收卡：先把副作用落完（含返工触发），最后才写幂等记录 —— 中途失败时重试仍会完整重跑，
    // 而不是因为记录已存在被当成「已处理过」而跳过其余副作用。
    if (card.type === 'acceptance') {
      const source = card.sourceCardId === null ? null : this.repository.getCard(card.sourceCardId)
      if (source !== null) {
        // 返工重点必须落到功能卡：下一轮验收卡据此生成，人工也能在单卡上看到全部历史。
        this.cards.noteLinkedEvent(source.id, 'acceptance.rejected', {
          acceptanceCardId: card.id,
          acceptanceCardNumber: card.cardNumber,
          feedback,
        })
        this.comments.add(source.id, `[验收驳回] ${feedback}`)
        // 是否让 Agent 接手返工由调用方权限决定：低权限调用方只记录，不触发执行。
        if (source.columnKey === 'test' && options.resumeDevelopment !== false) {
          this.cards.move(source.id, {
            toColumnKey: 'dev',
            requestId: `acceptance:${card.id}:source-rework:${requestId}`,
            triggeredBy: 'automatic',
          })
          const trigger = this.ensureTrigger(source, null, 'run_development', `acceptance:${card.id}:resume:${requestId}`)
          this.dispatch(trigger)
        }
      }
      // 验收卡随驳回软归档：返工后再进待测试时复用同一张，body 刷新为本次重点。
      this.cards.archive(card.id)
      const transition = this.recordApproval(card, requestId)
      const rejected: WorkflowMoveResult = { card: this.requireCard(card.id), transition, replayed: false, trigger: null }
      this.emit({ type: 'board', projectId: card.projectId, cardId, payload: rejected })
      return rejected
    }
    const result = this.cards.move(cardId, { toColumnKey: 'backlog', requestId, triggeredBy: 'manual' })
    this.emit({ type: 'board', projectId: card.projectId, cardId, payload: result })
    return { ...result, trigger: null }
  }

  /**
   * 不换列的审批（验收卡通过/驳回、知识提案驳回）同样要有幂等记录：requestId 命中就回放，
   * 否则重复提交会重复落评论、重复走工作树留存策略。合成迁移行用 from == to 表示「原地审批」。
   */
  private replayedApproval(cardId: string, requestId: string): WorkflowMoveResult | null {
    const replay = this.repository.getTransitionByRequestId(requestId)
    if (replay === null) return null
    if (replay.cardId !== cardId) {
      throw new DomainError('conflict', 'Request id was reused for another approval', { requestId })
    }
    return { card: this.requireCard(cardId), transition: replay, replayed: true, trigger: null }
  }

  private recordApproval(card: Card, requestId: string): Transition {
    return this.repository.insertTransition({
      id: this.id(),
      cardId: card.id,
      fromColumnKey: card.columnKey,
      toColumnKey: card.columnKey,
      triggeredBy: 'manual',
      requestId,
      createdAt: this.now(),
    })
  }

  continue(cardId: string, requestId: string, options: AgentRunOptions = {}): WorkflowTrigger {
    const card = this.requireCard(cardId)
    this.assertProjectActive(card.projectId)
    // 显式换 CLI 重试：取消旧 CLI 的排队 / 待重试触发器，避免配额耗尽的 CLI 被自动重试。
    const requestedAdapter = options.adapterType?.trim()
    if (requestedAdapter !== undefined && requestedAdapter !== '') {
      this.cancelTriggersForOtherAdapter(card, requestedAdapter)
    }
    const action = card.type === 'requirement' && card.columnKey === 'backlog' && options.conversationOnly !== true ? 'draft_requirement' : 'conversation'
    const trigger = this.ensureTrigger(card, null, action, requestId, options)
    this.dispatch(trigger)
    return trigger
  }

  /** 取消该卡片上由其它 CLI 持有的排队与待重试触发器（换 CLI 重试前调用）。 */
  private cancelTriggersForOtherAdapter(card: Card, adapterType: string): void {
    const now = this.now()
    const candidates = this.repository.listOpenTriggersForCard(card.id)
    for (const trigger of candidates) {
      if (trigger.adapterType === null || trigger.adapterType === adapterType) continue
      const cancelled = this.repository.updateTrigger(trigger.id, 'cancelled', now, { lastError: `Switched to ${adapterType}` })
      this.emitForCard(card.id, 'trigger', cancelled)
    }
  }

  /** Finalize a prepared requirement card into a document review card. */
  convertRequirementToDocument(cardId: string, _requestId: string): { card: Card; reviewCard: Card; trigger: null } {
    const card = this.requireCard(cardId)
    invariant(card.type === 'requirement' && card.columnKey === 'backlog', 'invalid_transition', 'Only backlog requirements can be converted')
    invariant(card.archivedAt === null, 'invalid_transition', 'Archived requirements cannot be converted')
    invariant(this.repository.findCardsBySource(card.id).length === 0, 'invalid_transition', 'Requirement already converted')
    invariant(card.body.trim().length > 0, 'validation', 'Requirement content is empty')
    const project = this.repository.getProject(card.projectId)
    if (project === null) throw new DomainError('not_found', 'Project not found', { projectId: card.projectId })
    const review = this.cards.create({
      projectId: card.projectId,
      type: 'requirement',
      title: `文档审阅｜${project.name}｜${card.title}`,
      body: card.body,
      acceptanceCriteria: card.acceptanceCriteria,
      columnKey: 'review',
      reviewKind: 'document',
      sourceCardId: card.id,
      tags: ['文档审阅', project.name],
    }, 'system')
    this.documents.createCardReview(review.id, review.projectId, review.body)
    // 状态机无 backlog→done 流转；转换后原卡归档（可从归档面板还原），避免把需求卡送进待审阅。
    const archived = this.cards.archive(card.id)
    this.emit({ type: 'board', projectId: card.projectId, cardId: review.id, payload: review })
    this.emit({ type: 'board', projectId: card.projectId, cardId: card.id, payload: archived })
    return { card: archived, reviewCard: review, trigger: null }
  }

  reviewProject(projectId: string, requestId?: string, options: AgentRunOptions = {}): WorkflowTrigger {
    const board = this.repository.getBoard(projectId)
    if (board === null) throw new DomainError('not_found', 'Project not found', { projectId })
    this.assertProjectActive(projectId)
    const projectCard = board.cards.find(card => card.type === 'project')
    if (projectCard === undefined) throw new DomainError('not_found', 'Project card not found', { projectId })
    const trigger = this.ensureTrigger(projectCard, null, 'review_project', requestId, options)
    this.dispatch(trigger)
    return trigger
  }

  executions(cardId: string): readonly Execution[] {
    this.requireCard(cardId)
    return this.repository.listExecutions(cardId)
  }

  projectExecutions(projectId: string): readonly Execution[] {
    if (this.repository.getProject(projectId) === null) throw new DomainError('not_found', 'Project not found', { projectId })
    return this.repository.listProjectExecutions(projectId)
  }

  /**
   * 「发布本批」= 发布不属于任何版本容器的待发布卡。版本容器卡与已归入容器的成员
   * 由 `releaseVersion` 按批次发布，这里刻意排除它们，避免绕开批次记录（项目卡回写、
   * 随版卡片数）把整只容器当普通卡上线。
   */
  releaseProject(projectId: string, requestId: string, version?: string): readonly Card[] {
    const board = this.repository.getBoard(projectId)
    if (board === null) throw new DomainError('not_found', 'Project not found', { projectId })
    this.assertProjectActive(projectId)
    const releasable = board.cards.filter(card => (
      card.columnKey === 'release' && card.versionCardId === null && card.type !== 'version'
    ))
    const released = this.repository.transaction(() => releasable.map(card => this.cards.move(card.id, {
      toColumnKey: 'done',
      requestId: `${requestId}:${card.id}`,
      triggeredBy: 'manual',
    }).card))
    if (version?.trim()) for (const card of released) this.comments.add(card.id, `[发布版本] ${version.trim()}`)
    // 审查来源的缺陷卡上线时回写修复完成，便于复审对账"这条已修"。
    for (const card of released) {
      if (card.type === 'bug' && card.reviewBatchId !== null) {
        this.comments.add(card.id, `修复完成并发布（来源审查批次 ${card.reviewBatchId.slice(0, 8)}）。`, 'system')
      }
    }
    return released
  }

  /**
   * 按版本容器发布：版本卡自身与归入它的待发布卡一起进入已上线列，
   * 并在项目卡上记录这次发布（随版卡片数写入评论，便于回溯某个版本带了什么）。
   */
  releaseVersion(versionCardId: string, requestId: string): readonly Card[] {
    const versionCard = this.repository.getCard(versionCardId)
    if (versionCard === null) throw new DomainError('not_found', 'Card not found', { cardId: versionCardId })
    invariant(versionCard.type === 'version', 'validation', '只能发布版本容器卡', { cardId: versionCardId })
    invariant(versionCard.columnKey === 'release', 'validation', '该版本不在待发布列（可能已发布）', { cardId: versionCardId })
    this.assertProjectActive(versionCard.projectId)
    const board = this.repository.getBoard(versionCard.projectId)
    if (board === null) throw new DomainError('not_found', 'Project not found', { projectId: versionCard.projectId })
    const batch = board.cards.filter(card => card.versionCardId === versionCard.id && card.columnKey === 'release')
    const released = this.repository.transaction(() => [
      this.cards.move(versionCard.id, {
        toColumnKey: 'done',
        requestId: `${requestId}:version`,
        triggeredBy: 'manual',
      }).card,
      ...batch.map(card => this.cards.move(card.id, {
        toColumnKey: 'done',
        requestId: `${requestId}:${card.id}`,
        triggeredBy: 'manual',
      }).card),
    ])
    const version = versionCard.title
    for (const card of released) this.comments.add(card.id, `[发布版本] ${version}`)
    const projectCard = board.cards.find(card => card.type === 'project')
    if (projectCard !== undefined) {
      this.comments.add(projectCard.id, `[发布版本] ${version}，随本版上线 ${batch.length} 张卡片。`)
    }
    return released
  }

  async stop(cardId: string): Promise<void> {
    const execution = this.repository.listExecutions(cardId).find(item => item.status === 'running' || item.status === 'pending')
    if (execution === undefined) throw new DomainError('not_found', 'Card has no active execution', { cardId })
    const cancelled = this.repository.finishExecutionIfOpen(execution.id, {
      status: 'cancelled',
      resultSummary: 'Stopped by user',
      exitCode: null,
      inputTokens: execution.inputTokens,
      outputTokens: execution.outputTokens,
      tokenEstimated: execution.tokenEstimated,
      endedAt: this.now(),
    })
    this.emitForCard(cardId, 'execution', cancelled)
    if (execution.triggerId !== null) {
      this.repository.settleClaimedTrigger(execution.triggerId, 'cancelled', this.now(), 'Stopped by user')
    }
    const adapter = this.adapters.get(execution.adapterType)
    if (adapter !== undefined) await adapter.stop(execution.sessionId ?? undefined)
  }

  /**
   * 取消卡片上尚未开始的执行：pending 的排队触发器，以及 failed 但重试配额未耗尽、
   * 会被 `advanceQueue` 自动重领的触发器 —— 用户点「取消」之后不该再被自动重跑。
   * 卡片从未开始执行则退回待开发。返回取消数量。
   */
  cancelQueued(cardId: string): number {
    const card = this.repository.getCard(cardId)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId })
    const now = this.now()
    const open = this.repository.listOpenTriggersForCard(cardId)
    for (const trigger of open) {
      const cancelled = this.repository.updateTrigger(trigger.id, 'cancelled', now, { lastError: 'Cancelled by user' })
      this.emitForCard(cardId, 'trigger', cancelled)
    }
    const current = open.length > 0 ? this.repository.getCard(cardId) : null
    const hasOpenExecution = this.repository.listExecutions(cardId)
      .some(execution => execution.status === 'pending' || execution.status === 'running')
    if (current?.columnKey === 'dev' && !hasOpenExecution) {
      this.cards.move(cardId, {
        toColumnKey: 'ready',
        requestId: `cancel-queued:${open[0]?.id ?? cardId}`,
        triggeredBy: 'manual',
      })
    }
    return open.length
  }

  recover(): void {
    const openExecutions = this.repository.listOpenExecutions()
    const recoveredTriggerIds = new Set<string>()
    const recoveredCards = new Set<string>()
    const recoveredBatches = new Set<string>()
    for (const execution of openExecutions) {
      const card = this.repository.getCard(execution.cardId)
      // 审查批次在同一张项目卡上有 N 条并行执行：整批一起处理（重新编排），
      // 不能把第 2..N 条当成「重复执行」中断 —— 那会让批次降级成单模型直出，
      // 丢掉交叉验证与仲裁（只有仲裁结果才允许裂变缺陷卡）。
      if (execution.reviewBatchId !== null) {
        if (recoveredBatches.has(execution.reviewBatchId)) continue
        recoveredBatches.add(execution.reviewBatchId)
        for (const sibling of openExecutions) {
          if (sibling.reviewBatchId === execution.reviewBatchId) {
            this.interruptExecution(sibling, 'Review batch interrupted by service restart; the batch is re-orchestrated')
          }
        }
        if (card !== null) recoveredCards.add(card.id)
        if (execution.triggerId !== null) {
          recoveredTriggerIds.add(execution.triggerId)
          const trigger = this.repository.getTrigger(execution.triggerId)
          // 让租约过期后重新认领，从而以「全新批次」而非「回放单条 audit」的方式执行。
          if (trigger !== null) {
            const released = this.repository.updateTrigger(trigger.id, 'claimed', this.now(), { leaseUntil: this.now() - 1 })
            this.dispatch(released)
          }
        }
        continue
      }
      if (card === null || recoveredCards.has(card.id)) {
        this.interruptExecution(execution, 'Duplicate or orphaned execution found during recovery')
        continue
      }
      recoveredCards.add(card.id)
      const trigger = execution.triggerId === null ? null : this.repository.getTrigger(execution.triggerId)
      if (trigger !== null) recoveredTriggerIds.add(trigger.id)
      this.track(trigger === null
        ? this.resumeLegacyExecution(card, execution)
        : this.resumeTriggerExecution(card, execution, trigger))
    }
    for (const unsettled of this.repository.listUnsettledTriggers()) {
      if (recoveredTriggerIds.has(unsettled.id) || recoveredCards.has(unsettled.cardId)) continue
      const completedExecution = this.repository.latestExecutionForTrigger(unsettled.id)
      if (completedExecution?.status === 'succeeded') {
        const card = this.repository.getCard(unsettled.cardId)
        if (card !== null) this.track(this.resumeTriggerExecution(card, completedExecution, unsettled))
        continue
      }
      const trigger = unsettled.status === 'claimed'
        ? this.repository.updateTrigger(unsettled.id, 'failed', this.now(), {
            leaseUntil: null,
            lastError: 'Execution ownership reclaimed after service restart',
          })
        : unsettled
      this.dispatch(trigger)
    }
  }

  async waitForIdle(): Promise<void> {
    while (this.active.size > 0) await Promise.all([...this.active])
  }

  private triggerForTransition(card: Card, transitionId: string, from: string, to: string): WorkflowTrigger | null {
    const action = this.actionForTransition(card, from, to)
    return action === null ? null : this.repository.getTriggerByIdempotencyKey(this.triggerKey(card.id, action, transitionId))
  }

  private actionForTransition(card: Card, from: string, to: string): WorkflowAction | null {
    if (card.type === 'feature') return null
    const column = this.repository.getColumn(card.projectId, card.columnKey)
    const configured = column?.triggerAction?.action
    if (configured === 'run_development' && from === 'ready' && to === 'dev') return configured
    if (configured === 'create_acceptance' && from === 'dev' && to === 'test') return configured
    return null
  }

  private scheduleFeatureTasks(feature: Card, options: AgentRunOptions = {}): void {
    // 子任务已随父卡同步到 dev 列（syncDescendantColumns），不能也不应再单独移动；
    // 直接为其创建执行触发器。Git 意图只落在维度锚点卡上，子任务触发不携带
    // gitIsolation——执行时沿 parent/source 链解析到锚点卡的工作树，实现批量共享。
    const { gitIsolation: _isolation, gitBranch: _branch, gitBase: _base, gitGranularity: _granularity, ...taskOptions } = options
    const tasks = this.repository.listSubtasks(feature.id)
      .filter(task => task.type === 'task' && task.columnKey === 'dev')
    for (const task of tasks) {
      const trigger = this.ensureTrigger(task, null, 'run_development', `feature:${feature.id}:task:${task.id}:dev`, taskOptions)
      this.dispatch(trigger)
    }
  }

  private fanOutFeatures(documentCard: Card): void {
    const existing = this.repository.findCardsBySource(documentCard.id, 'feature')
    if (existing.length > 0) return
    const sections = documentCard.body.split(/\n(?=##\s+)/).map(item => item.trim()).filter(Boolean)
    const candidates = sections.length > 0 ? sections : [documentCard.body]
    const features = candidates.filter(section => /(^|\n)##\s+/.test(section) || /^F-\d+/.test(section))
    for (const section of (features.length > 0 ? features : candidates).slice(0, 50)) {
      const first = section.split('\n')[0]!.replace(/^#+\s*/, '').trim()
      const title = first.replace(/^F-\d+\s*[:：-]?\s*/i, '').trim() || '未命名功能'
      const feature = this.cards.create({
        projectId: documentCard.projectId,
        type: 'feature',
        title: `功能｜${title}`,
        body: section,
        acceptanceCriteria: documentCard.acceptanceCriteria,
        columnKey: 'ready',
        sourceCardId: documentCard.id,
        tags: ['功能卡'],
      }, 'system')
      const taskLines = section.split('\n').filter(line => /T-\d+/i.test(line))
      for (const line of taskLines.slice(0, 50)) {
        const taskTitle = line.replace(/^\s*[-*]\s*/, '').replace(/^T-\d+\s*[:：-]?\s*/i, '').trim()
        if (taskTitle === '') continue
        this.cards.create({
          projectId: feature.projectId,
          type: 'task',
          title: taskTitle,
          body: `由功能「${feature.title}」拆分生成。`,
          acceptanceCriteria: feature.acceptanceCriteria,
          columnKey: 'ready',
          parentCardId: feature.id,
          sourceCardId: feature.id,
        }, 'system')
      }
    }
  }

  private ensureTrigger(
    card: Card,
    transitionId: string | null,
    action: WorkflowAction,
    explicitKey?: string,
    options: AgentRunOptions = {},
  ): WorkflowTrigger {
    const idempotencyKey = explicitKey ?? this.triggerKey(card.id, action, transitionId)
    const requestedAdapterType = options.adapterType?.trim() || null
    const selectedAdapter = requestedAdapterType === null
      ? (card.sessionAdapterType === null ? undefined : this.adapters.get(card.sessionAdapterType))
        ?? this.adapters.get(this.resolveDefaultAdapterType())
        ?? this.adapters.values().next().value as AgentAdapter | undefined
      : this.adapters.get(requestedAdapterType)
    const adapterType = action === 'create_acceptance' ? null : selectedAdapter?.type ?? requestedAdapterType
    // 默认档位优先级：审查动作用静默审查档；其余动作先看全局设置的「agent → 默认
    // 权限模式」映射（用户在设置里给某个 CLI 配的档位），再回退适配器声明的默认档。
    const configuredModes = this.configuredPermissionModes()
    const fallbackPermissionMode = action === 'review_project'
      ? selectedAdapter?.silentModes?.review ?? selectedAdapter?.defaultPermissionMode
      : (selectedAdapter !== undefined ? configuredModes[selectedAdapter.type] : undefined) ?? selectedAdapter?.defaultPermissionMode
    const permissionMode = action === 'create_acceptance'
      ? null
      : options.permissionMode?.trim() || fallbackPermissionMode || null
    const reviewScope = action === 'review_project' ? this.normalizeReviewScope(options.reviewScope) : []
    if (requestedAdapterType !== null && selectedAdapter === undefined) {
      throw new DomainError('validation', 'Agent adapter is not available', { adapterType: requestedAdapterType })
    }
    if (permissionMode !== null && selectedAdapter?.permissionModes !== undefined
      && !selectedAdapter.permissionModes.includes(permissionMode)) {
      throw new DomainError('validation', 'Agent permission mode is not available', { adapterType, permissionMode })
    }
    // 工作树隔离意图落到维度锚点卡上（任务/功能/文档），排队/返工/恢复执行都复用它。
    // 分支名先校验再落库：非法名称不得进入卡片（审计加固：校验时机前置）。
    const gitBranch = action === 'create_acceptance' ? null : this.recordGitIntent(card, options)
    // 多模型审查配置同样随触发器持久化：排队/恢复执行后仍按批次编排。
    const reviewAdapters = action === 'review_project' && options.adapterTypes !== undefined && options.adapterTypes.length >= 2
      ? { adapterTypes: [...new Set(options.adapterTypes)], arbiterAdapter: options.arbiterAdapter ?? null }
      : null
    // 工作树基线同样随触发器冻结：排队期间丢失会让执行切错基线，合并目标与 diff 范围都会错。
    const gitBase = action === 'create_acceptance' ? null : options.gitBase?.trim() || null
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ cardId: card.id, action, adapterType, permissionMode, reviewScope, reviewAdapters, gitIsolation: options.gitIsolation ?? null, gitGranularity: options.gitIsolation === 'worktree' ? this.granularityOf(options) : null, gitBranch, gitBase }))
      .digest('hex')
    const existing = this.repository.getTriggerByIdempotencyKey(idempotencyKey)
    if (existing !== null) {
      if (existing.actionFingerprint !== fingerprint) throw new DomainError('conflict', 'Trigger key was reused for another action')
      return existing
    }
    const now = this.now()
    return this.repository.insertTrigger({
      id: this.id(),
      cardId: card.id,
      transitionId,
      action,
      idempotencyKey,
      actionFingerprint: fingerprint,
      adapterType,
      permissionMode,
      reviewScope,
      reviewAdapters,
      gitBase,
      status: 'pending',
      attemptCount: 0,
      leaseUntil: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    })
  }

  private dispatch(trigger: WorkflowTrigger): void {
    if (trigger.status === 'succeeded' || trigger.status === 'cancelled') return
    if (AGENT_EXECUTION_ACTIONS.has(trigger.action)) {
      const card = this.repository.getCard(trigger.cardId)
      if (card !== null && this.projectHasBlockingExecution(card.projectId, this.triggerClass(trigger))) return
    }
    const promise = this.executeTrigger(trigger)
    this.track(promise)
  }

  /**
   * 并发门禁：只读审查与工作树隔离的执行可无限并行；非隔离写执行与另一条
   * 非隔离写执行互斥（同目录并发写会互相破坏）。排队的触发器等空闲后由
   * advanceQueue 重新派发。
   */
  private projectHasBlockingExecution(projectId: string, incoming: 'write' | 'parallel'): boolean {
    if (incoming === 'parallel') return false
    return this.repository.listProjectExecutions(projectId)
      .filter(execution => execution.status === 'pending' || execution.status === 'running')
      .some(execution => this.executionClass(execution) === 'write')
  }

  /** 已有执行的并发类别：审查动作与已关联工作树的执行视为可并行。 */
  private executionClass(execution: Execution): 'write' | 'parallel' {
    const trigger = execution.triggerId === null ? null : this.repository.getTrigger(execution.triggerId)
    if (trigger !== null && !AGENT_EXECUTION_ACTIONS.has(trigger.action)) return 'parallel'
    if (trigger?.action === 'review_project') return 'parallel'
    const card = this.repository.getCard(execution.cardId)
    if (card === null) return 'write'
    return this.gitOwnerOf(card).gitBranch !== null ? 'parallel' : 'write'
  }

  /** 新触发的并发类别：审查只读可并行；开发/对话在有关联工作树时可并行。 */
  private triggerClass(trigger: WorkflowTrigger): 'write' | 'parallel' {
    if (!AGENT_EXECUTION_ACTIONS.has(trigger.action)) return 'parallel'
    if (trigger.action === 'review_project') return 'parallel'
    const card = this.repository.getCard(trigger.cardId)
    if (card === null) return 'write'
    return this.gitOwnerOf(card).gitBranch !== null ? 'parallel' : 'write'
  }

  private advanceQueue(cardId: string): void {
    const card = this.repository.getCard(cardId)
    if (card === null) return
    // 派发所有当前不被门禁阻塞的排队触发器（隔离/只读任务可同时起跑）。
    const candidates = [
      ...this.repository.listPendingTriggersForProject(card.projectId),
      ...this.repository.listRecoverableDevelopmentTriggersForProject(card.projectId),
    ]
    for (const next of candidates) {
      if (this.projectHasBlockingExecution(card.projectId, this.triggerClass(next))) continue
      this.track(this.executeTrigger(next))
    }
  }

  private track(promise: Promise<void>): void {
    this.active.add(promise)
    void promise.finally(() => { this.active.delete(promise) })
  }

  private async executeTrigger(trigger: WorkflowTrigger): Promise<void> {
    const now = this.now()
    const claimed = this.repository.claimTrigger(trigger.id, now, now + this.triggerLeaseMs)
    if (claimed === null) return
    this.emitForCard(claimed.cardId, 'trigger', claimed)
    try {
      await this.executeAction(claimed, undefined)
      const completed = this.repository.settleClaimedTrigger(claimed.id, 'succeeded', this.now())
      this.emitForCard(claimed.cardId, 'trigger', completed)
    } catch (error) {
      const failed = this.repository.settleClaimedTrigger(
        claimed.id,
        'failed',
        this.now(),
        error instanceof Error ? error.message : String(error),
      )
      this.emitForCard(claimed.cardId, 'trigger', failed)
    }
    this.advanceQueue(claimed.cardId)
  }

  private async executeAction(trigger: WorkflowTrigger, recoveryExecution?: Execution): Promise<void> {
    const options = this.optionsForTrigger(trigger)
    if (trigger.action === 'create_acceptance') {
      this.createAcceptance(trigger.cardId)
    } else if (trigger.action === 'run_development' || trigger.action === 'conversation') {
      await this.runAgent(trigger.cardId, trigger.action, options, trigger.id, recoveryExecution)
    } else if (trigger.action === 'split_tasks') {
      await this.splitTasks(trigger.cardId, options, trigger.id, recoveryExecution)
    } else if (trigger.action === 'review_project') {
      await this.reviewProjectCard(trigger.cardId, options, trigger.id, recoveryExecution)
    } else if (trigger.action === 'draft_requirement') {
      await this.draftRequirement(trigger.cardId, options, trigger.id, recoveryExecution)
    } else if (trigger.action === 'digest_memo') {
      await this.digestMemoCard(trigger.cardId, options, trigger.id, recoveryExecution)
    } else {
      throw new Error(`Unsupported workflow action: ${trigger.action}`)
    }
  }

  private createAcceptance(sourceCardId: string): Card {
    const source = this.requireCard(sourceCardId)
    const existing = this.repository.findCardsBySource(source.id, 'acceptance')[0]
    if (existing !== undefined) {
      if (existing.columnKey === 'dev') {
        return this.cards.move(existing.id, {
          toColumnKey: 'test',
          requestId: `acceptance:${existing.id}:retest`,
          triggeredBy: 'automatic',
        }).card
      }
      return existing
    }
    // 上一轮验收卡已随结论软归档：复活同一张并刷新返工重点，避免卡号随返工次数膨胀。
    const archived = this.repository.listCardsBySourceIncludingArchived(source.id, 'acceptance')[0]
    if (archived !== undefined) {
      this.cards.restore(archived.id)
      const revived = this.cards.update(archived.id, {
        title: `验收：${source.title}`,
        body: this.acceptanceBody(source),
        acceptanceCriteria: source.acceptanceCriteria || archived.acceptanceCriteria,
      }, 'agent')
      this.syncAcceptanceChecklist(revived.id, source)
      return revived
    }
    const card = this.cards.create({
      projectId: source.projectId,
      type: 'acceptance',
      title: `验收：${source.title}`,
      body: this.acceptanceBody(source),
      acceptanceCriteria: source.acceptanceCriteria || '功能符合卡片描述，相关测试通过，未引入明显回归。',
      columnKey: 'test',
      sourceCardId: source.id,
    }, 'agent')
    this.syncAcceptanceChecklist(card.id, source)
    this.emit({ type: 'board', projectId: source.projectId, cardId: card.id, payload: card })
    return card
  }

  /** 验收卡正文：固定说明 + 源卡上最近一条返工重点（有则显式提示重点验收项）。 */
  private acceptanceBody(source: Card): string {
    const base = `核对 ${source.title} 的执行结果并记录返工意见。`
    const rework = this.comments.list(source.id)
      .filter(comment => comment.body.startsWith('[验收驳回]'))
      .at(-1)?.body
    if (rework === undefined) return base
    return `${base}\n\n## 上一轮返工重点\n${rework.replace('[验收驳回]', '').trim()}`
  }

  /**
   * 验收清单同步：把源卡的验收标准拆成原生 checklist 条目，用户可直接打勾记录进度。
   * 每轮重建（清空旧条目）——上一轮的勾选是旧结论，不能带进新一轮。
   */
  private syncAcceptanceChecklist(acceptanceCardId: string, source: Card): void {
    for (const item of this.cards.checklist(acceptanceCardId)) {
      this.cards.deleteChecklistItem(acceptanceCardId, item.id)
    }
    const titles = parseAcceptanceCriteria(source.acceptanceCriteria)
    for (const title of titles.length > 0 ? titles : ['核对执行结果与验收标准，未引入明显回归']) {
      this.cards.addChecklistItem(acceptanceCardId, title, 'agent')
    }
  }

  private async runAgent(
    cardId: string,
    action: 'run_development' | 'conversation',
    options: AgentRunOptions,
    triggerId: string | null = null,
    recoveryExecution?: Execution,
  ): Promise<AgentResult> {
    const card = this.requireCard(cardId)
    const result = await this.launchOrReplay(card, action === 'run_development'
      // checklist 是开发进度的唯一度量口径：完成一项立即回写，禁止提前勾或攒到最后批量勾。
      ? 'Implement the card completely. Run relevant verification before finishing. If the card context contains a checklist, mark each item done via the kanban API as soon as you actually complete it — never in advance and never batch at the end.'
      : this.conversationInstruction(card), options, triggerId, recoveryExecution)
    if (result.exitCode !== 0) throw new Error(`Agent execution failed: ${result.summary}`)
    this.applyMemoryWrites(card.projectId, result.summary)
    if (action === 'run_development' && result.exitCode === 0) {
      this.autoCommitIfEnabled(card, options)
      await this.completeDevelopment(cardId, recoveryExecution?.id ?? this.repository.listExecutions(card.id)[0]?.id ?? this.id())
    }
    return result
  }

  /**
   * 自动提交（BL-35/36）：执行成功落库后，把该次执行的改动提交到执行目录。
   * 工作树隔离执行总是提交（否则改动裸放在工作树里，验收合并拿不到）；
   * 非隔离执行直接动项目主干，风险自担，默认不提交——由用户在设置里显式开启。
   * 提交失败不阻断开发完成：改动仍在工作区，人工可补。
   */
  private autoCommitIfEnabled(card: Card, options: AgentRunOptions): void {
    // 注意用最新卡片状态判断隔离：工作树是执行启动时（resolveExecutionCwd）才创建的，
    // 执行前读的快照上 worktreePath 还是 null，会把隔离执行误判成非隔离。
    const current = this.repository.getCard(card.id) ?? card
    const isolated = current.worktreePath !== null
    if (!isolated && this.repository.getSetting(GIT_AUTO_COMMIT_NON_WORKTREE_KEY) !== 'true') return
    const project = this.repository.getProject(current.projectId)
    if (project === null || !this.git.isRepo(project.path)) return
    let cwd: string
    try {
      cwd = this.resolveExecutionCwd(current, project, options)
    } catch {
      return
    }
    const template = this.repository.getSetting(GIT_COMMIT_TEMPLATE_KEY)?.trim() || DEFAULT_GIT_COMMIT_TEMPLATE
    const message = renderCommitMessage(template, current, {
      adapterType: options.adapterType ?? current.sessionAdapterType,
      permissionMode: options.permissionMode ?? null,
    })
    try {
      if (this.git.commitAll(cwd, message)) {
        this.comments.add(current.id, `[自动提交] 本次执行改动已提交：${message.split('\n')[0]}`)
      }
    } catch (cause) {
      this.comments.add(current.id, `[自动提交失败] ${cause instanceof Error ? cause.message : 'git commit 执行失败'}；改动仍在工作区，请手动提交。`)
    }
  }

  /**
   * 对话/返工指令：文档审阅卡且有未解决批注时，改成「逐条批注」的结构化指令，
   * 让 Agent 按编号对应处理并在回复中逐条说明，避免把整段批注当自由文本理解。
   */
  private conversationInstruction(card: Card): string {
    const fallback = 'Continue the card using the latest human comments as additional instructions.'
    if (card.reviewKind !== 'document') return fallback
    const review = this.repository.getDocumentReviewByCard(card.id)
    if (review === null) return fallback
    const open = this.repository.listDocumentAnnotations(review.id).filter(item => item.status === 'open')
    if (open.length === 0) return fallback
    const items = open.map((annotation, index) => [
      `### 批注 ${index + 1}（偏移 ${annotation.startOffset}-${annotation.endOffset}）`,
      `原文引用：`,
      `> ${annotation.quote.replace(/\n/g, ' ')}`,
      annotation.contextBefore === null && annotation.contextAfter === null
        ? ''
        : `上下文：…${annotation.contextBefore ?? ''}【引用】${annotation.contextAfter ?? ''}…`,
      `修改要求：${annotation.comment}`,
    ].filter(line => line !== '').join('\n'))
    return [
      `请逐条处理文档 ${review.filePath} 的以下 ${open.length} 条人工批注，直接编辑磁盘上的该文件；`,
      '只改批注指出的内容，不要顺手重写其它段落；',
      '完成后在回复中按「批注 N：处理结果」逐条说明你做了什么。',
      '',
      ...items,
    ].join('\n')
  }

  private async splitTasks(
    cardId: string,
    options: AgentRunOptions = {},
    triggerId: string | null = null,
    recoveryExecution?: Execution,
  ): Promise<void> {
    const card = this.requireCard(cardId)
    if (this.repository.findCardsBySource(cardId, 'task').length > 0) return
    const instruction = [
      'Split this approved requirement into implementation task cards.',
      'Return only one JSON array wrapped exactly by the markers below.',
      '<<<TASKS_JSON>>>',
      '[{"title":"...","body":"...","acceptanceCriteria":"...","priority":"high|medium|low|none","version":"1.6.0","checklist":["可验证的实现步骤1","步骤2"]}]',
      '<<<END_TASKS_JSON>>>',
      'Set priority by urgency: P0/critical → high, P1 → medium, P2 or lower → low; omit when unclear.',
      // 同审查 prompt：标题要短，细节进 body。
      'Keep every title within 60 characters: name the task itself, no preamble, no trailing punctuation. Put the detail in body and acceptanceCriteria.',
      // checklist 是开发进度的唯一度量口径：条目必须是可验证的实现动作（"实现 X 接口"），
      // 不是描述性文字（"后端部分"）。每个任务 3-8 条，粒度到「完成即可勾」。
      'Include a "checklist" of 3-8 verifiable implementation steps per task: each item must be an action the developer can mark done (e.g. "Implement the export endpoint"), never a description or section label.',
      // 版本归属：文档里写了版本号就自由识别出来放进 version，归一化成 x.y.z
      // （1.6 → 1.6.0、v1.6 → 1.6.0）；文档没写版本号就整个字段省略。
      'If the source document states a version (for example "1.6", "v1.6" or "版本 1.6.0"), put it in each row as "version" normalized to three parts (1.6 → 1.6.0). Omit "version" when the document states none.',
    ].join('\n')
    const result = await this.launchOrReplay(card, instruction, options, triggerId, recoveryExecution)
    const match = TASKS_PATTERN.exec(result.summary)
    if (match === null) throw new Error('Agent did not return a TASKS_JSON block')
    const parsed = JSON.parse(match[1]!) as unknown
    invariant(Array.isArray(parsed) && parsed.length > 0 && parsed.length <= 50, 'validation', 'Agent task split is invalid')
    for (const item of parsed) {
      invariant(typeof item === 'object' && item !== null, 'validation', 'Agent task row is invalid')
      const value = item as Partial<ParsedTask>
      invariant(typeof value.title === 'string' && value.title.trim().length > 0, 'validation', 'Agent task title is invalid')
      const taskPriority = normalizeAgentPriority(value.priority)
      const versionCardId = this.splitVersionCardId(card.projectId, value.version)
      const task = this.cards.create({
        projectId: card.projectId,
        type: 'task',
        title: value.title,
        body: typeof value.body === 'string' ? value.body : '',
        acceptanceCriteria: typeof value.acceptanceCriteria === 'string' ? value.acceptanceCriteria : '',
        ...(taskPriority === undefined ? {} : { priority: taskPriority }),
        columnKey: 'ready',
        sourceCardId: card.id,
        ...(versionCardId === null ? {} : { versionCardId }),
      }, 'agent')
      // checklist 是开发进度的度量口径：拆卡时一并落库，agent 开发时逐项勾掉。
      for (const step of normalizeAgentChecklist(value.checklist)) {
        this.cards.addChecklistItem(task.id, step, 'agent')
      }
    }
    this.emit({ type: 'board', projectId: card.projectId, cardId, payload: { split: parsed.length } })
  }

  /**
   * 文档里声明了版本号时，拆分出的卡自动归入该版本的容器：容器已存在就复用，
   * 不存在就在待发布列建一张（标题即归一化后的版本号）。版本号识别不出来
   * 或格式非法时返回 null——拆卡是主流程，不该被一个写错的版本号带崩。
   */
  private splitVersionCardId(projectId: string, rawVersion: unknown): string | null {
    if (typeof rawVersion !== 'string' || rawVersion.trim() === '') return null
    let version: string
    try {
      version = normalizeVersion(rawVersion)
    } catch {
      return null
    }
    const existing = this.repository.getBoard(projectId)?.cards.find(card => card.type === 'version' && card.title === version)
    if (existing !== undefined) return existing.id
    try {
      return this.cards.create({ projectId, type: 'version', title: version, columnKey: 'release' }, 'agent').id
    } catch {
      return null
    }
  }

  private async reviewProjectCard(
    cardId: string,
    options: AgentRunOptions = {},
    triggerId: string | null = null,
    recoveryExecution?: Execution,
  ): Promise<void> {
    const card = this.requireCard(cardId)
    invariant(card.type === 'project', 'validation', 'Project review requires a project card')
    const reviewScope = this.normalizeReviewScope(options.reviewScope)
    const instruction = this.reviewInstruction(reviewScope, this.existingBugBrief(card.id))
    // 多模型交叉审查：≥2 个可用 adapter 时走批次编排（并行审计 + 仲裁综合）。
    const auditAdapters = (options.adapterTypes ?? []).filter(type => this.adapters.has(type))
    if (auditAdapters.length >= 2 && recoveryExecution === undefined) {
      await this.runReviewBatch(card, instruction, reviewScope, auditAdapters, options, triggerId)
      return
    }
    const result = await this.launchOrReplay(card, instruction, options, triggerId, recoveryExecution)
    if (result.exitCode !== 0) throw new Error(`Project review failed: ${result.summary}`)
    this.applyReviewOutput(card, result.summary, [])
  }

  /** 既有缺陷卡清单：复审时注入，模型据此标注与旧卡的关系，避免重复报告。 */
  private existingBugBrief(projectCardId: string): string {
    const bugs = this.repository.listCardsBySourceIncludingArchived(projectCardId, 'bug')
    if (bugs.length === 0) return ''
    const lines = bugs.slice(0, 50).map(bug => {
      const state = bug.archivedAt !== null ? '已归档'
        : bug.columnKey === 'done' ? '已修复'
        : '待修'
      return `- [${state}] ${bug.title}`
    })
    return [
      '以下是该项目既有的缺陷卡及其状态，复审时不要重复报告：',
      ...lines,
      '若你的发现与某张既有卡是同一条目，在该 bug 对象里加 "existing":"<既有卡标题>"。已修复/已归档的卡再次被报告意味着复现或未修复，请明确说明。',
    ].join('\n')
  }

  private reviewInstruction(reviewScope: readonly ProjectReviewScope[], existingBugBrief: string): string {
    const scopeInstructions: Readonly<Record<ProjectReviewScope, string>> = {
      architecture: 'Describe the project purpose, runtime shape, architecture and important module boundaries.',
      bugs: 'Find concrete bugs and risks supported by repository evidence.',
      dependencies: 'Review dependency health, configuration exposure and security-sensitive integration points.',
      tests: 'Review automated tests, build checks and delivery readiness.',
    }
    return [
      'Review this software project using repository evidence only.',
      `Review scope: ${reviewScope.join(', ')}.`,
      ...reviewScope.map(scope => scopeInstructions[scope]),
      'Return JSON wrapped exactly by these markers:',
      '<<<PROJECT_REVIEW>>>',
      '{"overview":"...","bugs":[{"title":"...","body":"...","acceptanceCriteria":"...","priority":"high|medium|low|none","sources":["codex","kimi"]}]}',
      '<<<END_PROJECT_REVIEW>>>',
      'Set each bug priority from its severity: 高风险/P0 → high, 中风险/P1 → medium, 低风险/P2 → low; omit when unclear.',
      // 标题是看板卡片上唯一可扫读的字段（卡片标题只显示两行），生成时就必须短；
      // 细节写进 body，不要把整句结论塞进标题。硬校验仍是 card.ts 的 240 字上限。
      'Keep every title within 60 characters: name the defect itself, no preamble, no trailing punctuation, no "建议/需要/可以考虑". Put the reasoning in body.',
      ...(existingBugBrief === '' ? [] : ['', existingBugBrief]),
    ].join('\n')
  }

  /**
   * 批次编排：N 个 adapter 并行只读审计（各自一条 audit 执行记录），全部落定后
   * 由仲裁 adapter 综合三份报告输出唯一结论——只有仲裁结果更新项目卡并裂变缺陷卡。
   */
  private async runReviewBatch(
    card: Card,
    instruction: string,
    reviewScope: readonly ProjectReviewScope[],
    auditAdapters: readonly string[],
    options: AgentRunOptions,
    triggerId: string | null,
  ): Promise<void> {
    const batchId = this.id()
    const audits = await Promise.all(auditAdapters.map(async type => {
      try {
        const result = await this.launch(
          card,
          instruction,
          { ...options, adapterType: type },
          triggerId,
          undefined,
          { batchId, role: 'audit', concurrent: true },
        )
        return { type, summary: result.summary, exitCode: result.exitCode }
      } catch (error) {
        return { type, summary: error instanceof Error ? error.message : String(error), exitCode: 1 }
      }
    }))
    const succeeded = audits.filter(item => item.exitCode === 0)
    // 全部失败或仅一份成功时没有仲裁价值，直接用唯一一份（或报错），避免浪费一次调用。
    if (succeeded.length === 0) throw new Error(`Project review failed: ${audits.map(item => `${item.type}: ${item.summary}`).join(' | ')}`)
    if (succeeded.length === 1) {
      this.applyReviewOutput(card, succeeded[0]!.summary, [], batchId)
      return
    }
    // 仲裁者默认排除审计者（避免自己验证自己）；没有可用候选时才回退。
    const nonAuditor = [...this.adapters.keys()].find(type => !auditAdapters.includes(type))
    const arbiterType = options.arbiterAdapter !== undefined && this.adapters.has(options.arbiterAdapter)
      ? options.arbiterAdapter
      : nonAuditor ?? succeeded[0]!.type
    const reports = succeeded.map(item => `## ${item.type} 的审计结论\n${Array.from(item.summary).slice(0, 4000).join('')}`).join('\n\n')
    const missing = audits.filter(item => item.exitCode !== 0).map(item => item.type)
    const arbiterInstruction = [
      instruction,
      '',
      '以下是多个模型针对同一项目的独立审计结论。请做交叉验证与综合：',
      '1. 多个模型共同发现的问题合并为一条，并在 sources 中列出全部发现的模型名；',
      '2. 只被单个模型发现的问题保留，但必须能在仓库中找到证据，sources 只写该模型名；',
      '3. 互相矛盾或无法验证的说法不要写入结论；',
      '4. 仍然只输出同一个 JSON 结构（overview + bugs，每条 bug 必须带 sources 字段）。',
      ...(missing.length > 0 ? [`注意：${missing.join('、')} 本次审计失败或缺席，结论基于其余模型。`] : []),
      '',
      reports,
    ].join('\n')
    const arbiter = await this.launch(
      card,
      arbiterInstruction,
      { ...options, adapterType: arbiterType },
      triggerId,
      undefined,
      { batchId, role: 'arbiter', concurrent: true },
    )
    if (arbiter.exitCode !== 0) throw new Error(`Project review arbiter failed: ${arbiter.summary}`)
    this.applyReviewOutput(card, arbiter.summary, Array.from(new Set(succeeded.map(item => item.type))), batchId)
  }

  /** 解析审查输出：更新项目卡概览并裂变缺陷卡（带发现来源标签）。 */
  /** 标题规范化：复审去重对大小写/标点/空白不敏感（措辞微调不重复建卡）。 */
  private normalizeBugTitle(title: string): string {
    return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  }

  private applyReviewOutput(card: Card, summary: string, crossCheckedBy: readonly string[], batchId: string | null = null): void {
    const match = PROJECT_REVIEW_PATTERN.exec(summary)
    let overview = summary
    let bugs: (ParsedTask & { sources?: unknown; existing?: unknown })[] = []
    if (match !== null) {
      const parsed = JSON.parse(match[1]!) as { overview?: unknown; bugs?: unknown }
      invariant(typeof parsed.overview === 'string' && parsed.overview.trim().length > 0, 'validation', 'Project overview is invalid')
      invariant(Array.isArray(parsed.bugs) && parsed.bugs.length <= 100, 'validation', 'Project bug list is invalid')
      overview = parsed.overview
      bugs = parsed.bugs.flatMap(item => {
        if (typeof item !== 'object' || item === null) return []
        const value = item as Partial<ParsedTask> & { sources?: unknown; existing?: unknown }
        return typeof value.title === 'string' && value.title.trim() !== ''
          ? [{ ...value, title: value.title } as ParsedTask & { sources?: unknown; existing?: unknown }]
          : []
      })
    }
    this.cards.update(card.id, { body: overview }, 'agent')
    // 去重集含已归档/已完成卡：复审不得因为卡被收起来而重报同一缺陷。
    const existingBugs = this.repository.listCardsBySourceIncludingArchived(card.id, 'bug')
    const reportedKeys = new Set<string>()
    for (const bug of bugs) {
      const bugPriority = normalizeAgentPriority(bug.priority)
      const sources = Array.isArray(bug.sources)
        ? bug.sources.filter((item): item is string => typeof item === 'string')
        : crossCheckedBy
      const confidence = sources.length >= 2 ? `共识×${sources.length} ${sources.join('+')}` : sources[0]
      const matchExisting = existingBugs.find(existing =>
        this.normalizeBugTitle(existing.title) === this.normalizeBugTitle(bug.title)
        || (typeof bug.existing === 'string' && this.normalizeBugTitle(existing.title) === this.normalizeBugTitle(bug.existing)),
      )
      if (matchExisting !== undefined) {
        reportedKeys.add(matchExisting.id)
        // 先复活、后改写：`cards.update` 要求卡片未归档（与 move / reorder 同一不变量），
        // 被复审再次报告的归档缺陷卡必须 restore 之后才能刷新正文与标签。
        const revived = matchExisting.archivedAt !== null
        if (revived) this.cards.restore(matchExisting.id)
        // 已有卡：刷新正文/验收/标签；已完成的卡被再次报告 = 复现或未修好，复活回待开发
        this.cards.update(matchExisting.id, {
          body: bug.body ?? '',
          acceptanceCriteria: bug.acceptanceCriteria ?? '',
          ...(bugPriority === undefined ? {} : { priority: bugPriority }),
          tags: [...new Set([...matchExisting.tags, '交叉审查', ...(confidence === undefined ? [] : [confidence])])],
        }, 'agent')
        if (matchExisting.columnKey === 'done' || revived) {
          this.comments.add(matchExisting.id, '复审再次报告该缺陷：可能未修复或已复现，卡片已复活。', 'system')
          if (this.requireCard(matchExisting.id).columnKey === 'done') {
            this.cards.move(matchExisting.id, { toColumnKey: 'ready', requestId: `review-revive:${matchExisting.id}:${this.now()}`, triggeredBy: 'automatic' })
          }
        }
        continue
      }
      this.cards.create({
        projectId: card.projectId,
        type: 'bug',
        title: bug.title,
        body: bug.body ?? '',
        acceptanceCriteria: bug.acceptanceCriteria ?? '',
        ...(bugPriority === undefined ? {} : { priority: bugPriority }),
        columnKey: 'ready',
        sourceCardId: card.id,
        reviewBatchId: batchId,
        ...(confidence === undefined ? {} : { tags: ['交叉审查', confidence] }),
      }, 'agent')
    }
    // 本轮未被报告的已完成缺陷 → 标记"复审未复现"（修好的证据）。
    for (const existing of existingBugs) {
      if (existing.columnKey === 'done' && !reportedKeys.has(existing.id)) {
        this.comments.add(existing.id, '本轮复审未再报告该缺陷，视为已修复。', 'system')
      }
    }
    this.knowledge.memoryWrite(card.projectId, {
      type: 'finding',
      title: batchId === null ? 'Initial project review' : `项目交叉审查（批次 ${batchId.slice(0, 8)}）`,
      content: Array.from(overview).slice(0, 500).join(''),
      targetFile: 'OVERVIEW.md',
    })
    this.emit({ type: 'board', projectId: card.projectId, cardId: card.id, payload: { reviewed: true, bugs: bugs.length } })
  }

  private async draftRequirement(
    cardId: string,
    options: AgentRunOptions = {},
    triggerId: string | null = null,
    recoveryExecution?: Execution,
  ): Promise<void> {
    const card = this.requireCard(cardId)
    invariant(card.type === 'requirement', 'validation', 'Requirement drafting requires a requirement card')
    if (recoveryExecution?.status === 'succeeded' && card.columnKey === 'review') return
    invariant(card.columnKey === 'backlog', 'validation', 'Requirement drafting requires a backlog requirement card')
    const result = await this.launchOrReplay(card, [
      'Turn the requirement discussion and comments into a reviewable requirement document.',
      'Return JSON wrapped exactly by these markers:',
      '<<<REQUIREMENT_DOC>>>',
      '{"body":"Markdown requirement document","acceptanceCriteria":"Testable acceptance criteria"}',
      '<<<END_REQUIREMENT_DOC>>>',
    ].join('\n'), options, triggerId, recoveryExecution)
    const match = REQUIREMENT_PATTERN.exec(result.summary)
    if (match === null) throw new Error('Agent did not return a REQUIREMENT_DOC block')
    const parsed = JSON.parse(match[1]!) as { body?: unknown; acceptanceCriteria?: unknown }
    invariant(typeof parsed.body === 'string' && parsed.body.trim() !== '', 'validation', 'Requirement document body is invalid')
    invariant(typeof parsed.acceptanceCriteria === 'string', 'validation', 'Requirement acceptance criteria is invalid')
    this.cards.update(card.id, { body: parsed.body, acceptanceCriteria: parsed.acceptanceCriteria }, 'agent')
    await this.move(card.id, {
      toColumnKey: 'review',
      requestId: `draft:${card.id}:${this.id()}`,
      triggeredBy: 'automatic',
    })
  }

  /** 触发备忘的 AI 分析；分析失败时原文保留，可重复调用重试。 */
  digestMemo(cardId: string, requestId: string, options: AgentRunOptions = {}): WorkflowTrigger {
    const card = this.requireCard(cardId)
    this.assertProjectActive(card.projectId)
    const trigger = this.ensureTrigger(card, null, 'digest_memo', requestId, options)
    this.dispatch(trigger)
    return trigger
  }

  private async digestMemoCard(
    cardId: string,
    options: AgentRunOptions = {},
    triggerId: string | null = null,
    recoveryExecution?: Execution,
  ): Promise<void> {
    const card = this.requireCard(cardId)
    invariant(card.type === 'memo', 'validation', 'Memo digesting requires a memo card')
    if (recoveryExecution?.status === 'succeeded' && card.memoAnalysis !== null) return
    invariant(card.columnKey === 'backlog', 'validation', 'Memo digesting requires a backlog memo card')
    const result = await this.launchOrReplay(card, [
      'Analyze the user\'s memo note: the card body is the user\'s original input, comments may add context.',
      'Summarize what this note actually is, in one concise Chinese paragraph.',
      'Decide how it should be displayed: "text" for plain prose, "checklist" only when the note is clearly a list of actions or items.',
      'Return JSON wrapped exactly by these markers:',
      '<<<MEMO_DIGEST>>>',
      '{"summary":"Concise Chinese summary of what this memo is","format":"text|checklist","items":["Checklist entry; only when format is checklist"]}',
      '<<<END_MEMO_DIGEST>>>',
    ].join('\n'), options, triggerId, recoveryExecution)
    const match = MEMO_PATTERN.exec(result.summary)
    if (match === null) throw new Error('Agent did not return a MEMO_DIGEST block')
    const parsed = JSON.parse(match[1]!) as { summary?: unknown; format?: unknown; items?: unknown }
    invariant(typeof parsed.summary === 'string' && parsed.summary.trim() !== '', 'validation', 'Memo summary is invalid')
    invariant(parsed.format === 'text' || parsed.format === 'checklist', 'validation', 'Memo format is invalid')
    const items = Array.isArray(parsed.items) ? parsed.items.filter((item): item is string => typeof item === 'string') : []
    const updated = this.cards.applyMemoDigest(card.id, parsed.summary, parsed.format, items, 'agent')
    this.emit({ type: 'board', projectId: card.projectId, cardId: card.id, payload: updated })
  }

  private async launchOrReplay(
    card: Card,
    instruction: string,
    options: AgentRunOptions,
    triggerId: string | null,
    recoveryExecution?: Execution,
  ): Promise<AgentResult> {
    if (recoveryExecution?.status === 'succeeded') {
      invariant(recoveryExecution.resultSummary !== null, 'conflict', 'Succeeded execution has no result summary')
      return {
        summary: recoveryExecution.resultSummary,
        exitCode: recoveryExecution.exitCode ?? 0,
        inputTokens: recoveryExecution.inputTokens ?? 0,
        outputTokens: recoveryExecution.outputTokens ?? 0,
        tokenEstimated: recoveryExecution.tokenEstimated,
      }
    }
    return await this.launch(card, instruction, options, triggerId, recoveryExecution)
  }

  /**
   * 维度锚点解析（写意图时）：task=自身；feature=父功能卡（parentCardId）；
   * document=父功能卡的 sourceCardId 文档卡，功能卡自身则取其 sourceCardId。
   * 链断裂逐级回退，最坏落到卡片自身。
   */
  private gitAnchorFor(card: Card, granularity: GitSplitGranularity): Card {
    if (granularity === 'task') return card
    const parent = card.parentCardId === null ? null : this.repository.getCard(card.parentCardId)
    if (granularity === 'feature') return parent ?? card
    const viaParent = parent?.sourceCardId != null ? this.repository.getCard(parent.sourceCardId) : null
    if (viaParent !== null) return viaParent
    const viaSelf = card.sourceCardId === null ? null : this.repository.getCard(card.sourceCardId)
    return viaSelf ?? parent ?? card
  }

  private granularityOf(options: AgentRunOptions): GitSplitGranularity {
    if (options.gitGranularity !== undefined) return options.gitGranularity
    const configured = this.repository.getSetting(GIT_SPLIT_GRANULARITY_KEY)
    return configured === 'feature' || configured === 'document' ? configured : 'task'
  }

  /**
   * Git 归属卡解析（执行时）：沿 parent/source 链向上找最近一张已有分支意图的卡。
   * 意图写到哪张卡由触发时的维度决定；执行时只看链上事实，与设置变更解耦。
   */
  private gitOwnerOf(card: Card): Card {
    let current: Card | null = card
    const seen = new Set<string>()
    while (current !== null && !seen.has(current.id)) {
      if (current.gitBranch !== null || current.worktreePath !== null) return current
      seen.add(current.id)
      const nextId: string | null = current.parentCardId ?? current.sourceCardId
      current = nextId === null ? null : this.repository.getCard(nextId)
    }
    return card
  }

  /**
   * 工作树隔离意图落库：按维度解析锚点卡，分支名先校验再写入；锚点卡已有分支时复用。
   * 返回最终生效的分支名（未选择隔离时为 null）。
   */
  private recordGitIntent(card: Card, options: AgentRunOptions): string | null {
    if (options.gitIsolation !== 'worktree') return null
    const anchor = this.gitAnchorFor(card, this.granularityOf(options))
    const branch = anchor.gitBranch ?? (options.gitBranch?.trim() || this.git.suggestBranch(anchor))
    this.git.assertValidBranch(branch)
    if (anchor.gitBranch === null) this.repository.setCardGitBranch(anchor.id, branch, this.now())
    return branch
  }

  /**
   * 工作树留存策略：设置为 merge-and-delete 时，验收通过后在合并干跑干净的前提下
   * 合入项目开发主分支、删除工作树并清空卡片 Git 字段；任何冲突都保留现场并留言提示。
   */
  private applyWorktreeRetention(cardId: string): void {
    if (this.repository.getSetting(WORKTREE_RETENTION_KEY) !== 'merge-and-delete') return
    const card = this.repository.getCard(cardId)
    if (card === null) return
    const owner = this.gitOwnerOf(card)
    if (owner.gitBranch === null) return
    const project = this.repository.getProject(card.projectId)
    if (project === null || !this.git.isRepo(project.path)) return
    const target = project.devBranch ?? this.git.defaultBase(project.path)
    if (target === null || target === owner.gitBranch) return
    try {
      if (this.git.mergeWouldConflict(project.path, owner.gitBranch, target)) {
        this.comments.add(owner.id, `工作树分支 ${owner.gitBranch} 与 ${target} 存在合并冲突，已保留工作树，请人工处理后合并。`, 'system')
        return
      }
      this.git.mergeBranch(project.path, owner.gitBranch, target)
      if (owner.worktreePath !== null && this.git.worktreeExists(owner.worktreePath)) {
        this.git.removeWorktree(project.path, owner.worktreePath)
      }
      this.repository.clearCardGit(owner.id, this.now())
      this.comments.add(owner.id, `已按留存策略把 ${owner.gitBranch} 合并到 ${target} 并删除工作树。`, 'system')
    } catch (error) {
      this.comments.add(owner.id, `自动合并未执行：${error instanceof Error ? error.message : String(error)}。工作树与分支均已保留。`, 'system')
    }
  }

  /**
   * 执行目录解析：归属卡已有可用工作树 → 工作树；路径失效但分支还在 → 重建；
   * 路径失效且分支也没了 → 清除意图按非隔离执行；只有分支意图（首次执行）→
   * 直接创建（分支不存在时由 createWorktree 新建）；无意图 → 项目目录。
   */
  private resolveExecutionCwd(card: Card, project: Project, options: AgentRunOptions): string {
    const owner = this.gitOwnerOf(card)
    if (owner.gitBranch === null) return project.path
    if (!this.git.isRepo(project.path)) {
      throw new DomainError('validation', '项目目录不是 Git 仓库，无法创建工作树', { path: project.path })
    }
    if (owner.worktreePath !== null) {
      if (this.git.worktreeExists(owner.worktreePath)) return owner.worktreePath
      if (!this.git.branchExists(project.path, owner.gitBranch)) {
        this.repository.clearCardGit(owner.id, this.now())
        return project.path
      }
    }
    // 基线优先级：调用方显式 gitBase > 项目开发主分支 > 自动探测。
    const base = options.gitBase ?? project.devBranch ?? undefined
    const worktreePath = this.git.createWorktree(project.path, owner.gitBranch, base)
    this.repository.setCardWorktreePath(owner.id, worktreePath, this.now())
    return worktreePath
  }

  private async launch(
    card: Card,
    instruction: string,
    options: AgentRunOptions = {},
    triggerId: string | null = null,
    recoveryExecution?: Execution,
    review?: { batchId: string; role: 'audit' | 'arbiter'; concurrent: boolean },
  ): Promise<AgentResult> {
    const adapter = recoveryExecution === undefined
      ? (options.adapterType === undefined ? this.adapters.get(this.resolveDefaultAdapterType()) : this.adapters.get(options.adapterType))
        ?? this.adapters.values().next().value as AgentAdapter | undefined
      : this.adapters.get(recoveryExecution.adapterType)
    if (adapter === undefined) throw new DomainError('unavailable', 'No Agent adapter is configured')
    const project = this.repository.getProject(card.projectId)
    if (project === null) throw new DomainError('not_found', 'Project not found', { projectId: card.projectId })
    const cwd = this.resolveExecutionCwd(card, project, options)
    // 批次内的并行审计共用一张卡片，跳过"卡片已有活跃执行"的门禁。
    if (recoveryExecution === undefined && review?.concurrent !== true) {
      const active = this.repository.listExecutions(card.id)
        .find(item => item.status === 'pending' || item.status === 'running')
      if (active !== undefined) {
        throw new DomainError('conflict', 'Card already has an active Agent execution', { cardId: card.id, executionId: active.id })
      }
    }
    const contextPackage = recoveryExecution === undefined ? this.knowledge.context(card.id) : null
    const context: AgentContext = recoveryExecution === undefined
      ? {
          frozenContext: contextPackage!.prompt,
          prompt: `${contextPackage!.prompt}\n\n# Execution Instruction\n\n${instruction}`,
        }
      : {
          frozenContext: card.contextSnapshot ?? recoveryExecution.promptSnapshot,
          prompt: recoveryExecution.promptSnapshot,
        }
    const task: AgentTask = {
      cardId: card.id,
      type: card.type,
      title: card.title,
      instruction,
      acceptanceCriteria: card.acceptanceCriteria,
      ...((options.permissionMode ?? adapter.defaultPermissionMode) === undefined
        ? {}
        : { permissionMode: options.permissionMode ?? adapter.defaultPermissionMode }),
    }
    const canResumeCardSession = card.sessionId !== null && card.sessionAdapterType === adapter.type
    const execution = recoveryExecution ?? this.repository.insertExecution({
      id: this.id(),
      cardId: card.id,
      triggerId,
      sessionId: canResumeCardSession ? card.sessionId : null,
      adapterType: adapter.type,
      status: 'pending',
      promptSnapshot: context.prompt,
      resultSummary: null,
      exitCode: null,
      inputTokens: null,
      outputTokens: null,
      tokenEstimated: true,
      startedAt: this.now(),
      endedAt: null,
      ...(review === undefined ? {} : { reviewBatchId: review.batchId, reviewRole: review.role }),
    })
    // 批次审计共用卡片：只裁剪窗口，不把同一批次的其它执行记录挤掉。
    if (recoveryExecution === undefined && review === undefined) this.repository.trimExecutions(card.id, 20)
    const onEvent = (event: AgentEvent): void => {
      if (event.type === 'session') {
        this.repository.updateExecutionSession(execution.id, event.sessionId, 'running')
        this.repository.updateCardExecution(card.id, event.sessionId, context.frozenContext, this.now(), adapter.type)
      }
      // 输出同步落盘：执行结束后 WS 不再补发，回放只能靠这份文件。
      this.executionOutput?.append(execution.id, event)
      this.emit({ type: 'agent', projectId: card.projectId, cardId: card.id, payload: event })
    }
    let handle
    try {
      const resumeSessionId = recoveryExecution?.sessionId ?? (canResumeCardSession ? card.sessionId : null)
      handle = resumeSessionId === null
        ? await adapter.run(task, cwd, context, onEvent)
        : await this.resumeOrRun(adapter, resumeSessionId, task, cwd, context, onEvent)
      this.repository.updateExecutionSession(execution.id, handle.sessionId, 'running')
      this.repository.updateCardExecution(card.id, handle.sessionId, context.frozenContext, this.now(), adapter.type)
      this.emit({ type: 'execution', projectId: card.projectId, cardId: card.id, payload: this.repository.listExecutions(card.id)[0] })
      const result = await handle.completed
      const status = result.exitCode === 0 ? 'succeeded' : result.exitCode === null ? 'cancelled' : 'failed'
      const completed = this.repository.finishExecutionIfOpen(execution.id, {
        status,
        resultSummary: result.summary,
        exitCode: result.exitCode,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        tokenEstimated: result.tokenEstimated,
        endedAt: this.now(),
      })
      this.emit({ type: 'execution', projectId: card.projectId, cardId: card.id, payload: completed })
      return completed.status === 'cancelled' ? { ...result, exitCode: null } : result
    } catch (error) {
      const failed = this.repository.finishExecutionIfOpen(execution.id, {
        status: 'failed',
        resultSummary: error instanceof Error ? error.message : String(error),
        exitCode: 1,
        inputTokens: null,
        outputTokens: null,
        tokenEstimated: true,
        endedAt: this.now(),
      })
      this.emit({ type: 'execution', projectId: card.projectId, cardId: card.id, payload: failed })
      throw error
    }
  }

  private async resumeOrRun(
    adapter: AgentAdapter,
    sessionId: string,
    task: AgentTask,
    cwd: string,
    context: AgentContext,
    onEvent: (event: AgentEvent) => void,
  ) {
    try {
      const resumed = await adapter.resume(sessionId, task, cwd, context, onEvent)
      // Some adapters report an invalid/expired thread only when the returned
      // handle's promise settles (not from resume()). Fall back to a fresh run
      // in that case so a stale persisted Session never blocks chat forever.
      return {
        sessionId: resumed.sessionId,
        completed: resumed.completed.catch(async error => {
          const message = error instanceof Error ? error.message : String(error)
          if (!/no rollout found|thread\/resume failed|session.*not found/i.test(message)) throw error
          const fresh = await adapter.run(task, cwd, context, onEvent)
          return await fresh.completed
        }),
      }
    } catch {
      return await adapter.run(task, cwd, context, onEvent)
    }
  }

  private async resumeTriggerExecution(card: Card, execution: Execution, trigger: WorkflowTrigger): Promise<void> {
    const claimed = trigger.status === 'claimed'
      ? trigger
      : this.repository.claimTrigger(trigger.id, this.now(), this.now() + this.triggerLeaseMs)
    if (claimed === null) {
      this.interruptExecution(execution, `Trigger is already ${this.repository.getTrigger(trigger.id)?.status ?? 'missing'}`)
      return
    }
    try {
      await this.executeAction(claimed, execution)
      this.repository.settleClaimedTrigger(claimed.id, 'succeeded', this.now())
    } catch (error) {
      this.interruptExecution(execution, error instanceof Error ? error.message : String(error))
      this.repository.settleClaimedTrigger(
        claimed.id,
        'failed',
        this.now(),
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  private async resumeLegacyExecution(card: Card, execution: Execution): Promise<void> {
    try {
      const result = await this.launch(
        card,
        'Resume the interrupted execution and complete the card.',
        { adapterType: execution.adapterType },
        null,
        execution,
      )
      if (result.exitCode === 0) {
        this.applyMemoryWrites(card.projectId, result.summary)
        if (card.columnKey === 'dev') await this.completeDevelopment(card.id, execution.id)
      }
    } catch (error) {
      this.interruptExecution(execution, error instanceof Error ? error.message : String(error))
    }
  }

  private interruptExecution(execution: Execution, summary: string): void {
    this.repository.finishExecutionIfOpen(execution.id, {
      status: 'interrupted',
      resultSummary: summary,
      exitCode: null,
      inputTokens: execution.inputTokens,
      outputTokens: execution.outputTokens,
      tokenEstimated: execution.tokenEstimated,
      endedAt: this.now(),
    })
  }

  private applyMemoryWrites(projectId: string, output: string): void {
    for (const match of output.matchAll(MEMORY_PATTERN)) {
      try {
        const value = JSON.parse(match[1]!) as MemoryWriteRequest & { target_file?: MemoryWriteRequest['targetFile'] }
        this.knowledge.memoryWrite(projectId, {
          type: value.type,
          title: value.title,
          content: value.content,
          targetFile: value.target_file ?? value.targetFile,
        })
      } catch {
        continue
      }
    }
  }

  private triggerKey(cardId: string, action: WorkflowAction, transitionId: string | null): string {
    return transitionId === null ? `${cardId}:${action}` : `transition:${transitionId}:${action}`
  }

  private optionsForTrigger(trigger: WorkflowTrigger): AgentRunOptions {
    return {
      ...(trigger.adapterType === null ? {} : { adapterType: trigger.adapterType }),
      ...(trigger.permissionMode === null ? {} : { permissionMode: trigger.permissionMode }),
      ...(trigger.reviewScope.length === 0 ? {} : { reviewScope: trigger.reviewScope }),
      ...(trigger.gitBase === null ? {} : { gitBase: trigger.gitBase }),
      ...(trigger.reviewAdapters === null
        ? {}
        : {
            adapterTypes: trigger.reviewAdapters.adapterTypes,
            ...(trigger.reviewAdapters.arbiterAdapter === null ? {} : { arbiterAdapter: trigger.reviewAdapters.arbiterAdapter }),
          }),
    }
  }

  private normalizeReviewScope(scope: readonly ProjectReviewScope[] | undefined): readonly ProjectReviewScope[] {
    const selected = scope === undefined || scope.length === 0 ? PROJECT_REVIEW_SCOPES : scope
    invariant(selected.every(item => PROJECT_REVIEW_SCOPES.includes(item)), 'validation', 'Project review scope is invalid')
    return PROJECT_REVIEW_SCOPES.filter(item => selected.includes(item))
  }

  private async completeDevelopment(cardId: string, executionId: string): Promise<void> {
    const current = this.requireCard(cardId)
    if (current.columnKey !== 'dev') return
    // 子任务跟随父功能卡：单张子任务不独立流转。当前子任务成功后，若同功能下
    // 所有子任务的最近一次开发执行都已成功，把父功能卡整体移入待测试（子任务
    // 随父卡同步），验收卡挂在功能卡上批量验收。
    if (current.parentCardId !== null) {
      const parent = this.repository.getCard(current.parentCardId)
      if (parent === null || parent.columnKey !== 'dev') return
      const siblings = this.repository.listSubtasks(parent.id).filter(task => task.type === 'task')
      const allDone = siblings.every(task => {
        if (task.id === cardId) return true
        return this.repository.listExecutions(task.id)[0]?.status === 'succeeded'
      })
      if (!allDone) return
      await this.move(parent.id, {
        toColumnKey: 'test',
        requestId: `execution:${executionId}:complete`,
        triggeredBy: 'automatic',
      })
      const acceptance = this.repository.findCardsBySource(parent.id, 'acceptance')[0]
      if (acceptance?.columnKey === 'dev') {
        this.cards.move(acceptance.id, {
          toColumnKey: 'test',
          requestId: `execution:${executionId}:acceptance-retest`,
          triggeredBy: 'automatic',
        })
      }
      return
    }
    await this.move(cardId, {
      toColumnKey: 'test',
      requestId: `execution:${executionId}:complete`,
      triggeredBy: 'automatic',
    })
    const acceptance = this.repository.findCardsBySource(cardId, 'acceptance')[0]
    if (acceptance?.columnKey === 'dev') {
      this.cards.move(acceptance.id, {
        toColumnKey: 'test',
        requestId: `execution:${executionId}:acceptance-retest`,
        triggeredBy: 'automatic',
      })
    }
  }

  private assertProjectActive(projectId: string): void {
    const project = this.repository.getProject(projectId)
    if (project === null) throw new DomainError('not_found', 'Project not found', { projectId })
    invariant(project.status === 'active', 'conflict', 'Project is not active', { projectId, status: project.status })
  }

  private requireCard(cardId: string): Card {
    const card = this.repository.getCard(cardId)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId })
    return card
  }

  private emitForCard(cardId: string, type: WorkflowEvent['type'], payload: unknown): void {
    const card = this.repository.getCard(cardId)
    if (card !== null) this.emit({ type, projectId: card.projectId, cardId, payload })
  }

  private emit(event: WorkflowEvent): void {
    for (const listener of [...this.listeners]) listener(event)
  }
}

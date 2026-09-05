import { createHash, randomUUID } from 'node:crypto'
import type { AgentAdapter, AgentContext, AgentEvent, AgentResult, AgentTask } from '../domain/agent.js'
import type { Card } from '../domain/card.js'
import { DomainError, invariant } from '../domain/errors.js'
import type { Execution, WorkflowTrigger } from '../domain/execution.js'
import type { MemoryWriteRequest } from '../domain/knowledge.js'
import type { MoveCardRequest } from '../contracts/board.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { CardService, MoveCardResult } from './card-service.js'
import type { CommentService } from './comment-service.js'
import type { KnowledgeService } from './knowledge-service.js'
import type { ServiceDependencies } from './project-service.js'

export type WorkflowAction = 'run_development' | 'create_acceptance' | 'split_tasks' | 'conversation' | 'draft_requirement' | 'review_project'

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
}

interface ParsedTask {
  title: string
  body?: string
  acceptanceCriteria?: string
}

const MEMORY_PATTERN = /<<<MEMORY_WRITE>>>\s*([\s\S]*?)\s*<<<END_MEMORY_WRITE>>>/g
const TASKS_PATTERN = /<<<TASKS_JSON>>>\s*([\s\S]*?)\s*<<<END_TASKS_JSON>>>/
const PROJECT_REVIEW_PATTERN = /<<<PROJECT_REVIEW>>>\s*([\s\S]*?)\s*<<<END_PROJECT_REVIEW>>>/
const REQUIREMENT_PATTERN = /<<<REQUIREMENT_DOC>>>\s*([\s\S]*?)\s*<<<END_REQUIREMENT_DOC>>>/

export class WorkflowEngine {
  private readonly adapters = new Map<string, AgentAdapter>()
  private readonly active = new Set<Promise<void>>()
  private readonly listeners = new Set<(event: WorkflowEvent) => void>()
  private readonly id: () => string
  private readonly now: () => number
  private readonly defaultAdapter: string
  private readonly triggerLeaseMs: number

  constructor(
    private readonly repository: KanbanRepository,
    private readonly cards: CardService,
    private readonly comments: CommentService,
    private readonly knowledge: KnowledgeService,
    dependencies: WorkflowDependencies = {},
  ) {
    this.id = dependencies.id ?? randomUUID
    this.now = dependencies.now ?? Date.now
    this.defaultAdapter = dependencies.defaultAdapter ?? 'codex'
    this.triggerLeaseMs = dependencies.triggerLeaseMs ?? 30_000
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

  subscribe(listener: (event: WorkflowEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async move(cardId: string, request: MoveCardRequest): Promise<WorkflowMoveResult> {
    const result = this.cards.move(cardId, request)
    if (result.replayed) {
      return { ...result, trigger: this.triggerForTransition(result.card, result.transition.id, result.transition.fromColumnKey, result.transition.toColumnKey) }
    }
    const action = result.transition.fromColumnKey === 'ready' && result.transition.toColumnKey === 'dev'
      ? 'run_development'
      : result.transition.fromColumnKey === 'dev' && result.transition.toColumnKey === 'test'
        ? 'create_acceptance'
        : null
    const trigger = action === null ? null : this.ensureTrigger(result.card, result.transition.id, action)
    if (trigger !== null) this.dispatch(trigger)
    this.emit({ type: 'board', projectId: result.card.projectId, cardId, payload: result })
    return { ...result, trigger }
  }

  approve(cardId: string, requestId: string): WorkflowMoveResult {
    const card = this.requireCard(cardId)
    if (card.columnKey !== 'review' && card.type !== 'acceptance') {
      throw new DomainError('invalid_transition', 'Card is not awaiting approval', { cardId })
    }
    if (card.reviewKind === 'knowledge_change') {
      this.knowledge.applyProposal(cardId)
      const result = this.cards.move(cardId, { toColumnKey: 'done', requestId, triggeredBy: 'manual' })
      this.emit({ type: 'board', projectId: card.projectId, cardId, payload: result })
      return { ...result, trigger: null }
    }
    if (card.type === 'acceptance') {
      const result = this.cards.move(cardId, { toColumnKey: 'release', requestId, triggeredBy: 'manual' })
      if (card.sourceCardId !== null) {
        const source = this.repository.getCard(card.sourceCardId)
        if (source?.columnKey === 'test') {
          this.cards.move(source.id, {
            toColumnKey: 'release',
            requestId: `acceptance:${card.id}:source-release`,
            triggeredBy: 'automatic',
          })
        }
      }
      this.emit({ type: 'board', projectId: card.projectId, cardId, payload: result })
      return { ...result, trigger: null }
    }
    invariant(card.type === 'requirement', 'validation', 'Only requirement review cards can be approved')
    const result = this.cards.move(cardId, { toColumnKey: 'ready', requestId, triggeredBy: 'manual' })
    const trigger = this.ensureTrigger(result.card, result.transition.id, 'split_tasks')
    this.dispatch(trigger)
    this.emit({ type: 'board', projectId: card.projectId, cardId, payload: result })
    return { ...result, trigger }
  }

  reject(cardId: string, requestId: string, feedback: string): WorkflowMoveResult {
    const card = this.requireCard(cardId)
    invariant(card.columnKey === 'review' || card.type === 'acceptance', 'invalid_transition', 'Card is not awaiting review')
    invariant(feedback.trim().length > 0, 'validation', 'Rejection feedback is required')
    this.comments.add(cardId, feedback)
    const target = card.type === 'acceptance' ? 'dev' : 'backlog'
    const result = this.cards.move(cardId, { toColumnKey: target, requestId, triggeredBy: 'manual' })
    if (card.type === 'acceptance' && card.sourceCardId !== null) {
      const source = this.repository.getCard(card.sourceCardId)
      if (source?.columnKey === 'test') {
        this.comments.add(source.id, feedback)
        this.cards.move(source.id, {
          toColumnKey: 'dev',
          requestId: `acceptance:${card.id}:source-rework`,
          triggeredBy: 'automatic',
        })
        const trigger = this.ensureTrigger(source, null, 'run_development', `acceptance:${card.id}:resume`)
        this.dispatch(trigger)
      }
    }
    this.emit({ type: 'board', projectId: card.projectId, cardId, payload: result })
    return { ...result, trigger: null }
  }

  continue(cardId: string, requestId: string): WorkflowTrigger {
    const card = this.requireCard(cardId)
    const action = card.type === 'requirement' && card.columnKey === 'backlog' ? 'draft_requirement' : 'conversation'
    const trigger = this.ensureTrigger(card, null, action, requestId)
    this.dispatch(trigger)
    return trigger
  }

  reviewProject(projectId: string, requestId?: string): WorkflowTrigger {
    const board = this.repository.getBoard(projectId)
    if (board === null) throw new DomainError('not_found', 'Project not found', { projectId })
    const projectCard = board.cards.find(card => card.type === 'project')
    if (projectCard === undefined) throw new DomainError('not_found', 'Project card not found', { projectId })
    const trigger = this.ensureTrigger(projectCard, null, 'review_project', requestId)
    this.dispatch(trigger)
    return trigger
  }

  executions(cardId: string): readonly Execution[] {
    this.requireCard(cardId)
    return this.repository.listExecutions(cardId)
  }

  async stop(cardId: string): Promise<void> {
    const execution = this.repository.listExecutions(cardId).find(item => item.status === 'running' || item.status === 'pending')
    if (execution === undefined) throw new DomainError('not_found', 'Card has no active execution', { cardId })
    const adapter = this.adapters.get(execution.adapterType)
    if (adapter !== undefined) await adapter.stop(execution.sessionId ?? undefined)
    this.repository.finishExecution(execution.id, {
      status: 'cancelled',
      resultSummary: 'Stopped by user',
      exitCode: null,
      inputTokens: execution.inputTokens,
      outputTokens: execution.outputTokens,
      tokenEstimated: execution.tokenEstimated,
      endedAt: this.now(),
    })
  }

  recover(): void {
    for (const trigger of this.repository.listRecoverableTriggers(this.now())) this.dispatch(trigger)
    for (const execution of this.repository.listOpenExecutions()) {
      if (this.activeExecutionHasTrigger(execution)) continue
      const card = this.repository.getCard(execution.cardId)
      if (card === null) continue
      const pending = this.resumeExecution(card, execution)
      this.track(pending)
    }
  }

  async waitForIdle(): Promise<void> {
    while (this.active.size > 0) await Promise.all([...this.active])
  }

  private triggerForTransition(card: Card, transitionId: string, from: string, to: string): WorkflowTrigger | null {
    const action = from === 'ready' && to === 'dev'
      ? 'run_development'
      : from === 'dev' && to === 'test'
        ? 'create_acceptance'
        : null
    return action === null ? null : this.repository.getTriggerByIdempotencyKey(this.triggerKey(card.id, action))
  }

  private ensureTrigger(card: Card, transitionId: string | null, action: WorkflowAction, explicitKey?: string): WorkflowTrigger {
    const idempotencyKey = explicitKey ?? this.triggerKey(card.id, action)
    const fingerprint = createHash('sha256').update(JSON.stringify({ cardId: card.id, action })).digest('hex')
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
    const promise = this.executeTrigger(trigger)
    this.track(promise)
  }

  private track(promise: Promise<void>): void {
    this.active.add(promise)
    void promise.finally(() => { this.active.delete(promise) })
  }

  private async executeTrigger(trigger: WorkflowTrigger): Promise<void> {
    const now = this.now()
    const claimed = this.repository.updateTrigger(trigger.id, 'claimed', now, {
      leaseUntil: now + this.triggerLeaseMs,
      lastError: null,
      incrementAttempt: true,
    })
    this.emitForCard(claimed.cardId, 'trigger', claimed)
    try {
      if (claimed.action === 'create_acceptance') {
        this.createAcceptance(claimed.cardId)
      } else if (claimed.action === 'run_development' || claimed.action === 'conversation') {
        await this.runAgent(claimed.cardId, claimed.action)
      } else if (claimed.action === 'split_tasks') {
        await this.splitTasks(claimed.cardId)
      } else if (claimed.action === 'review_project') {
        await this.reviewProjectCard(claimed.cardId)
      } else if (claimed.action === 'draft_requirement') {
        await this.draftRequirement(claimed.cardId)
      } else {
        throw new Error(`Unsupported workflow action: ${claimed.action}`)
      }
      const completed = this.repository.updateTrigger(claimed.id, 'succeeded', this.now(), { leaseUntil: null, lastError: null })
      this.emitForCard(claimed.cardId, 'trigger', completed)
    } catch (error) {
      const failed = this.repository.updateTrigger(claimed.id, 'failed', this.now(), {
        leaseUntil: null,
        lastError: error instanceof Error ? error.message : String(error),
      })
      this.emitForCard(claimed.cardId, 'trigger', failed)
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
    const card = this.cards.create({
      projectId: source.projectId,
      type: 'acceptance',
      title: `验收：${source.title}`,
      body: `核对 ${source.title} 的执行结果并记录返工意见。`,
      acceptanceCriteria: source.acceptanceCriteria || '功能符合卡片描述，相关测试通过，未引入明显回归。',
      columnKey: 'test',
      sourceCardId: source.id,
    })
    this.emit({ type: 'board', projectId: source.projectId, cardId: card.id, payload: card })
    return card
  }

  private async runAgent(cardId: string, action: 'run_development' | 'conversation'): Promise<AgentResult> {
    const card = this.requireCard(cardId)
    const result = await this.launch(card, action === 'run_development'
      ? 'Implement the card completely. Run relevant verification before finishing.'
      : 'Continue the card using the latest human comments as additional instructions.')
    this.applyMemoryWrites(card.projectId, result.summary)
    if (action === 'run_development' && result.exitCode === 0) {
      const current = this.requireCard(cardId)
      if (current.columnKey === 'dev') {
        await this.move(cardId, {
          toColumnKey: 'test',
          requestId: `execution:${this.repository.listExecutions(cardId)[0]?.id ?? this.id()}:complete`,
          triggeredBy: 'automatic',
        })
        const acceptance = this.repository.findCardsBySource(cardId, 'acceptance')[0]
        if (acceptance?.columnKey === 'dev') {
          this.cards.move(acceptance.id, {
            toColumnKey: 'test',
            requestId: `execution:${acceptance.id}:retest:${this.id()}`,
            triggeredBy: 'automatic',
          })
        }
      }
    }
    return result
  }

  private async splitTasks(cardId: string): Promise<void> {
    const card = this.requireCard(cardId)
    if (this.repository.findCardsBySource(cardId, 'task').length > 0) return
    const instruction = [
      'Split this approved requirement into implementation task cards.',
      'Return only one JSON array wrapped exactly by the markers below.',
      '<<<TASKS_JSON>>>',
      '[{"title":"...","body":"...","acceptanceCriteria":"..."}]',
      '<<<END_TASKS_JSON>>>',
    ].join('\n')
    const result = await this.launch(card, instruction)
    const match = TASKS_PATTERN.exec(result.summary)
    if (match === null) throw new Error('Agent did not return a TASKS_JSON block')
    const parsed = JSON.parse(match[1]!) as unknown
    invariant(Array.isArray(parsed) && parsed.length > 0 && parsed.length <= 50, 'validation', 'Agent task split is invalid')
    for (const item of parsed) {
      invariant(typeof item === 'object' && item !== null, 'validation', 'Agent task row is invalid')
      const value = item as Partial<ParsedTask>
      invariant(typeof value.title === 'string' && value.title.trim().length > 0, 'validation', 'Agent task title is invalid')
      this.cards.create({
        projectId: card.projectId,
        type: 'task',
        title: value.title,
        body: typeof value.body === 'string' ? value.body : '',
        acceptanceCriteria: typeof value.acceptanceCriteria === 'string' ? value.acceptanceCriteria : '',
        columnKey: 'ready',
        sourceCardId: card.id,
      })
    }
    this.emit({ type: 'board', projectId: card.projectId, cardId, payload: { split: parsed.length } })
  }

  private async reviewProjectCard(cardId: string): Promise<void> {
    const card = this.requireCard(cardId)
    invariant(card.type === 'project', 'validation', 'Project review requires a project card')
    const instruction = [
      'Review this software project. Summarize its purpose, architecture and current risks.',
      'Return JSON wrapped exactly by these markers:',
      '<<<PROJECT_REVIEW>>>',
      '{"overview":"...","bugs":[{"title":"...","body":"...","acceptanceCriteria":"..."}]}',
      '<<<END_PROJECT_REVIEW>>>',
    ].join('\n')
    const result = await this.launch(card, instruction)
    const match = PROJECT_REVIEW_PATTERN.exec(result.summary)
    let overview = result.summary
    let bugs: ParsedTask[] = []
    if (match !== null) {
      const parsed = JSON.parse(match[1]!) as { overview?: unknown; bugs?: unknown }
      invariant(typeof parsed.overview === 'string' && parsed.overview.trim().length > 0, 'validation', 'Project overview is invalid')
      invariant(Array.isArray(parsed.bugs) && parsed.bugs.length <= 100, 'validation', 'Project bug list is invalid')
      overview = parsed.overview
      bugs = parsed.bugs.flatMap(item => {
        if (typeof item !== 'object' || item === null) return []
        const value = item as Partial<ParsedTask>
        return typeof value.title === 'string' && value.title.trim() !== '' ? [value as ParsedTask] : []
      })
    }
    this.repository.updateCardContent(card.id, overview, card.acceptanceCriteria, this.now())
    for (const bug of bugs) {
      this.cards.create({
        projectId: card.projectId,
        type: 'bug',
        title: bug.title,
        body: bug.body ?? '',
        acceptanceCriteria: bug.acceptanceCriteria ?? '',
        columnKey: 'ready',
        sourceCardId: card.id,
      })
    }
    this.knowledge.memoryWrite(card.projectId, {
      type: 'finding',
      title: 'Initial project review',
      content: Array.from(overview).slice(0, 500).join(''),
      targetFile: 'OVERVIEW.md',
    })
    this.emit({ type: 'board', projectId: card.projectId, cardId: card.id, payload: { reviewed: true, bugs: bugs.length } })
  }

  private async draftRequirement(cardId: string): Promise<void> {
    const card = this.requireCard(cardId)
    invariant(card.type === 'requirement' && card.columnKey === 'backlog', 'validation', 'Requirement drafting requires a backlog requirement card')
    const result = await this.launch(card, [
      'Turn the requirement discussion and comments into a reviewable requirement document.',
      'Return JSON wrapped exactly by these markers:',
      '<<<REQUIREMENT_DOC>>>',
      '{"body":"Markdown requirement document","acceptanceCriteria":"Testable acceptance criteria"}',
      '<<<END_REQUIREMENT_DOC>>>',
    ].join('\n'))
    const match = REQUIREMENT_PATTERN.exec(result.summary)
    if (match === null) throw new Error('Agent did not return a REQUIREMENT_DOC block')
    const parsed = JSON.parse(match[1]!) as { body?: unknown; acceptanceCriteria?: unknown }
    invariant(typeof parsed.body === 'string' && parsed.body.trim() !== '', 'validation', 'Requirement document body is invalid')
    invariant(typeof parsed.acceptanceCriteria === 'string', 'validation', 'Requirement acceptance criteria is invalid')
    this.repository.updateCardContent(card.id, parsed.body, parsed.acceptanceCriteria, this.now())
    await this.move(card.id, {
      toColumnKey: 'review',
      requestId: `draft:${card.id}:${this.id()}`,
      triggeredBy: 'automatic',
    })
  }

  private async launch(card: Card, instruction: string): Promise<AgentResult> {
    const adapter = this.adapters.get(this.defaultAdapter) ?? this.adapters.values().next().value as AgentAdapter | undefined
    if (adapter === undefined) throw new DomainError('unavailable', 'No Agent adapter is configured')
    const project = this.repository.getProject(card.projectId)
    if (project === null) throw new DomainError('not_found', 'Project not found', { projectId: card.projectId })
    const contextPackage = this.knowledge.context(card.id)
    const context: AgentContext = {
      frozenContext: contextPackage.prompt,
      prompt: `${contextPackage.prompt}\n\n# Execution Instruction\n\n${instruction}`,
    }
    const task: AgentTask = {
      cardId: card.id,
      type: card.type,
      title: card.title,
      instruction,
      acceptanceCriteria: card.acceptanceCriteria,
    }
    const startedAt = this.now()
    const execution = this.repository.insertExecution({
      id: this.id(),
      cardId: card.id,
      sessionId: card.sessionId,
      adapterType: adapter.type,
      status: 'pending',
      promptSnapshot: context.prompt,
      resultSummary: null,
      exitCode: null,
      inputTokens: null,
      outputTokens: null,
      tokenEstimated: true,
      startedAt,
      endedAt: null,
    })
    this.repository.trimExecutions(card.id, 20)
    const onEvent = (event: AgentEvent): void => {
      if (event.type === 'session') {
        this.repository.updateExecutionSession(execution.id, event.sessionId, 'running')
        this.repository.updateCardExecution(card.id, event.sessionId, context.frozenContext, this.now())
      }
      this.emit({ type: 'agent', projectId: card.projectId, cardId: card.id, payload: event })
    }
    let handle
    try {
      handle = card.sessionId === null
        ? await adapter.run(task, project.path, context, onEvent)
        : await this.resumeOrRun(adapter, card.sessionId, task, project.path, context, onEvent)
      this.repository.updateExecutionSession(execution.id, handle.sessionId, 'running')
      this.repository.updateCardExecution(card.id, handle.sessionId, context.frozenContext, this.now())
      this.emit({ type: 'execution', projectId: card.projectId, cardId: card.id, payload: this.repository.listExecutions(card.id)[0] })
      const result = await handle.completed
      const status = result.exitCode === 0 ? 'succeeded' : result.exitCode === null ? 'cancelled' : 'failed'
      const completed = this.repository.finishExecution(execution.id, {
        status,
        resultSummary: result.summary,
        exitCode: result.exitCode,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        tokenEstimated: result.tokenEstimated,
        endedAt: this.now(),
      })
      this.emit({ type: 'execution', projectId: card.projectId, cardId: card.id, payload: completed })
      return result
    } catch (error) {
      const failed = this.repository.finishExecution(execution.id, {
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
      return await adapter.resume(sessionId, task, cwd, context, onEvent)
    } catch {
      return await adapter.run(task, cwd, context, onEvent)
    }
  }

  private async resumeExecution(card: Card, execution: Execution): Promise<void> {
    const adapter = this.adapters.get(execution.adapterType)
    if (adapter === undefined) {
      this.repository.finishExecution(execution.id, {
        status: 'interrupted',
        resultSummary: 'Adapter unavailable after service restart',
        exitCode: null,
        inputTokens: execution.inputTokens,
        outputTokens: execution.outputTokens,
        tokenEstimated: execution.tokenEstimated,
        endedAt: this.now(),
      })
      return
    }
    const project = this.repository.getProject(card.projectId)
    if (project === null) return
    const context = { prompt: execution.promptSnapshot, frozenContext: card.contextSnapshot ?? execution.promptSnapshot }
    const task: AgentTask = {
      cardId: card.id,
      type: card.type,
      title: card.title,
      instruction: 'Resume the interrupted execution and complete the card.',
      acceptanceCriteria: card.acceptanceCriteria,
    }
    try {
      const handle = execution.sessionId === null
        ? await adapter.run(task, project.path, context, event => this.emitForCard(card.id, 'agent', event))
        : await this.resumeOrRun(adapter, execution.sessionId, task, project.path, context, event => this.emitForCard(card.id, 'agent', event))
      this.repository.updateExecutionSession(execution.id, handle.sessionId, 'running')
      const result = await handle.completed
      this.repository.finishExecution(execution.id, {
        status: result.exitCode === 0 ? 'succeeded' : 'failed',
        resultSummary: result.summary,
        exitCode: result.exitCode,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        tokenEstimated: result.tokenEstimated,
        endedAt: this.now(),
      })
    } catch (error) {
      this.repository.finishExecution(execution.id, {
        status: 'interrupted',
        resultSummary: error instanceof Error ? error.message : String(error),
        exitCode: null,
        inputTokens: execution.inputTokens,
        outputTokens: execution.outputTokens,
        tokenEstimated: execution.tokenEstimated,
        endedAt: this.now(),
      })
    }
  }

  private applyMemoryWrites(projectId: string, output: string): void {
    for (const match of output.matchAll(MEMORY_PATTERN)) {
      try {
        const value = JSON.parse(match[1]!) as MemoryWriteRequest
        this.knowledge.memoryWrite(projectId, value)
      } catch {
        continue
      }
    }
  }

  private activeExecutionHasTrigger(execution: Execution): boolean {
    return this.repository.listRecoverableTriggers(this.now()).some(trigger => trigger.cardId === execution.cardId)
  }

  private triggerKey(cardId: string, action: WorkflowAction): string {
    return `${cardId}:${action}`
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

import type {
  BoardSnapshot,
  Transition,
  TransitionActor,
} from '../contracts/board.js'
import type { Card, ReviewFixBatch, CardChange, CardChangeActor, CardPriority, CardType, ChecklistItem, ReviewKind } from '../domain/card.js'
import type { DocumentAnnotation, DocumentAnnotationStatus, DocumentReview, DocumentReviewStatus, DocumentRoot } from '../domain/document.js'
import type { Column, ColumnKey, DefaultColumn } from '../domain/column.js'
import type { AccessTokenRecord, AuthCredential, TokenScope } from '../domain/auth.js'
import type { Comment, Execution, ExecutionStatus, TriggerStatus, WorkflowTrigger } from '../domain/execution.js'
import type { KnowledgeEntry } from '../domain/knowledge.js'
import type { ProjectReviewScope } from '../domain/agent.js'
import type { Project, ProjectModuleOption, ProjectStatus } from '../domain/project.js'
import type { RequirementSession, RequirementSessionMessage, RequirementSessionStatus, RequirementMessageRole, SessionFeatureLink } from '../domain/requirement-session.js'
import type { RoutingDecision } from '../domain/routing.js'
import { transitionMatrix } from '../domain/state-machine.js'
import { invariant } from '../domain/errors.js'
import { join } from 'node:path'
import type { KanbanDatabase } from './database.js'
import {
  toCard,
  toCardChange,
  toChecklistItem,
  toColumn,
  toComment,
  toExecution,
  toAccessToken,
  toAuthCredential,
  toKnowledgeEntry,
  toProject,
  toTrigger,
  toTransition,
  toDocumentAnnotation,
  toDocumentReview,
  toDocumentRoot,
  toRoutingDecision,
  type AuthCredentialRow,
  type CardRow,
  type CardChangeRow,
  type ChecklistItemRow,
  type ColumnRow,
  type CommentRow,
  type ExecutionRow,
  type KnowledgeEntryRow,
  type ProjectRow,
  type TokenRow,
  type TriggerRow,
  type TransitionRow,
  type RoutingDecisionRow,
  type DocumentAnnotationRow,
  type DocumentReviewRow,
  type DocumentRootRow,
} from './schema.js'

export interface NewProjectRecord {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly knowledgeDirectory: string
  readonly status: ProjectStatus
  readonly createdAt: number
  readonly updatedAt: number
}

export interface NewCardRecord {
  readonly mode?: Card['mode']
  readonly repoScope?:readonly string[]
  readonly reviewBatchId?: string | null
  readonly versionCardId?: string | null
  readonly id: string
  readonly projectId: string | null
  readonly type: CardType
  readonly title: string
  readonly body: string
  readonly acceptanceCriteria: string
  readonly columnKey: ColumnKey
  readonly position: number
  readonly sessionId: string | null
  readonly sessionAdapterType: string | null
  readonly contextSnapshot: string | null
  readonly reviewKind: ReviewKind | null
  readonly sourceCardId: string | null
  readonly parentCardId: string | null
  readonly priority: CardPriority
  readonly tags: readonly string[]
  readonly dueAt: number | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface NewChecklistItemRecord {
  readonly id: string
  readonly cardId: string
  readonly title: string
  readonly completed: boolean
  readonly position: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface NewCardChangeRecord {
  readonly id: string
  readonly projectId: string | null
  readonly cardId: string
  readonly actor: CardChangeActor
  readonly action: string
  readonly before: Readonly<Record<string, unknown>> | null
  readonly after: Readonly<Record<string, unknown>> | null
  readonly createdAt: number
}

export interface NewDocumentRootRecord {
  readonly id: string
  readonly projectId: string
  readonly label: string
  readonly path: string
  readonly createdAt: number
}

export interface NewDocumentReviewRecord {
  readonly sourceUrl?: string | null
  readonly id: string
  readonly projectId: string
  readonly cardId: string
  readonly filePath: string
  readonly contentHash: string
  readonly status: DocumentReviewStatus
  readonly createdAt: number
  readonly updatedAt: number
}

export interface NewDocumentAnnotationRecord {
  readonly contextBefore?: string | null
  readonly contextAfter?: string | null
  readonly id: string
  readonly reviewId: string
  readonly startOffset: number
  readonly endOffset: number
  readonly quote: string
  readonly comment: string
  readonly status: DocumentAnnotationStatus
  readonly createdAt: number
  readonly updatedAt: number
}

export interface NewTransitionRecord {
  readonly id: string
  readonly cardId: string
  readonly fromColumnKey: ColumnKey
  readonly toColumnKey: ColumnKey
  readonly triggeredBy: TransitionActor
  readonly requestId: string
  readonly createdAt: number
}

export interface NewExecutionRecord {
  readonly reviewBatchId?: string | null
  readonly reviewRole?: 'audit' | 'arbiter' | null
  readonly runGroupId?: string | null
  readonly runRole?: 'master' | 'worker' | 'synth' | 'audit' | 'arbiter' | null
  readonly model?: string | null
  readonly id: string
  readonly cardId: string
  readonly triggerId?: string | null
  readonly sessionId: string | null
  readonly adapterType: string
  readonly status: ExecutionStatus
  readonly promptSnapshot: string
  readonly resultSummary: string | null
  readonly exitCode: number | null
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly cacheReadTokens?: number | null
  readonly cacheWriteTokens?: number | null
  readonly firstTokenAt?: number | null
  readonly durationApiMs?: number | null
  readonly changedFiles?: readonly string[]
  readonly tokenEstimated: boolean
  readonly startedAt: number
  readonly endedAt: number | null
}

export interface NewCommentRecord {
  readonly id: string
  readonly cardId: string
  readonly body: string
  readonly author: string
  readonly createdAt: number
}

export interface NewTriggerRecord {
  readonly reviewAdapters?: { readonly adapterTypes: readonly string[]; readonly arbiterAdapter: string | null } | null
  readonly id: string
  readonly cardId: string
  readonly transitionId: string | null
  readonly action: string
  readonly idempotencyKey: string
  readonly actionFingerprint: string
  readonly adapterType: string | null
  readonly permissionMode: string | null
  readonly reviewScope: readonly ProjectReviewScope[]
  readonly gitBase?: string | null
  readonly gitIsolation?: 'none' | 'worktree' | null
  readonly resolvedAdapter?: string | null
  readonly resolvedModel?: string | null
  readonly routingState?: 'pending_route' | 'done' | 'failed'
  readonly decisionId?: string | null
  readonly runPlan?: string | null
  readonly writeClass?: 'read-only' | 'doc-write' | 'code-write' | null
  readonly status: TriggerStatus
  readonly attemptCount: number
  readonly leaseUntil: number | null
  readonly lastError: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface NewTokenRecord {
  readonly id: string
  readonly tokenHash: string
  readonly scopes: readonly TokenScope[]
  readonly label: string
  readonly createdAt: number
  readonly lastUsedAt: number | null
  readonly revokedAt: number | null
}

export interface NewKnowledgeEntryRecord {
  readonly id: string
  readonly projectId: string
  readonly filePath: string
  readonly type: string
  readonly summary: string
  readonly wordCount: number
  readonly injected: boolean
  readonly updatedAt: number
}

export interface NewRoutingDecisionRecord {
  readonly id: string
  readonly projectId: string
  readonly cardId: string | null
  readonly triggerId: string | null
  readonly purpose: string
  readonly difficulty: string | null
  readonly mode: 'rule' | 'agent' | 'manual'
  readonly adapter: string
  readonly model: string | null
  readonly permissionMode: string | null
  readonly candidatesJson: string | null
  readonly reason: string | null
  readonly confidence: number | null
  readonly latencyMs: number | null
  readonly overriddenBy: string | null
  readonly createdAt: number
}

export interface RoutingDecisionFilters {
  readonly projectId?: string
  readonly purpose?: string
  readonly mode?: string
  readonly adapter?: string
  readonly limit?: number
  readonly offset?: number
}

export interface KanbanRepository {
  createRequirementSession(session: RequirementSession): RequirementSession
  getRequirementSession(id: string): RequirementSession | null
  listRequirementSessions(projectId?: string): readonly RequirementSession[]
  updateRequirementSession(id: string, status: RequirementSessionStatus, draftContent: string, updatedAt: number): RequirementSession
  updateRequirementSessionMeta(
    id: string,
    patch: {
      readonly title?: string
      readonly projectId?: string | null
      readonly adapterType?: string | null
      readonly cliSessionId?: string | null
    },
    updatedAt: number,
  ): RequirementSession
  deleteRequirementSession(id: string): void
  addRequirementSessionMessage(message: RequirementSessionMessage): RequirementSessionMessage
  updateRequirementSessionMessage(sessionId: string, messageId: string, content: string, updatedAt: number): RequirementSessionMessage | null
  getRequirementSessionMessage(sessionId: string, messageId: string): RequirementSessionMessage | null
  listRequirementSessionMessages(sessionId: string): readonly RequirementSessionMessage[]
  sessionFeatures(sessionId: string, messageId: string): readonly SessionFeatureLink[]
  lastRequirementSessionMessageId(sessionId: string): string | null
  transaction<T>(operation: () => T): T
  insertProject(project: NewProjectRecord): Project
  insertColumn(projectId: string, id: string, column: DefaultColumn): Column
  insertCard(card: NewCardRecord): Card
  hasCardBindings(cardId: string): boolean
  reviewFixCheck(card: Card): NonNullable<Card['reviewFixCheck']>
  assignCard(cardId: string, projectId: string | null, now: number): Card
  listProjects(): readonly Project[]
  getProject(projectId: string | null): Project | null
  spansRepositories(card: Card): boolean
  projectForCard(card: Card): Project
  updateProjectStatus(projectId: string, status: ProjectStatus, updatedAt: number): Project
  updateProjectDevBranch(projectId: string, devBranch: string | null, updatedAt: number): Project
  updateProjectKnowledgeDirectory(projectId: string, knowledgeDirectory: string, updatedAt: number): Project
  getCard(cardId: string): Card | null
  listGlobalCards(): readonly Card[]
  listPendingAnswers(): readonly Card[]
  listPendingPlans(): readonly Card[]
  listArchivedCards(projectId?: string): readonly Card[]
  listSubtasks(parentCardId: string): readonly Card[]
  developmentChildren(parentId: string): readonly Card[]
  reviewFix(parentId: string): ReviewFixBatch | null
  reviewFixRequest(requestId: string): { featureId: string; fingerprint: string } | null
  bindReviewFix(parentId: string, batch: ReviewFixBatch, requestId: string, fingerprint: string, now: number): void
  detachReviewFinding(cardId: string, now: number): void
  listProjectGitCards(projectId: string): readonly Card[]
  getColumn(projectId: string, key: ColumnKey): Column | null
  getBoard(projectId: string): BoardSnapshot | null
  nextCardPosition(columnKey: ColumnKey): number
  updateCardColumn(cardId: string, columnKey: ColumnKey, position: number, updatedAt: number): Card
  updateCardPosition(cardId: string, position: number, updatedAt: number): Card
  updateCardArchived(cardId: string, archivedAt: number | null, updatedAt: number): Card
  updateCardExecution(cardId: string, sessionId: string | null, contextSnapshot: string | null, updatedAt: number, sessionAdapterType?: string | null): Card
  updateCardContent(cardId: string, body: string, acceptanceCriteria: string, updatedAt: number): Card
  setCardGitBranch(cardId: string, gitBranch: string, updatedAt: number): Card
  setCardWorktreePath(cardId: string, worktreePath: string, updatedAt: number): Card
  clearCardGit(cardId: string, updatedAt: number): Card
  clearCardGitByBranch(projectId: string, gitBranch: string, updatedAt: number, repoId?: string): number
  updateCardGit(cardId: string, gitBranch: string, worktreePath: string, updatedAt: number): Card
  updateCardDetails(cardId: string, patch: { title: string; body: string; acceptanceCriteria: string; priority: CardPriority; tags: readonly string[]; dueAt: number | null; versionCardId?: string | null; repoScope?:readonly string[] }, updatedAt: number): Card
  updateMemoDigest(cardId: string, analysis: string, format: 'text' | 'checklist', updatedAt: number): Card
  insertTransition(transition: NewTransitionRecord): Transition
  getTransitionByRequestId(requestId: string): Transition | null
  listTransitions(cardId: string): readonly Transition[]
  insertExecution(execution: NewExecutionRecord): Execution
  listExecutionsByReviewBatch(batchId: string): readonly Execution[]
  updateExecutionSession(executionId: string, sessionId: string, status: ExecutionStatus): Execution
  finishExecution(executionId: string, patch: Pick<NewExecutionRecord, 'status' | 'resultSummary' | 'exitCode' | 'inputTokens' | 'outputTokens' | 'tokenEstimated' | 'endedAt'> & Partial<Pick<NewExecutionRecord, 'cacheReadTokens' | 'cacheWriteTokens' | 'firstTokenAt' | 'durationApiMs' | 'changedFiles'>>): Execution
  finishExecutionIfOpen(executionId: string, patch: Pick<NewExecutionRecord, 'status' | 'resultSummary' | 'exitCode' | 'inputTokens' | 'outputTokens' | 'tokenEstimated' | 'endedAt'> & Partial<Pick<NewExecutionRecord, 'cacheReadTokens' | 'cacheWriteTokens' | 'firstTokenAt' | 'durationApiMs' | 'changedFiles'>>): Execution
  hasActiveExecution(cardId: string): boolean
  listExecutions(cardId: string): readonly Execution[]
  listProjectExecutions(projectId: string): readonly Execution[]
  listActiveProjectExecutions(projectId: string): readonly Execution[]
  listOpenExecutions(): readonly Execution[]
  latestExecutionForTrigger(triggerId: string): Execution | null
  trimExecutions(cardId: string, retain: number): void
  insertComment(comment: NewCommentRecord): Comment
  listComments(cardId: string): readonly Comment[]
  insertChecklistItem(item: NewChecklistItemRecord): ChecklistItem
  listChecklistItems(cardId: string): readonly ChecklistItem[]
  updateChecklistItem(itemId: string, title: string, completed: boolean, updatedAt: number, status?: 'pending'|'passed'|'failed'|'na'): ChecklistItem
  deleteChecklistItem(itemId: string): void
  nextChecklistPosition(cardId: string): number
  insertCardChange(change: NewCardChangeRecord): CardChange
  listCardChanges(cardId: string, action?: string): readonly CardChange[]
  insertDocumentRoot(root: NewDocumentRootRecord): DocumentRoot
  listDocumentRoots(projectId: string): readonly DocumentRoot[]
  updateDocumentRootPath(rootId: string, path: string, updatedAt: number): void
  deleteDocumentRoot(rootId: string): void
  insertDocumentReview(review: NewDocumentReviewRecord): DocumentReview
  getDocumentReview(reviewId: string): DocumentReview | null
  getDocumentReviewByCard(cardId: string): DocumentReview | null
  latestDocumentReview(projectId: string, filePath: string): DocumentReview | null
  updateDocumentReview(reviewId: string, status: DocumentReviewStatus, contentHash: string, updatedAt: number): DocumentReview
  insertDocumentAnnotation(annotation: NewDocumentAnnotationRecord): DocumentAnnotation
  listDocumentAnnotations(reviewId: string): readonly DocumentAnnotation[]
  updateDocumentAnnotation(annotationId: string, status: DocumentAnnotationStatus, updatedAt: number): DocumentAnnotation
  updateDocumentAnnotationOffsets(annotationId: string, startOffset: number, endOffset: number, updatedAt: number): DocumentAnnotation
  insertTrigger(trigger: NewTriggerRecord): WorkflowTrigger
  getTrigger(triggerId: string): WorkflowTrigger | null
  getTriggerByIdempotencyKey(key: string): WorkflowTrigger | null
  updateTrigger(triggerId: string, status: TriggerStatus, updatedAt: number, options?: { leaseUntil?: number | null; lastError?: string | null; incrementAttempt?: boolean }): WorkflowTrigger
  /** 路由解析完成后写回决策结果（adapter/model/decisionId/runPlan/writeClass），不改 status。 */
  updateTriggerRouting(triggerId: string, routing: {
    readonly resolvedAdapter: string | null
    readonly resolvedModel: string | null
    readonly routingState: 'pending_route' | 'done' | 'failed'
    readonly decisionId: string | null
    readonly runPlan?: string | null
    readonly writeClass?: 'read-only' | 'doc-write' | 'code-write' | null
    readonly updatedAt: number
  }): WorkflowTrigger
  claimTrigger(triggerId: string, now: number, leaseUntil: number): WorkflowTrigger | null
  renewTriggerLease(triggerId: string, now: number, leaseUntil: number): void
  settleClaimedTrigger(triggerId: string, status: Extract<TriggerStatus, 'succeeded' | 'failed' | 'cancelled'>, updatedAt: number, lastError?: string | null): WorkflowTrigger
  listRecoverableTriggers(now: number): readonly WorkflowTrigger[]
  listUnsettledTriggers(): readonly WorkflowTrigger[]
  listPendingTriggersForProject(projectId: string): readonly WorkflowTrigger[]
  listRecoverableDevelopmentTriggersForProject(projectId: string): readonly WorkflowTrigger[]
  listOpenTriggersForCard(cardId: string): readonly WorkflowTrigger[]
  /** 指定卡片某动作的最近一次触发器（不论状态），用于重试时沿用上次的 CLI/权限档。 */
  latestTriggerForCard(cardId: string, action: string): WorkflowTrigger | null
  listPendingTriggers(): readonly WorkflowTrigger[]
  listLatestExecutions(): readonly Execution[]
  findCardsBySource(sourceCardId: string, type?: CardType): readonly Card[]
  listCardsBySourceIncludingArchived(sourceCardId: string, type: CardType): readonly Card[]
  insertToken(token: NewTokenRecord): AccessTokenRecord
  getTokenByHash(tokenHash: string): AccessTokenRecord | null
  listTokens(): readonly AccessTokenRecord[]
  touchToken(tokenId: string, now: number): void
  revokeToken(tokenId: string, now: number): void
  getCredential(): AuthCredential | null
  setCredential(passwordHash: string, hashVersion: number, now: number): AuthCredential
  upsertKnowledgeEntry(entry: NewKnowledgeEntryRecord): KnowledgeEntry
  setKnowledgeEntryInjected(projectId: string, filePath: string, injected: boolean): KnowledgeEntry | null
  listKnowledgeEntries(projectId: string): readonly KnowledgeEntry[]
  touchProject(projectId: string | null, updatedAt: number): void
  getSetting(key: string): string | null
  setSetting(key: string, value: string): void
  insertRoutingDecision(decision: NewRoutingDecisionRecord): void
  listRoutingDecisions(filters: RoutingDecisionFilters): readonly RoutingDecision[]
  listExecutionsByRunGroup(groupId: string): readonly Execution[]
  /** 指定时间点之后所有执行的 token 总和（日预算检查用）。 */
  sumTokensSince(since: number): number
}

export class SqliteKanbanRepository implements KanbanRepository {
  constructor(private readonly database: KanbanDatabase) {}

  transaction<T>(operation: () => T): T {
    return this.database.transaction(operation)()
  }

  createRequirementSession(session: RequirementSession): RequirementSession {
    this.database.prepare('INSERT INTO requirement_sessions (id,project_id,title,status,draft_content,adapter_type,cli_session_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(session.id, session.projectId, session.title, session.status, session.draftContent, session.adapterType ?? null, session.cliSessionId ?? null, session.createdAt, session.updatedAt)
    return this.getRequirementSession(session.id)!
  }
  getRequirementSession(id: string): RequirementSession | null {
    const row = this.database.prepare('SELECT * FROM requirement_sessions WHERE id=?').get(id) as any
    return row
      ? {
          id: row.id,
          projectId: row.project_id,
          title: row.title,
          status: row.status,
          draftContent: row.draft_content,
          adapterType: row.adapter_type ?? null,
          cliSessionId: row.cli_session_id ?? null,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
      : null
  }
  listRequirementSessions(projectId?: string): readonly RequirementSession[] {
    const rows = (projectId ? this.database.prepare('SELECT * FROM requirement_sessions WHERE project_id=? ORDER BY updated_at DESC').all(projectId) : this.database.prepare('SELECT * FROM requirement_sessions ORDER BY updated_at DESC').all()) as any[]
    return rows.map(row => ({
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      status: row.status,
      draftContent: row.draft_content,
      adapterType: row.adapter_type ?? null,
      cliSessionId: row.cli_session_id ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }
  updateRequirementSession(id: string, status: RequirementSessionStatus, draftContent: string, updatedAt: number): RequirementSession {
    this.database.prepare('UPDATE requirement_sessions SET status=?, draft_content=?, updated_at=? WHERE id=?').run(status, draftContent, updatedAt, id)
    return this.getRequirementSession(id)!
  }
  updateRequirementSessionMeta(
    id: string,
    patch: {
      readonly title?: string
      readonly projectId?: string | null
      readonly adapterType?: string | null
      readonly cliSessionId?: string | null
    },
    updatedAt: number,
  ): RequirementSession {
    const sets: string[] = ['updated_at = ?']
    const values: unknown[] = [updatedAt]
    if (patch.title !== undefined) {
      sets.push('title = ?')
      values.push(patch.title)
    }
    if (patch.projectId !== undefined) {
      sets.push('project_id = ?')
      values.push(patch.projectId)
    }
    if (patch.adapterType !== undefined) {
      sets.push('adapter_type = ?')
      values.push(patch.adapterType)
    }
    if (patch.cliSessionId !== undefined) {
      sets.push('cli_session_id = ?')
      values.push(patch.cliSessionId)
    }
    values.push(id)
    this.database.prepare(`UPDATE requirement_sessions SET ${sets.join(', ')} WHERE id = ?`).run(...values)
    return this.getRequirementSession(id)!
  }
  deleteRequirementSession(id: string): void {
    this.transaction(() => {
      this.database.prepare('DELETE FROM requirement_session_messages WHERE session_id = ?').run(id)
      this.database.prepare('DELETE FROM requirement_sessions WHERE id = ?').run(id)
    })
  }
  addRequirementSessionMessage(message: RequirementSessionMessage): RequirementSessionMessage {
    this.database.prepare('INSERT INTO requirement_session_messages (id,session_id,role,content,channel,created_at,images_json) VALUES (?,?,?,?,?,?,?)').run(
      message.id, message.sessionId, message.role, message.content, message.channel, message.createdAt,
      message.images?.length ? JSON.stringify(message.images) : null,
    )
    this.database.prepare('UPDATE requirement_sessions SET updated_at=? WHERE id=?').run(message.createdAt, message.sessionId)
    return message
  }

  updateRequirementSessionMessage(sessionId: string, messageId: string, content: string, updatedAt: number): RequirementSessionMessage | null {
    const result = this.database.prepare('UPDATE requirement_session_messages SET content=? WHERE id=? AND session_id=?').run(content, messageId, sessionId)
    if (result.changes === 0) return null
    this.database.prepare('UPDATE requirement_sessions SET updated_at=? WHERE id=?').run(updatedAt, sessionId)
    return this.getRequirementSessionMessage(sessionId, messageId)
  }

  getRequirementSessionMessage(sessionId: string, messageId: string): RequirementSessionMessage | null {
    const row = this.database.prepare('SELECT * FROM requirement_session_messages WHERE session_id=? AND id=?').get(sessionId, messageId)
    return row ? this.sessionMessage(row) : null
  }

  sessionFeatures(sessionId: string, messageId: string): readonly SessionFeatureLink[] {
    return this.database.prepare(`
      SELECT c.id, c.title, c.card_number AS cardNumber, c.project_id AS projectId, c.archived_at AS archivedAt,
             change.project_id AS originalProjectId, json_extract(change.after_json,'$.key') AS key
      FROM card_changes AS change JOIN cards AS c ON c.id=change.card_id
      WHERE change.action='session.feature' AND json_extract(change.after_json,'$.sessionId')=?
        AND json_extract(change.after_json,'$.messageId')=? ORDER BY change.rowid
    `).all(sessionId, messageId) as SessionFeatureLink[]
  }

  listRequirementSessionMessages(sessionId: string): readonly RequirementSessionMessage[] {
    // 本地回执可以与用户指令在同一毫秒入库。相同时间按插入顺序显示，与重连时的最后消息保持一致。
    const rows = this.database.prepare('SELECT * FROM requirement_session_messages WHERE session_id=? ORDER BY created_at,rowid').all(sessionId) as any[]
    return rows.map(row => this.sessionMessage(row))
  }

  lastRequirementSessionMessageId(sessionId: string): string | null {
    const row = this.database.prepare(
      'SELECT id FROM requirement_session_messages WHERE session_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    ).get(sessionId) as { id: string } | undefined
    return row?.id ?? null
  }

  private sessionMessage(row: any): RequirementSessionMessage {
    return {
      id: row.id, sessionId: row.session_id, role: row.role, content: row.content,
      channel: row.channel ?? null, createdAt: row.created_at,
      ...(row.images_json ? { images: JSON.parse(row.images_json) } : {}),
    }
  }

  insertProject(project: NewProjectRecord): Project {
    this.database.prepare(`
      INSERT INTO projects (id, name, path, knowledge_directory, status, created_at, updated_at)
      VALUES (@id, @name, @path, @knowledgeDirectory, @status, @createdAt, @updatedAt)
    `).run(project)
    return this.requireProject(project.id)
  }

  insertColumn(projectId: string, id: string, column: DefaultColumn): Column {
    this.database.prepare(`
      INSERT INTO columns (id, project_id, key, name, position, has_trigger, trigger_action_json)
      VALUES (@id, @projectId, @key, @name, @position, @hasTrigger, @triggerActionJson)
    `).run({
      id,
      projectId,
      key: column.key,
      name: column.name,
      position: column.position,
      hasTrigger: column.triggerAction === null ? 0 : 1,
      triggerActionJson: column.triggerAction === null ? null : JSON.stringify(column.triggerAction),
    })
    const created = this.getColumn(projectId, column.key)
    if (created === null) throw new Error('Inserted column could not be read')
    return created
  }

  hasCardBindings(cardId: string): boolean {
    return !!this.database.prepare(`
      SELECT 1 WHERE EXISTS (SELECT 1 FROM cards WHERE source_card_id=@id OR parent_card_id=@id)
        OR EXISTS (SELECT 1 FROM executions WHERE card_id=@id
          AND (id NOT GLOB 'board-*' OR status IN ('pending','running')))
        OR EXISTS (SELECT 1 FROM triggers WHERE card_id=@id)
        OR EXISTS (SELECT 1 FROM card_dependencies WHERE card_id=@id OR dependency_id=@id)
        OR EXISTS (SELECT 1 FROM collaboration_cards WHERE card_id=@id)
        OR EXISTS (SELECT 1 FROM document_reviews WHERE card_id=@id)
    `).get({ id: cardId })
  }

  reviewFixCheck(card: Card): NonNullable<Card['reviewFixCheck']> {
    const children = this.listSubtasks(card.id)
    const subtaskCount = children.length
    const blocked = (reason: string) => ({ subtaskCount, reason })
    if (card.gitBranch || card.worktreePath) return blocked(card.gitBranch ? '已绑定分支 ' + card.gitBranch : '已绑定工作树 ' + card.worktreePath)
    if (card.phase || this.database.prepare('SELECT 1 FROM collaboration_cards WHERE card_id=?').get(card.id)) {
      return blocked('已有协同任务，请单独处理')
    }
    if (this.hasActiveExecution(card.id) || this.database.prepare(`
      SELECT 1 FROM triggers WHERE card_id=? AND
        (status IN ('pending','claimed') OR (status='failed' AND attempt_count < 3))`).get(card.id)) {
      return blocked('有待执行或执行中的任务，请稍后重试')
    }
    // 批次 → 缺陷 → 普通子任务正好三层。保留子任务归属，不为其再派发一次开发。
    for (const child of children) {
      const label = '子卡 #' + child.cardNumber + ' '
      if (child.type !== 'task' || child.columnKey !== 'ready' || child.projectId !== card.projectId ||
          child.mode !== card.mode || child.sourceCardId || child.versionCardId && child.versionCardId !== card.versionCardId ||
          child.repoScope?.length && JSON.stringify(child.repoScope) !== JSON.stringify(card.repoScope)) {
        return blocked(label + '有独立状态或范围，请单独处理')
      }
      if (child.gitBranch || child.worktreePath) return blocked(label + '已绑定分支或工作树')
      if (this.listSubtasks(child.id).length) return blocked(label + '还有下级任务，加入批次将超过三层')
      if (child.sessionId || this.hasCardBindings(child.id)) return blocked(label + '已有执行、会话或关联任务，请单独处理')
    }
    const revision = this.database.prepare("SELECT payload FROM collaboration_artifacts WHERE card_id=? AND kind='review_revision' ORDER BY id DESC LIMIT 1")
      .pluck().get(card.id)
    return { subtaskCount, ...(typeof revision === 'string' && { review: JSON.parse(revision) }) }
  }

  assignCard(cardId: string, projectId: string | null, now: number): Card {
    const card = this.requireCard(cardId)
    const conflict = this.database.prepare('SELECT 1 FROM cards WHERE project_id IS ? AND card_number=?').get(projectId, card.cardNumber)
    const number = conflict
      ? this.database.prepare('SELECT COALESCE(MAX(card_number),0)+1 FROM cards WHERE project_id IS ?').pluck().get(projectId)
      : card.cardNumber
    this.database.prepare('UPDATE cards SET project_id=?, card_number=?, updated_at=? WHERE id=?').run(projectId, number, now, cardId)
    return this.requireCard(cardId)
  }

  insertCard(card: NewCardRecord): Card {
    const cardNumber = (this.database.prepare('SELECT COALESCE(MAX(card_number), 0) + 1 AS next FROM cards WHERE project_id IS ?').get(card.projectId) as { next: number }).next
    this.database.prepare(`
      INSERT INTO cards (
        id, project_id, type, title, body, acceptance_criteria, column_key, position,
        session_id, session_adapter_type, context_snapshot, review_kind, review_type, source_card_id, parent_card_id,
        priority, tags_json, card_number, due_at, created_at, updated_at, review_batch_id, version_card_id, repo_scope, board_mode
      ) VALUES (
        @id, @projectId, @type, @title, @body, @acceptanceCriteria, @columnKey, @position,
        @sessionId, @sessionAdapterType, @contextSnapshot, @reviewKindLegacy, @reviewKind, @sourceCardId, @parentCardId,
        @priority, @tagsJson, @cardNumber, @dueAt, @createdAt, @updatedAt, @reviewBatchId, @versionCardId, @repoScopeJson, @mode
      )
    `).run({
      ...card,
      mode: card.mode ?? 'development',
      cardNumber,
      reviewKindLegacy: card.reviewKind === 'knowledge_change' ? card.reviewKind : null,
      reviewBatchId: card.reviewBatchId ?? null,
      versionCardId: card.versionCardId ?? null,
      tagsJson: JSON.stringify(card.tags),
      repoScopeJson: this.checkedScope(card.projectId,card.type,card.repoScope ?? []),
    })
    return this.requireCard(card.id)
  }

  listProjects(): readonly Project[] {
    const projects = this.database.prepare(
      'SELECT * FROM projects ORDER BY updated_at DESC, name COLLATE NOCASE ASC',
    ).all() as ProjectRow[]
    const reviews = this.database.prepare(`
      SELECT c.project_id, MAX(t.updated_at) AS reviewed_at
      FROM triggers t JOIN cards c ON c.id = t.card_id
      WHERE t.action = 'review_project' AND t.status = 'succeeded' AND c.type = 'project'
      GROUP BY c.project_id
    `).all() as { project_id: string; reviewed_at: number }[]
    const reviewed = new Map(reviews.map(row => [row.project_id, row.reviewed_at]))
    // Supply only the public selection labels. Loading system configuration
    // (including commands and credentials) is an independent admin operation.
    const modules = this.database.prepare(`
      SELECT r.project_id AS projectId, r.id AS repoId, r.name AS repo, r.path, r.dev_branch AS devBranch,
             m.id, m.name, m.role, m.sub_path AS subPath
      FROM system_repos r JOIN system_modules m ON m.repo_id=r.id
      ORDER BY r.is_primary DESC, r.rowid, m.rowid
    `).all() as (ProjectModuleOption & { projectId: string })[]
    const byProject = new Map<string, ProjectModuleOption[]>()
    for (const { projectId, ...module } of modules) {
      const options = byProject.get(projectId) ?? []
      options.push(module)
      byProject.set(projectId, options)
    }
    return projects.map(row => {
      const moduleOptions = byProject.get(row.id) ?? []
      const repoCount = new Set(moduleOptions.map(m => m.repoId)).size
      const lastReviewedAt = reviewed.get(row.id)
      return { ...toProject(row), repoCount, moduleCount: moduleOptions.length, moduleOptions,
        ...(lastReviewedAt === undefined ? {} : { lastReviewedAt }) }
    })
  }

  spansRepositories(card: Card): boolean {
    if (!card.repoScope || card.repoScope.length < 2) return false
    const result = this.database.prepare(`
      SELECT count(*) AS modules, count(DISTINCT m.repo_id) AS repos
      FROM system_modules m JOIN system_repos r ON m.repo_id=r.id
      WHERE r.project_id=? AND m.id IN (SELECT value FROM json_each(?))
    `).get(card.projectId, JSON.stringify(card.repoScope)) as { modules: number; repos: number }
    invariant(result.modules === card.repoScope.length, 'validation', '模块与项目不匹配')
    return result.repos > 1
  }

  projectForCard(card: Card): Project {
    invariant(card.projectId && card.mode !== 'work', 'validation', '请先为开发卡片指定项目')
    const project = this.getProject(card.projectId)
    invariant(project, 'not_found','项目不存在')
    const moduleId = card.repoScope?.[0]
    if (!moduleId) return project
    const row = this.database.prepare('SELECT r.* FROM system_repos r JOIN system_modules m ON m.repo_id=r.id WHERE m.id=? AND r.project_id=?').get(moduleId,card.projectId) as {path:string;dev_branch:string|null;id:string}|undefined
    invariant(row,'not_found','模块所属仓库不可用')
    return {...project,repoId:row.id, path:row.path, devBranch:row.dev_branch, knowledgeDirectory:row.id===project.id ? project.knowledgeDirectory : join(row.path,'.zephyr','knowledge')}
  }

  private checkedScope(projectId:string | null,type:CardType,ids:readonly string[]) {
    invariant(projectId || !ids.length,'validation','未分配的卡片不能指定模块')
    invariant(Array.isArray(ids) && ids.length<=100 && ids.every(id=>typeof id==='string' && id.length>0) && new Set(ids).size===ids.length,'validation','模块列表无效')
    const repos = new Set(ids.map(id=>{
      const repo = this.database.prepare('SELECT m.repo_id FROM system_modules m JOIN system_repos r ON m.repo_id=r.id WHERE m.id=? AND r.project_id=?').pluck().get(id,projectId)
      invariant(repo,'validation','模块不属于当前项目')
      return repo
    }))
    invariant(repos.size<=1 || ['feature','requirement','refactor','integration','acceptance','decision'].includes(type),'validation','跨仓库写入必须拆分成单仓库任务')
    return JSON.stringify(ids)
  }

  getProject(projectId: string | null): Project | null {
    if (projectId === null) return null
    const row = this.database.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as ProjectRow | undefined
    return row === undefined ? null : toProject(row)
  }

  updateProjectDevBranch(projectId: string, devBranch: string | null, updatedAt: number): Project {
    this.database.prepare('UPDATE projects SET dev_branch = ?, updated_at = ? WHERE id = ?')
      .run(devBranch, updatedAt, projectId)
    const project = this.getProject(projectId)
    if (project === null) throw new Error('Updated project could not be read')
    return project
  }

  updateProjectKnowledgeDirectory(projectId: string, knowledgeDirectory: string, updatedAt: number): Project {
    this.database.prepare('UPDATE projects SET knowledge_directory = ?, updated_at = ? WHERE id = ?')
      .run(knowledgeDirectory, updatedAt, projectId)
    const project = this.getProject(projectId)
    if (project === null) throw new Error('Updated project could not be read')
    return project
  }

  updateProjectStatus(projectId: string, status: ProjectStatus, updatedAt: number): Project {
    const result = this.database.prepare(`
      UPDATE projects SET status = ?, updated_at = ?, revision = revision + 1 WHERE id = ?
    `).run(status, updatedAt, projectId)
    if (result.changes === 0) throw new Error(`Project not found: ${projectId}`)
    return this.requireProject(projectId)
  }

  getCard(cardId: string): Card | null {
    const row = this.database.prepare('SELECT * FROM cards WHERE id = ?').get(cardId) as CardRow | undefined
    return row === undefined ? null : this.withAcceptanceStatus(toCard(row))
  }

  private withAcceptanceStatus(card: Card): Card {
    if (card.type !== 'acceptance' || !card.sourceCardId || card.archivedAt || card.columnKey !== 'test') return card
    // 手动移列或归档来源时保留验收历史。来源重新送测后，复用的验收卡自动恢复可用。
    const active = this.database.prepare("SELECT 1 FROM cards WHERE id=? AND project_id IS ? AND column_key='test' AND archived_at IS NULL")
      .get(card.sourceCardId, card.projectId)
    return active ? card : { ...card, inactiveAcceptance: true }
  }

  listPendingAnswers() { return this.pendingByPhase('awaiting_answer') }
  listPendingPlans() { return this.pendingByPhase('awaiting_approval') }

  private pendingByPhase(phase: 'awaiting_answer' | 'awaiting_approval'): readonly Card[] {
    const rows = this.database.prepare(`
      SELECT cards.*, json_extract(flow.data,'$.note') AS phase_note FROM collaboration_cards AS flow
      JOIN cards ON cards.id = flow.card_id
      JOIN projects ON projects.id = cards.project_id
      WHERE flow.state = ? AND cards.archived_at IS NULL
        AND cards.board_mode = 'development' AND projects.status = 'active'
        AND cards.type != 'integration'
      ORDER BY flow.updated_at, cards.id
    `).all(phase) as (CardRow & { phase_note: string | null })[]
    return rows.map(row => ({ ...toCard(row), phase,
      ...(phase === 'awaiting_approval' && row.phase_note ? { phaseNote: row.phase_note } : {}) }))
  }

  listGlobalCards(): readonly Card[] {
    const rows = this.database.prepare(`
      SELECT cards.* FROM cards
      LEFT JOIN projects ON projects.id = cards.project_id
      WHERE cards.parent_card_id IS NULL
        AND cards.archived_at IS NULL
        AND (cards.type != 'memo' OR NOT EXISTS (SELECT 1 FROM memos WHERE legacy_card_id = cards.id))
        AND (cards.project_id IS NULL OR cards.type = 'project' OR projects.status = 'active')
      ORDER BY cards.column_key ASC,
        CASE WHEN cards.type = 'project' AND projects.status != 'active' THEN 1 ELSE 0 END ASC,
        cards.position ASC, cards.created_at ASC
    `).all() as CardRow[]
    // 暂停/归档项目的项目卡留在“项目”列（排最后），由前端按项目状态着色标记。
    return rows.map(toCard).map(card => this.withTaskProgress(card))
  }

  /**
   * 进度统一按 checklist 口径计算（「项」而非「任务」）：
   * - task 卡：自身 checklist 的勾选数 / 总条数；无 checklist 则不挂进度。
   * - feature 卡：所有 task 型子任务的 checklist 汇总；无 checklist 的子任务按列位置
   *   折算成一项（test 之前的列算未完成，release/done 算完成），保证存量旧卡不归零。
   * `testing` 保留列口径：尚在待测试列的子任务张数。
   */
  private withTaskProgress(card: Card): Card {
    if (card.type === 'acceptance') card = this.withAcceptanceStatus(card)
    if (card.repoScope?.length) {
      const modules=this.database.prepare(`SELECT m.id,m.name,m.role,m.owners,r.id AS repoId,r.name AS repo FROM system_modules m
        JOIN system_repos r ON m.repo_id=r.id WHERE m.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(card.repoScope)) as {id:string;name:string;role:string;repoId:string;repo:string;owners:string}[]
      card={...card,modules:modules.map(m=>({...m,owners:JSON.parse(m.owners) as string[]}))}
    }
    if (card.mode === 'work' && card.type === 'requirement' && card.columnKey === 'dev') {
      const tasks = this.findCardsBySource(card.id, 'task')
      const total = tasks.length
      const completed = tasks.filter(item => item.columnKey === 'done').length
      const testing = tasks.filter(item => item.columnKey === 'test').length
      if (total) return { ...card, taskProgress: { total, completed, testing, percent: Math.round(completed / total * 100) } }
    }
    if (card.projectId && card.mode !== 'work' && ['feature','task','bug','contract','integration'].includes(card.type)) {
      const flow = this.database.prepare(`SELECT state AS phase, json_extract(data,'$.directBranch') AS directBranch,
        CASE WHEN state IN ('verified','in_acceptance') AND json_extract(data,'$.manualChecks')=1 THEN 1 ELSE 0 END AS manual,
        CASE WHEN state IN ('waiting','awaiting_approval','reworking','awaiting_merge','merging') THEN substr(json_extract(data,'$.note'),1,160)
          WHEN state IN ('verified','in_acceptance') AND json_extract(data,'$.manualChecks')=1 THEN '暂无自动验收命令，请人工补验'
          WHEN state='blocked' AND json_extract(data,'$.reason')='rework_exhausted'
            AND instr(json_extract(data,'$.note'),'越界写入 ') > 0
          THEN '超出计划范围 · ' || substr(json_extract(data,'$.note'),instr(json_extract(data,'$.note'),'越界写入 ')+5,150)
          WHEN state='blocked' THEN substr(json_extract(data,'$.note'),1,130)
        END AS note
        FROM collaboration_cards WHERE card_id=?`).get(card.id) as { phase: NonNullable<Card['phase']>; directBranch: string | null; manual: number; note: string | null } | undefined
      const deps=this.database.prepare('SELECT card_number FROM card_dependencies JOIN cards ON cards.id=dependency_id WHERE card_id=?').pluck().all(card.id) as number[]
      if (flow || deps.length) card = { ...card, ...(flow ? { phase: flow.phase } : {}),
        ...(flow?.manual ? { manualChecks: true } : {}),
        ...(flow?.directBranch ? { directBranch: flow.directBranch } : {}),
        ...(flow?.note ? { phaseNote: flow.note } : {}), dependencyNumbers: deps }
    }
    if (card.type === 'bug' && card.columnKey === 'ready' && !card.parentCardId && card.sourceCardId) {
      card = { ...card, reviewFixCheck: this.reviewFixCheck(card) }
    }
    if (card.type === 'task') {
      const items = this.listChecklistItems(card.id)
      if (items.length === 0) return card
      const completed = items.filter(item => item.completed).length
      return { ...card, taskProgress: { total: items.length, completed, testing: 0, percent: Math.round(completed / items.length * 100) } }
    }
    if (card.type !== 'feature') return card
    const batch = this.reviewFix(card.id)
    if (batch) {
      const members = this.developmentChildren(card.id).map(child => {
        const member = this.withTaskProgress(child)
        // Approval is shared by the batch. A child has no separate acceptance action.
        return member.phase === 'in_acceptance' && (card.phase === 'awaiting_merge' || card.phase === 'merging')
          ? { ...member, phase: card.phase, manualChecks: false } : member
      })
      const completed = members.filter(c => ['verified','in_acceptance','awaiting_merge','merging','merged'].includes(c.phase ?? '')).length
      const total = members.length
      return { ...card, reviewFix: { mode: batch.mode, members },
        taskProgress: { total, completed, testing: members.filter(c => c.columnKey === 'test').length,
          percent: total ? Math.round(completed / total * 100) : 0 } }
    }
    const tasks = this.developmentChildren(card.id)
    let total = 0
    let completed = 0
    for (const task of tasks) {
      const items = this.listChecklistItems(task.id)
      if (items.length > 0) {
        total += items.length
        completed += items.filter(item => item.completed).length
      } else {
        total += 1
        if (task.columnKey === 'release' || task.columnKey === 'done') completed += 1
      }
    }
    const testing = tasks.filter(task => task.columnKey === 'test').length
    return { ...card, taskProgress: { total, completed, testing, percent: total === 0 ? 0 : Math.round(completed / total * 100) } }
  }

  listArchivedCards(projectId?: string): readonly Card[] {
    const rows = (projectId === undefined
      ? this.database.prepare(`
          SELECT * FROM cards WHERE archived_at IS NOT NULL
            AND (type != 'memo' OR NOT EXISTS (SELECT 1 FROM memos WHERE legacy_card_id = cards.id))
          ORDER BY archived_at DESC, updated_at DESC
        `).all()
      : this.database.prepare(`
          SELECT * FROM cards WHERE archived_at IS NOT NULL AND project_id = ?
            AND (type != 'memo' OR NOT EXISTS (SELECT 1 FROM memos WHERE legacy_card_id = cards.id))
          ORDER BY archived_at DESC, updated_at DESC
        `).all(projectId)) as CardRow[]
    return rows.map(toCard)
  }

  reviewFix(parentId: string): ReviewFixBatch | null {
    const row = this.database.prepare('SELECT mode, member_ids FROM review_fixes WHERE feature_id=?')
      .get(parentId) as { mode: ReviewFixBatch['mode']; member_ids: string } | undefined
    return row ? { mode: row.mode, memberIds: JSON.parse(row.member_ids) as string[] } : null
  }

  reviewFixRequest(requestId: string) {
    return this.database.prepare('SELECT feature_id AS featureId, fingerprint FROM review_fixes WHERE request_id=?')
      .get(requestId) as { featureId: string; fingerprint: string } | undefined ?? null
  }

  bindReviewFix(parentId: string, batch: ReviewFixBatch, requestId: string, fingerprint: string, now: number) {
    this.database.prepare('INSERT INTO review_fixes(feature_id,request_id,fingerprint,mode,member_ids) VALUES(?,?,?,?,?)')
      .run(parentId, requestId, fingerprint, batch.mode, JSON.stringify(batch.memberIds))
    const bind = this.database.prepare('UPDATE cards SET parent_card_id=?, updated_at=? WHERE id=? AND parent_card_id IS NULL')
    for (const id of batch.memberIds) invariant(bind.run(parentId, now, id).changes, 'conflict', '缺陷已加入其他批次')
  }

  detachReviewFinding(cardId: string, now: number) {
    this.database.prepare("DELETE FROM collaboration_cards WHERE card_id=? AND state='merged'").run(cardId)
    this.database.prepare(`UPDATE cards SET parent_card_id=NULL, git_branch=NULL, worktree_path=NULL, updated_at=?
      WHERE id=? AND column_key='done' AND parent_card_id IN (SELECT feature_id FROM review_fixes)`).run(now, cardId)
  }

  developmentChildren(parentId: string): readonly Card[] {
    const children = this.listSubtasks(parentId)
    if (!children.some(child => child.type === 'bug')) return children.filter(child => child.type === 'task')
    const batch = this.reviewFix(parentId)
    const order = new Map(batch?.memberIds.map((id, index) => [id, index]))
    return children.filter(child => child.type === 'task' || order.has(child.id))
      .sort((a,b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size))
  }

  listSubtasks(parentCardId: string): readonly Card[] {
    return (this.database.prepare(`
      SELECT * FROM cards WHERE parent_card_id = ? AND archived_at IS NULL ORDER BY position ASC, created_at ASC
    `).all(parentCardId) as CardRow[]).map(toCard)
  }

  /** 项目内所有已关联 Git 分支的卡片（工作树复用入口的数据源）。 */
  listProjectGitCards(projectId: string): readonly Card[] {
    return (this.database.prepare(`
      SELECT * FROM cards WHERE project_id = ? AND git_branch IS NOT NULL AND archived_at IS NULL
      ORDER BY created_at ASC
    `).all(projectId) as CardRow[]).map(toCard)
  }

  /** 总览只读取卡片标识和分支关联，避免加载执行日志、计划、正文及凭据。 */
  overviewCards(projectId: string) {
    return this.database.prepare(`
      SELECT c.id, c.card_number AS cardNumber, c.title, c.type, c.column_key AS columnKey, c.parent_card_id AS parentId,
        CASE WHEN json_array_length(c.repo_scope)>0 THEN
          (SELECT repo_id FROM system_modules WHERE id=json_extract(c.repo_scope,'$[0]'))
          ELSE c.project_id END AS repoId,
        COALESCE(json_extract(f.data,'$.branch'),json_extract(f.data,'$.directBranch'),c.git_branch) AS branch,
        (SELECT a.id FROM cards a WHERE c.column_key='test' AND a.source_card_id=c.id AND a.type='acceptance'
          AND a.project_id=c.project_id AND a.column_key='test' AND a.archived_at IS NULL
          ORDER BY a.created_at DESC LIMIT 1) AS acceptanceId,
        json_extract(f.data,'$.directBranch') AS directBranch,
        CASE WHEN json_extract(f.data,'$.inPlace') THEN 1 ELSE 0 END AS inPlace,
        CASE WHEN f.state IN ('in_acceptance','awaiting_merge') THEN json_extract(f.data,'$.head') END AS verifiedHead,
        json_extract(f.data,'$.target') AS target, f.state AS phase,
        CASE WHEN f.state IN ('verified','in_acceptance') AND json_extract(f.data,'$.manualChecks')=1 THEN 1 ELSE 0 END AS manual,
        EXISTS (SELECT 1 FROM executions e WHERE e.card_id=c.id AND e.status IN ('pending','running')) AS running
      FROM cards c LEFT JOIN collaboration_cards f ON f.card_id=c.id
      WHERE c.project_id=? AND c.archived_at IS NULL AND c.board_mode='development' AND c.type<>'project'
        AND (c.column_key IN ('dev','test','release') OR (c.column_key='ready' AND c.git_branch IS NOT NULL))
        AND (c.type IN ('bug','task','feature','integration','contract') OR c.git_branch IS NOT NULL)
      ORDER BY c.parent_card_id IS NOT NULL, c.card_number
    `).all(projectId) as {
      id: string; cardNumber: number; title: string; type: CardType; columnKey: ColumnKey; parentId: string | null
      repoId: string; branch: string | null; target: string | null; phase: Card['phase'] | null; running: number; manual: number
      acceptanceId: string | null; directBranch: string | null; inPlace: number; verifiedHead: string | null
    }[]
  }

  getColumn(projectId: string, key: ColumnKey): Column | null {
    const row = this.database.prepare('SELECT * FROM columns WHERE project_id = ? AND key = ?')
      .get(projectId, key) as ColumnRow | undefined
    return row === undefined ? null : toColumn(row)
  }

  getBoard(projectId: string): BoardSnapshot | null {
    const project = this.getProject(projectId)
    if (project === null) return null
    const columns = (this.database.prepare(`
      SELECT * FROM columns WHERE project_id = ? ORDER BY position ASC
    `).all(projectId) as ColumnRow[]).map(toColumn)
    const cards = (this.database.prepare(`
      SELECT * FROM cards WHERE project_id = ? AND parent_card_id IS NULL AND archived_at IS NULL
        AND (type != 'memo' OR NOT EXISTS (SELECT 1 FROM memos WHERE legacy_card_id = cards.id))
      ORDER BY column_key ASC, position ASC, created_at ASC
    `).all(projectId) as CardRow[]).map(toCard).map(card => this.withTaskProgress(card))
    const revisionRow = this.database.prepare('SELECT revision FROM projects WHERE id = ?')
      .get(projectId) as { revision: number }
    return {
      project,
      columns,
      cards,
      allowedTransitions: transitionMatrix(),
      revision: revisionRow.revision,
    }
  }

  /** 列内全局坐标：全局看板的同一列可跨项目排序，与 placeCard 共用坐标空间。 */
  nextCardPosition(columnKey: ColumnKey): number {
    const row = this.database.prepare(`
      SELECT COALESCE(MAX(position), 0) + 1024 AS position
      FROM cards WHERE column_key = ? AND archived_at IS NULL
    `).get(columnKey) as { position: number }
    return row.position
  }

  updateCardColumn(cardId: string, columnKey: ColumnKey, position: number, updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET column_key = ?, position = ?, updated_at = ? WHERE id = ?
    `).run(columnKey, position, updatedAt, cardId)
    return this.requireCard(cardId)
  }

  updateCardPosition(cardId: string, position: number, updatedAt: number): Card {
    this.database.prepare('UPDATE cards SET position = ?, updated_at = ? WHERE id = ?')
      .run(position, updatedAt, cardId)
    return this.requireCard(cardId)
  }

  updateCardArchived(cardId: string, archivedAt: number | null, updatedAt: number): Card {
    const result = this.database.prepare('UPDATE cards SET archived_at = ?, updated_at = ? WHERE id = ?')
      .run(archivedAt, updatedAt, cardId)
    if (result.changes === 0) throw new Error(`Card not found: ${cardId}`)
    return this.requireCard(cardId)
  }

  updateCardExecution(
    cardId: string,
    sessionId: string | null,
    contextSnapshot: string | null,
    updatedAt: number,
    sessionAdapterType?: string | null,
  ): Card {
    this.database.prepare(`
      UPDATE cards SET session_id = ?, context_snapshot = ?,
        session_adapter_type = CASE WHEN ? = 1 THEN ? ELSE session_adapter_type END,
        updated_at = ? WHERE id = ?
    `).run(sessionId, contextSnapshot, sessionAdapterType === undefined ? 0 : 1, sessionAdapterType ?? null, updatedAt, cardId)
    return this.requireCard(cardId)
  }

  updateCardContent(cardId: string, body: string, acceptanceCriteria: string, updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET body = ?, acceptance_criteria = ?, updated_at = ? WHERE id = ?
    `).run(body, acceptanceCriteria, updatedAt, cardId)
    return this.requireCard(cardId)
  }

  /** 仅在卡片尚未关联分支时写入分支名（启动开发时的隔离意图，排队期间也要保留）。 */
  setCardGitBranch(cardId: string, gitBranch: string, updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET git_branch = ?, updated_at = ? WHERE id = ? AND git_branch IS NULL
    `).run(gitBranch, updatedAt, cardId)
    return this.requireCard(cardId)
  }

  /** 工作树创建/重建后回填路径（覆盖失效路径）。 */
  setCardWorktreePath(cardId: string, worktreePath: string, updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET worktree_path = ?, updated_at = ? WHERE id = ?
    `).run(worktreePath, updatedAt, cardId)
    return this.requireCard(cardId)
  }

  /** 仅清除同一仓库的共享分支。无模块的历史卡绑定接入时的仓库。 */
  clearCardGitByBranch(projectId: string, gitBranch: string, updatedAt: number, repoId = projectId): number {
    const result = this.database.prepare(`
      UPDATE cards SET git_branch = NULL, worktree_path = NULL, updated_at = ?
      WHERE project_id = ? AND git_branch = ? AND CASE
        WHEN json_array_length(repo_scope) > 0 THEN
          (SELECT repo_id FROM system_modules WHERE id = json_extract(cards.repo_scope, '$[0]'))
        ELSE project_id END = ?
    `).run(updatedAt, projectId, gitBranch, repoId)
    return result.changes
  }

  /** 清除卡片的 Git 意图与路径（分支已被外部删除时，让卡片回到非隔离流程）。 */
  clearCardGit(cardId: string, updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET git_branch = NULL, worktree_path = NULL, updated_at = ? WHERE id = ?
    `).run(updatedAt, cardId)
    return this.requireCard(cardId)
  }

  /** @deprecated 用 setCardWorktreePath；保留兼容：仅在无路径时回填。 */
  updateCardGit(cardId: string, gitBranch: string, worktreePath: string, updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET worktree_path = ?, updated_at = ? WHERE id = ?
        AND git_branch = ? AND worktree_path IS NULL
    `).run(worktreePath, updatedAt, cardId, gitBranch)
    return this.requireCard(cardId)
  }

  updateCardDetails(
    cardId: string,
    patch: { title: string; body: string; acceptanceCriteria: string; priority: CardPriority; tags: readonly string[]; dueAt: number | null; versionCardId?: string | null; repoScope?:readonly string[] },
    updatedAt: number,
  ): Card {
    // versionCardId 缺省表示本次更新不触碰归属列，避免无关的 PATCH 把它清空。
    const assignments = [
      'title = @title',
      'body = @body',
      'acceptance_criteria = @acceptanceCriteria',
      'priority = @priority',
      'tags_json = @tagsJson',
      'due_at = @dueAt',
      ...(patch.repoScope === undefined ? [] : ['repo_scope = @repoScopeJson']),
      ...(patch.versionCardId === undefined ? [] : ['version_card_id = @versionCardId']),
      'updated_at = @updatedAt',
    ].join(', ')
    const params: Record<string, unknown> = {
      cardId,
      title: patch.title,
      body: patch.body,
      acceptanceCriteria: patch.acceptanceCriteria,
      priority: patch.priority,
      tagsJson: JSON.stringify(patch.tags),
      dueAt: patch.dueAt,
      updatedAt,
    }
    if (patch.repoScope !== undefined) {
      const current = this.requireCard(cardId)
      params.repoScopeJson = this.checkedScope(current.projectId,current.type,patch.repoScope)
    }
    if (patch.versionCardId !== undefined) params.versionCardId = patch.versionCardId
    this.database.prepare(`
      UPDATE cards SET ${assignments}
      WHERE id = @cardId
    `).run(params)
    return this.requireCard(cardId)
  }

  updateMemoDigest(cardId: string, analysis: string, format: 'text' | 'checklist', updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET memo_analysis = @analysis, memo_format = @format, updated_at = @updatedAt
      WHERE id = @cardId
    `).run({ cardId, analysis, format, updatedAt })
    return this.requireCard(cardId)
  }

  insertTransition(transition: NewTransitionRecord): Transition {
    this.database.prepare(`
      INSERT INTO transitions (
        id, card_id, from_column_key, to_column_key, triggered_by, request_id, created_at
      ) VALUES (
        @id, @cardId, @fromColumnKey, @toColumnKey, @triggeredBy, @requestId, @createdAt
      )
    `).run(transition)
    const created = this.getTransitionByRequestId(transition.requestId)
    if (created === null) throw new Error('Inserted transition could not be read')
    return created
  }

  getTransitionByRequestId(requestId: string): Transition | null {
    const row = this.database.prepare('SELECT * FROM transitions WHERE request_id = ?').get(requestId) as
      | TransitionRow
      | undefined
    return row === undefined ? null : toTransition(row)
  }

  listTransitions(cardId: string): readonly Transition[] {
    return (this.database.prepare(`
      SELECT * FROM transitions WHERE card_id = ? ORDER BY created_at DESC, id DESC LIMIT 100
    `).all(cardId) as TransitionRow[]).map(toTransition)
  }

  insertExecution(execution: NewExecutionRecord): Execution {
    const card = this.requireCard(execution.cardId)
    const moduleId = card.mode === 'work' ? null : card.repoScope?.[0] ?? card.projectId
    const repoId = this.database.prepare('SELECT repo_id FROM system_modules WHERE id=?').pluck().get(moduleId) ?? null
    this.database.prepare(`
      INSERT INTO executions (
        id, card_id, trigger_id, session_id, adapter_type, status, prompt_snapshot, result_summary,
        exit_code, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, first_token_at, duration_api_ms,
        token_estimated, started_at, ended_at,
        review_batch_id, review_role, run_group_id, run_role, model, module_id, repo_id
      ) VALUES (
        @id, @cardId, @triggerId, @sessionId, @adapterType, @status, @promptSnapshot, @resultSummary,
        @exitCode, @inputTokens, @outputTokens, @cacheReadTokens, @cacheWriteTokens, @firstTokenAt, @durationApiMs,
        @tokenEstimated, @startedAt, @endedAt,
        @reviewBatchId, @reviewRole, @runGroupId, @runRole, @model, @moduleId, @repoId
      )
    `).run({
      ...execution, moduleId, repoId,
      triggerId: execution.triggerId ?? null,
      cacheReadTokens: execution.cacheReadTokens ?? null,
      cacheWriteTokens: execution.cacheWriteTokens ?? null,
      firstTokenAt: execution.firstTokenAt ?? null,
      durationApiMs: execution.durationApiMs ?? null,
      tokenEstimated: execution.tokenEstimated ? 1 : 0,
      reviewBatchId: execution.reviewBatchId ?? null,
      reviewRole: execution.reviewRole ?? null,
      runGroupId: execution.runGroupId ?? null,
      runRole: execution.runRole ?? null,
      model: execution.model ?? null,
    })
    return this.requireExecution(execution.id)
  }

  /** 某审查批次内的全部执行（含 audit 与 arbiter）。 */
  listExecutionsByReviewBatch(batchId: string): readonly Execution[] {
    return (this.database.prepare(`
      SELECT * FROM executions WHERE review_batch_id = ? ORDER BY started_at ASC
    `).all(batchId) as ExecutionRow[]).map(toExecution)
  }

  /**
   * 更新执行会话与状态。带 `status IN ('pending','running')` 守卫：迟到的事件
   * （stop 之后 adapter 才回报的 session）不得把已终结的执行复活成 running，
   * 否则 `hasActiveExecution` 与项目并发门禁会永久误判为「仍在执行」。
   */
  updateExecutionSession(executionId: string, sessionId: string, status: ExecutionStatus): Execution {
    this.database.prepare(`
      UPDATE executions SET session_id = ?, status = ?
      WHERE id = ? AND status IN ('pending', 'running')
    `).run(sessionId, status, executionId)
    return this.requireExecution(executionId)
  }

  finishExecution(
    executionId: string,
    patch: Pick<NewExecutionRecord, 'status' | 'resultSummary' | 'exitCode' | 'inputTokens' | 'outputTokens' | 'tokenEstimated' | 'endedAt'>
      & Partial<Pick<NewExecutionRecord, 'cacheReadTokens' | 'cacheWriteTokens' | 'firstTokenAt' | 'durationApiMs' | 'changedFiles'>>,
  ): Execution {
    this.database.prepare(`
      UPDATE executions SET
        status = @status,
        result_summary = @resultSummary,
        exit_code = @exitCode,
        input_tokens = @inputTokens,
        output_tokens = @outputTokens,
        cache_read_tokens = @cacheReadTokens,
        cache_write_tokens = @cacheWriteTokens,
        first_token_at = @firstTokenAt,
        duration_api_ms = @durationApiMs,
        changed_files_json = @changedFilesJson,
        token_estimated = @tokenEstimated,
        ended_at = @endedAt
      WHERE id = @executionId
    `).run({
      executionId,
      ...patch,
      cacheReadTokens: patch.cacheReadTokens ?? null,
      cacheWriteTokens: patch.cacheWriteTokens ?? null,
      firstTokenAt: patch.firstTokenAt ?? null,
      durationApiMs: patch.durationApiMs ?? null,
      changedFilesJson: patch.changedFiles !== undefined ? JSON.stringify(patch.changedFiles) : null,
      tokenEstimated: patch.tokenEstimated ? 1 : 0,
    })
    return this.requireExecution(executionId)
  }

  finishExecutionIfOpen(
    executionId: string,
    patch: Pick<NewExecutionRecord, 'status' | 'resultSummary' | 'exitCode' | 'inputTokens' | 'outputTokens' | 'tokenEstimated' | 'endedAt'>
      & Partial<Pick<NewExecutionRecord, 'cacheReadTokens' | 'cacheWriteTokens' | 'firstTokenAt' | 'durationApiMs' | 'changedFiles'>>,
  ): Execution {
    this.database.prepare(`
      UPDATE executions SET
        status = @status,
        result_summary = @resultSummary,
        exit_code = @exitCode,
        input_tokens = @inputTokens,
        output_tokens = @outputTokens,
        cache_read_tokens = @cacheReadTokens,
        cache_write_tokens = @cacheWriteTokens,
        first_token_at = @firstTokenAt,
        duration_api_ms = @durationApiMs,
        changed_files_json = @changedFilesJson,
        token_estimated = @tokenEstimated,
        ended_at = @endedAt
      WHERE id = @executionId AND status IN ('pending', 'running')
    `).run({
      executionId,
      ...patch,
      cacheReadTokens: patch.cacheReadTokens ?? null,
      cacheWriteTokens: patch.cacheWriteTokens ?? null,
      firstTokenAt: patch.firstTokenAt ?? null,
      durationApiMs: patch.durationApiMs ?? null,
      changedFilesJson: patch.changedFiles !== undefined ? JSON.stringify(patch.changedFiles) : null,
      tokenEstimated: patch.tokenEstimated ? 1 : 0,
    })
    return this.requireExecution(executionId)
  }

  /** 卡片是否仍有未结束的执行（不受列表分页影响，替代 LIMIT 20 的检查）。 */
  hasActiveExecution(cardId: string): boolean {
    const row = this.database.prepare(`
      SELECT 1 AS hit FROM executions WHERE card_id = ? AND status IN ('pending','running') LIMIT 1
    `).get(cardId) as { hit: number } | undefined
    return row !== undefined
  }

  listExecutions(cardId: string): readonly Execution[] {
    return (this.database.prepare(`
      SELECT * FROM executions WHERE card_id = ? ORDER BY started_at DESC, id DESC LIMIT 20
    `).all(cardId) as ExecutionRow[]).map(toExecution)
  }

  listProjectExecutions(projectId: string): readonly Execution[] {
    return (this.database.prepare(`
      SELECT executions.* FROM executions
      INNER JOIN cards ON cards.id = executions.card_id
      WHERE cards.project_id = ?
      ORDER BY executions.started_at DESC, executions.id DESC
      LIMIT 100
    `).all(projectId) as ExecutionRow[]).map(toExecution)
  }

  listActiveProjectExecutions(projectId: string): readonly Execution[] {
    return (this.database.prepare(`
      SELECT executions.* FROM executions
      INNER JOIN cards ON cards.id = executions.card_id
      WHERE cards.project_id = ? AND executions.status IN ('pending', 'running')
      ORDER BY executions.started_at DESC, executions.id DESC
    `).all(projectId) as ExecutionRow[]).map(toExecution)
  }

  listOpenExecutions(): readonly Execution[] {
    return (this.database.prepare(`
      SELECT * FROM executions WHERE status IN ('pending', 'running') ORDER BY started_at ASC
    `).all() as ExecutionRow[]).map(toExecution)
  }

  latestExecutionForTrigger(triggerId: string): Execution | null {
    const row = this.database.prepare(`
      SELECT * FROM executions WHERE trigger_id = ? ORDER BY started_at DESC, id DESC LIMIT 1
    `).get(triggerId) as ExecutionRow | undefined
    return row === undefined ? null : toExecution(row)
  }

  trimExecutions(cardId: string, retain: number): void {
    this.database.prepare(`
      DELETE FROM executions
      WHERE card_id = ? AND id NOT IN (
        SELECT id FROM executions WHERE card_id = ? ORDER BY started_at DESC, id DESC LIMIT ?
      )
    `).run(cardId, cardId, retain)
  }

  insertComment(comment: NewCommentRecord): Comment {
    this.database.prepare(`
      INSERT INTO comments (id, card_id, body, author, created_at)
      VALUES (@id, @cardId, @body, @author, @createdAt)
    `).run(comment)
    const created = this.database.prepare('SELECT * FROM comments WHERE id = ?').get(comment.id) as CommentRow
    return toComment(created)
  }

  listComments(cardId: string): readonly Comment[] {
    return (this.database.prepare(`
      SELECT * FROM comments WHERE card_id = ? ORDER BY created_at ASC, id ASC
    `).all(cardId) as CommentRow[]).map(toComment)
  }

  insertChecklistItem(item: NewChecklistItemRecord): ChecklistItem {
    this.database.prepare(`
      INSERT INTO checklist_items (id, card_id, title, completed, position, created_at, updated_at)
      VALUES (@id, @cardId, @title, @completed, @position, @createdAt, @updatedAt)
    `).run({ ...item, completed: item.completed ? 1 : 0 })
    return this.requireChecklistItem(item.id)
  }

  listChecklistItems(cardId: string): readonly ChecklistItem[] {
    return (this.database.prepare(`
      SELECT * FROM checklist_items WHERE card_id = ? ORDER BY position ASC, created_at ASC
    `).all(cardId) as ChecklistItemRow[]).map(toChecklistItem)
  }

  updateChecklistItem(itemId: string, title: string, completed: boolean, updatedAt: number, status?: 'pending'|'passed'|'failed'|'na'): ChecklistItem {
    const result = this.database.prepare(`
      UPDATE checklist_items SET title = ?, completed = ?, status = ?, updated_at = ? WHERE id = ?
    `).run(title, completed ? 1 : 0, status ?? (completed ? 'passed' : 'pending'), updatedAt, itemId)
    if (result.changes === 0) throw new Error(`Checklist item not found: ${itemId}`)
    return this.requireChecklistItem(itemId)
  }

  deleteChecklistItem(itemId: string): void {
    this.database.prepare('DELETE FROM checklist_items WHERE id = ?').run(itemId)
  }

  nextChecklistPosition(cardId: string): number {
    const row = this.database.prepare(`
      SELECT COALESCE(MAX(position), 0) + 1024 AS position FROM checklist_items WHERE card_id = ?
    `).get(cardId) as { position: number }
    return row.position
  }

  insertCardChange(change: NewCardChangeRecord): CardChange {
    this.database.prepare(`
      INSERT INTO card_changes (id, project_id, card_id, actor, action, before_json, after_json, created_at)
      VALUES (@id, @projectId, @cardId, @actor, @action, @beforeJson, @afterJson, @createdAt)
    `).run({
      ...change,
      beforeJson: change.before === null ? null : JSON.stringify(change.before),
      afterJson: change.after === null ? null : JSON.stringify(change.after),
    })
    const row = this.database.prepare('SELECT * FROM card_changes WHERE id = ?').get(change.id) as CardChangeRow
    return toCardChange(row)
  }

  listCardChanges(cardId: string, action?: string): readonly CardChange[] {
    if (action !== undefined) return (this.database.prepare(`
      SELECT * FROM card_changes WHERE card_id = ? AND action = ? ORDER BY rowid DESC LIMIT 100
    `).all(cardId, action) as CardChangeRow[]).map(toCardChange)
    return (this.database.prepare(`
      SELECT * FROM card_changes WHERE card_id = ? ORDER BY created_at DESC, id DESC LIMIT 100
    `).all(cardId) as CardChangeRow[]).map(toCardChange)
  }

  insertDocumentRoot(root: NewDocumentRootRecord): DocumentRoot {
    this.database.prepare(`
      INSERT INTO document_roots (id, project_id, label, path, created_at)
      VALUES (@id, @projectId, @label, @path, @createdAt)
    `).run(root)
    const row = this.database.prepare('SELECT * FROM document_roots WHERE id = ?').get(root.id) as DocumentRootRow
    return toDocumentRoot(row)
  }

  listDocumentRoots(projectId: string): readonly DocumentRoot[] {
    return (this.database.prepare(`
      SELECT * FROM document_roots WHERE project_id = ? ORDER BY created_at ASC, label COLLATE NOCASE ASC
    `).all(projectId) as DocumentRootRow[]).map(toDocumentRoot)
  }

  deleteDocumentRoot(rootId: string): void {
    this.database.prepare('DELETE FROM document_roots WHERE id = ?').run(rootId)
  }

  /**
   * 改写文档根路径（目录改名后的跟随映射）。
   * document_roots 有 UNIQUE(project_id, path)：目标路径若已被同项目下的另一条记录占用，
   * 就删除当前这条、保留已在新路径上的那条 —— 否则唯一约束会让整次迁移失败，
   * 而两条记录指向同一目录本就是重复配置（addRoot 也会拒绝重复）。
   * 表里没有 updated_at 列，updatedAt 仅用于保持调用方正序时间戳语义。
   */
  updateDocumentRootPath(rootId: string, path: string, updatedAt: number): void {
    const row = this.database.prepare('SELECT project_id FROM document_roots WHERE id = ?')
      .get(rootId) as { project_id: string } | undefined
    if (row === undefined) return
    const occupied = this.database.prepare('SELECT id FROM document_roots WHERE project_id = ? AND path = ? AND id != ?')
      .get(row.project_id, path, rootId) as { id: string } | undefined
    if (occupied !== undefined) {
      this.deleteDocumentRoot(rootId)
      return
    }
    this.database.prepare('UPDATE document_roots SET path = ? WHERE id = ?').run(path, rootId)
  }

  insertDocumentReview(review: NewDocumentReviewRecord): DocumentReview {
    this.database.prepare(`
      INSERT INTO document_reviews (id, project_id, card_id, file_path, source_url, content_hash, status, created_at, updated_at)
      VALUES (@id, @projectId, @cardId, @filePath, @sourceUrl, @contentHash, @status, @createdAt, @updatedAt)
    `).run({ ...review, sourceUrl: review.sourceUrl ?? null })
    return this.requireDocumentReview(review.id)
  }

  getDocumentReview(reviewId: string): DocumentReview | null {
    const row = this.database.prepare('SELECT * FROM document_reviews WHERE id = ?').get(reviewId) as DocumentReviewRow | undefined
    return row === undefined ? null : toDocumentReview(row)
  }

  getDocumentReviewByCard(cardId: string): DocumentReview | null {
    const row = this.database.prepare('SELECT * FROM document_reviews WHERE card_id = ?').get(cardId) as DocumentReviewRow | undefined
    return row === undefined ? null : toDocumentReview(row)
  }

  latestDocumentReview(projectId: string, filePath: string): DocumentReview | null {
    const row = this.database.prepare(`
      SELECT * FROM document_reviews WHERE project_id = ? AND file_path = ?
      ORDER BY created_at DESC, id DESC LIMIT 1
    `).get(projectId, filePath) as DocumentReviewRow | undefined
    return row === undefined ? null : toDocumentReview(row)
  }

  updateDocumentReview(reviewId: string, status: DocumentReviewStatus, contentHash: string, updatedAt: number): DocumentReview {
    const result = this.database.prepare(`
      UPDATE document_reviews SET status = ?, content_hash = ?, updated_at = ? WHERE id = ?
    `).run(status, contentHash, updatedAt, reviewId)
    if (result.changes === 0) throw new Error(`Document review not found: ${reviewId}`)
    return this.requireDocumentReview(reviewId)
  }

  insertDocumentAnnotation(annotation: NewDocumentAnnotationRecord): DocumentAnnotation {
    this.database.prepare(`
      INSERT INTO document_annotations (
        id, review_id, start_offset, end_offset, quote, context_before, context_after, comment, status, created_at, updated_at
      ) VALUES (@id, @reviewId, @startOffset, @endOffset, @quote, @contextBefore, @contextAfter, @comment, @status, @createdAt, @updatedAt)
    `).run({ ...annotation, contextBefore: annotation.contextBefore ?? null, contextAfter: annotation.contextAfter ?? null })
    return this.requireDocumentAnnotation(annotation.id)
  }

  /** 重锚定：文档改动后按新位置更新批注区间（offset 漂移修复）。 */
  updateDocumentAnnotationOffsets(annotationId: string, startOffset: number, endOffset: number, updatedAt: number): DocumentAnnotation {
    this.database.prepare('UPDATE document_annotations SET start_offset = ?, end_offset = ?, updated_at = ? WHERE id = ?')
      .run(startOffset, endOffset, updatedAt, annotationId)
    return this.requireDocumentAnnotation(annotationId)
  }

  listDocumentAnnotations(reviewId: string): readonly DocumentAnnotation[] {
    return (this.database.prepare(`
      SELECT * FROM document_annotations WHERE review_id = ? ORDER BY created_at ASC, id ASC
    `).all(reviewId) as DocumentAnnotationRow[]).map(toDocumentAnnotation)
  }

  updateDocumentAnnotation(annotationId: string, status: DocumentAnnotationStatus, updatedAt: number): DocumentAnnotation {
    const result = this.database.prepare(`
      UPDATE document_annotations SET status = ?, updated_at = ? WHERE id = ?
    `).run(status, updatedAt, annotationId)
    if (result.changes === 0) throw new Error(`Document annotation not found: ${annotationId}`)
    return this.requireDocumentAnnotation(annotationId)
  }

  insertTrigger(trigger: NewTriggerRecord): WorkflowTrigger {
    this.database.prepare(`
      INSERT INTO triggers (
        id, card_id, transition_id, action, idempotency_key, action_fingerprint,
        adapter_type, permission_mode, review_scope_json, status,
        attempt_count, lease_until, last_error, created_at, updated_at, review_adapters_json, git_base, git_isolation,
        resolved_adapter, resolved_model, routing_state, decision_id, run_plan_json, write_class
      ) VALUES (
        @id, @cardId, @transitionId, @action, @idempotencyKey, @actionFingerprint,
        @adapterType, @permissionMode, @reviewScopeJson, @status,
        @attemptCount, @leaseUntil, @lastError, @createdAt, @updatedAt, @reviewAdaptersJson, @gitBase, @gitIsolation,
        @resolvedAdapter, @resolvedModel, @routingState, @decisionId, @runPlanJson, @writeClass
      )
    `).run({
      ...trigger,
      reviewScopeJson: JSON.stringify(trigger.reviewScope),
      gitBase: trigger.gitBase ?? null,
      gitIsolation: trigger.gitIsolation ?? null,
      reviewAdaptersJson: trigger.reviewAdapters === undefined || trigger.reviewAdapters === null
        ? null
        : JSON.stringify(trigger.reviewAdapters),
      resolvedAdapter: trigger.resolvedAdapter ?? null,
      resolvedModel: trigger.resolvedModel ?? null,
      routingState: trigger.routingState ?? 'done',
      decisionId: trigger.decisionId ?? null,
      runPlanJson: trigger.runPlan ?? null,
      writeClass: trigger.writeClass ?? null,
    })
    const created = this.getTriggerByIdempotencyKey(trigger.idempotencyKey)
    if (created === null) throw new Error('Inserted trigger could not be read')
    return created
  }

  getTrigger(triggerId: string): WorkflowTrigger | null {
    const row = this.database.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId) as TriggerRow | undefined
    return row === undefined ? null : toTrigger(row)
  }

  getTriggerByIdempotencyKey(key: string): WorkflowTrigger | null {
    const row = this.database.prepare('SELECT * FROM triggers WHERE idempotency_key = ?').get(key) as TriggerRow | undefined
    return row === undefined ? null : toTrigger(row)
  }

  updateTrigger(
    triggerId: string,
    status: TriggerStatus,
    updatedAt: number,
    options: { leaseUntil?: number | null; lastError?: string | null; incrementAttempt?: boolean } = {},
  ): WorkflowTrigger {
    this.database.prepare(`
      UPDATE triggers SET
        status = @status,
        updated_at = @updatedAt,
        lease_until = CASE WHEN @hasLease = 1 THEN @leaseUntil ELSE lease_until END,
        last_error = CASE WHEN @hasError = 1 THEN @lastError ELSE last_error END,
        attempt_count = attempt_count + @attemptIncrement
      WHERE id = @triggerId
    `).run({
      triggerId,
      status,
      updatedAt,
      hasLease: Object.hasOwn(options, 'leaseUntil') ? 1 : 0,
      leaseUntil: options.leaseUntil ?? null,
      hasError: Object.hasOwn(options, 'lastError') ? 1 : 0,
      lastError: options.lastError ?? null,
      attemptIncrement: options.incrementAttempt === true ? 1 : 0,
    })
    const row = this.database.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId) as TriggerRow | undefined
    if (row === undefined) throw new Error(`Trigger not found: ${triggerId}`)
    return toTrigger(row)
  }

  updateTriggerRouting(triggerId: string, routing: {
    readonly resolvedAdapter: string | null
    readonly resolvedModel: string | null
    readonly routingState: 'pending_route' | 'done' | 'failed'
    readonly decisionId: string | null
    readonly runPlan?: string | null
    readonly writeClass?: 'read-only' | 'doc-write' | 'code-write' | null
    readonly updatedAt: number
  }): WorkflowTrigger {
    this.database.prepare(`
      UPDATE triggers SET
        resolved_adapter = @resolvedAdapter,
        resolved_model = @resolvedModel,
        routing_state = @routingState,
        decision_id = @decisionId,
        run_plan_json = CASE WHEN @hasRunPlan = 1 THEN @runPlan ELSE run_plan_json END,
        write_class = CASE WHEN @hasWriteClass = 1 THEN @writeClass ELSE write_class END,
        updated_at = @updatedAt
      WHERE id = @triggerId
    `).run({
      triggerId,
      resolvedAdapter: routing.resolvedAdapter,
      resolvedModel: routing.resolvedModel,
      routingState: routing.routingState,
      decisionId: routing.decisionId,
      hasRunPlan: Object.hasOwn(routing, 'runPlan') ? 1 : 0,
      runPlan: routing.runPlan ?? null,
      hasWriteClass: Object.hasOwn(routing, 'writeClass') ? 1 : 0,
      writeClass: routing.writeClass ?? null,
      updatedAt: routing.updatedAt,
    })
    const row = this.database.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId) as TriggerRow | undefined
    if (row === undefined) throw new Error(`Trigger not found: ${triggerId}`)
    return toTrigger(row)
  }

  claimTrigger(triggerId: string, now: number, leaseUntil: number): WorkflowTrigger | null {
    const result = this.database.prepare(`
      UPDATE triggers SET
        status = 'claimed', updated_at = ?, lease_until = ?, last_error = NULL,
        attempt_count = attempt_count + 1
      WHERE id = ? AND (
        status = 'pending'
        OR (status = 'failed' AND attempt_count < 3)
        OR (status = 'claimed' AND attempt_count < 3 AND (lease_until IS NULL OR lease_until < ?))
      )
    `).run(now, leaseUntil, triggerId, now)
    if (result.changes === 0) return null
    const row = this.database.prepare('SELECT * FROM triggers WHERE id = ?').get(triggerId) as TriggerRow | undefined
    return row === undefined ? null : toTrigger(row)
  }

  renewTriggerLease(triggerId: string, now: number, leaseUntil: number): void {
    this.database.prepare(`
      UPDATE triggers SET lease_until = ?, updated_at = ?
      WHERE id = ? AND status = 'claimed'
    `).run(leaseUntil, now, triggerId)
  }

  settleClaimedTrigger(
    triggerId: string,
    status: Extract<TriggerStatus, 'succeeded' | 'failed' | 'cancelled'>,
    updatedAt: number,
    lastError: string | null = null,
  ): WorkflowTrigger {
    this.database.prepare(`
      UPDATE triggers SET status = ?, updated_at = ?, lease_until = NULL, last_error = ?
      WHERE id = ? AND status = 'claimed'
    `).run(status, updatedAt, lastError, triggerId)
    const trigger = this.getTrigger(triggerId)
    if (trigger === null) throw new Error(`Trigger not found: ${triggerId}`)
    // 条件更新命中 0 行意味着该触发器已被重复/迟到的 settle 处理过（幂等 no-op），
    // 此时返回当前行而不是覆盖已有终态（审计 AUD-11 的语义说明）。
    return trigger
  }

  listRecoverableTriggers(now: number): readonly WorkflowTrigger[] {
    return (this.database.prepare(`
      SELECT * FROM triggers
      WHERE status = 'pending'
        OR (status = 'failed' AND attempt_count < 3)
        OR (status = 'claimed' AND attempt_count < 3 AND (lease_until IS NULL OR lease_until < ?))
      ORDER BY created_at ASC
    `).all(now) as TriggerRow[]).map(toTrigger)
  }

  listUnsettledTriggers(): readonly WorkflowTrigger[] {
    return (this.database.prepare(`
      SELECT * FROM triggers
      WHERE status IN ('pending', 'claimed') OR (status = 'failed' AND attempt_count < 3)
      ORDER BY created_at ASC
    `).all() as TriggerRow[]).map(toTrigger)
  }

  listPendingTriggersForProject(projectId: string): readonly WorkflowTrigger[] {
    return (this.database.prepare(`
      SELECT triggers.* FROM triggers
      INNER JOIN cards ON cards.id = triggers.card_id
      WHERE cards.project_id = ? AND triggers.status = 'pending'
      ORDER BY triggers.created_at ASC, triggers.id ASC
    `).all(projectId) as TriggerRow[]).map(toTrigger)
  }

  /**
   * 队列推进时的候补：开发触发器失败但重试配额未耗尽时，允许在项目空闲时重新认领，
   * 使「执行结束自动进待测试」的约定不因瞬时故障而永久卡死（对话触发器不参与重试）。
   */
  listRecoverableDevelopmentTriggersForProject(projectId: string): readonly WorkflowTrigger[] {
    return (this.database.prepare(`
      SELECT triggers.* FROM triggers
      INNER JOIN cards ON cards.id = triggers.card_id
      WHERE cards.project_id = ?
        AND triggers.action = 'run_development'
        AND triggers.status = 'failed'
        AND triggers.attempt_count < 3
      ORDER BY triggers.created_at ASC, triggers.id ASC
    `).all(projectId) as TriggerRow[]).map(toTrigger)
  }

  /** 卡片上尚未终结的触发器（pending / failed），换 CLI 重试前据此清理旧 CLI 的残留。 */
  listOpenTriggersForCard(cardId: string): readonly WorkflowTrigger[] {
    return (this.database.prepare(`
      SELECT * FROM triggers WHERE card_id = ? AND status IN ('pending','failed') ORDER BY created_at ASC
    `).all(cardId) as TriggerRow[]).map(toTrigger)
  }

  latestTriggerForCard(cardId: string, action: string): WorkflowTrigger | null {
    const row = this.database.prepare(`
      SELECT * FROM triggers WHERE card_id = ? AND action = ? ORDER BY created_at DESC, updated_at DESC, rowid DESC LIMIT 1
    `).get(cardId, action) as TriggerRow | undefined
    return row === undefined ? null : toTrigger(row)
  }

  listPendingTriggers(): readonly WorkflowTrigger[] {
    return (this.database.prepare(`
      SELECT * FROM triggers WHERE status = 'pending' ORDER BY created_at ASC, id ASC
    `).all() as TriggerRow[]).map(toTrigger)
  }

  /**
   * 每张卡最近一条执行。用窗口函数按与 `listExecutions` 完全相同的排序
   * （started_at DESC, id DESC）取第一条 —— 历史实现的 `MAX(id)` 在同一毫秒
   * 启动的多条执行（审查批次的并行 audit）之间会选错，导致失败标色指到错的那条。
   */
  listLatestExecutions(): readonly Execution[] {
    return (this.database.prepare(`
      SELECT * FROM (
        SELECT executions.*,
          ROW_NUMBER() OVER (PARTITION BY card_id ORDER BY started_at DESC, id DESC) AS row_number
        FROM executions
      ) WHERE row_number = 1
    `).all() as ExecutionRow[]).map(toExecution)
  }

  findCardsBySource(sourceCardId: string, type?: CardType): readonly Card[] {
    const rows = type === undefined
      ? this.database.prepare('SELECT * FROM cards WHERE source_card_id = ? AND archived_at IS NULL ORDER BY created_at ASC').all(sourceCardId)
      : this.database.prepare('SELECT * FROM cards WHERE source_card_id = ? AND type = ? AND archived_at IS NULL ORDER BY created_at ASC').all(sourceCardId, type)
    return (rows as CardRow[]).map(toCard)
  }

  /** 含归档的完整来源列表：复审去重不能漏掉已归档的缺陷卡（否则必然重报）。 */
  listCardsBySourceIncludingArchived(sourceCardId: string, type: CardType): readonly Card[] {
    return (this.database.prepare('SELECT * FROM cards WHERE source_card_id = ? AND type = ? ORDER BY created_at ASC')
      .all(sourceCardId, type) as CardRow[]).map(toCard)
  }

  insertToken(token: NewTokenRecord): AccessTokenRecord {
    this.database.prepare(`
      INSERT INTO tokens (id, token_hash, scopes_json, label, created_at, last_used_at, revoked_at)
      VALUES (@id, @tokenHash, @scopesJson, @label, @createdAt, @lastUsedAt, @revokedAt)
    `).run({ ...token, scopesJson: JSON.stringify(token.scopes) })
    const created = this.getTokenByHash(token.tokenHash)
    if (created === null) throw new Error('Inserted token could not be read')
    return created
  }

  getTokenByHash(tokenHash: string): AccessTokenRecord | null {
    const row = this.database.prepare('SELECT * FROM tokens WHERE token_hash = ?').get(tokenHash) as TokenRow | undefined
    return row === undefined ? null : toAccessToken(row)
  }

  listTokens(): readonly AccessTokenRecord[] {
    return (this.database.prepare('SELECT * FROM tokens ORDER BY created_at DESC').all() as TokenRow[]).map(toAccessToken)
  }

  touchToken(tokenId: string, now: number): void {
    this.database.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?').run(now, tokenId)
  }

  revokeToken(tokenId: string, now: number): void {
    this.database.prepare('UPDATE tokens SET revoked_at = ? WHERE id = ?').run(now, tokenId)
  }

  getCredential(): AuthCredential | null {
    const row = this.database.prepare('SELECT password_hash, hash_version, updated_at FROM auth_credentials WHERE id = 1')
      .get() as AuthCredentialRow | undefined
    return row === undefined ? null : toAuthCredential(row)
  }

  setCredential(passwordHash: string, hashVersion: number, now: number): AuthCredential {
    this.database.prepare(`
      INSERT INTO auth_credentials (id, password_hash, hash_version, updated_at)
      VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash,
        hash_version = excluded.hash_version, updated_at = excluded.updated_at
    `).run(passwordHash, hashVersion, now)
    const credential = this.getCredential()
    if (credential === null) throw new Error('Credential could not be read')
    return credential
  }

  upsertKnowledgeEntry(entry: NewKnowledgeEntryRecord): KnowledgeEntry {
    this.database.prepare(`
      INSERT INTO knowledge_entries (id, project_id, file_path, type, summary, word_count, injected, updated_at)
      VALUES (@id, @projectId, @filePath, @type, @summary, @wordCount, @injected, @updatedAt)
      ON CONFLICT(project_id, file_path) DO UPDATE SET
        type = excluded.type, summary = excluded.summary,
        word_count = excluded.word_count, injected = excluded.injected, updated_at = excluded.updated_at
    `).run({ ...entry, injected: entry.injected ? 1 : 0 })
    const row = this.database.prepare('SELECT * FROM knowledge_entries WHERE project_id = ? AND file_path = ?')
      .get(entry.projectId, entry.filePath) as KnowledgeEntryRow
    return toKnowledgeEntry(row)
  }

  setKnowledgeEntryInjected(projectId: string, filePath: string, injected: boolean): KnowledgeEntry | null {
    const result = this.database.prepare(`
      UPDATE knowledge_entries SET injected = ?, updated_at = ? WHERE project_id = ? AND file_path = ?
    `).run(injected ? 1 : 0, Date.now(), projectId, filePath)
    if (result.changes === 0) return null
    const row = this.database.prepare('SELECT * FROM knowledge_entries WHERE project_id = ? AND file_path = ?')
      .get(projectId, filePath) as KnowledgeEntryRow
    return toKnowledgeEntry(row)
  }

  listKnowledgeEntries(projectId: string): readonly KnowledgeEntry[] {
    return (this.database.prepare(`
      SELECT * FROM knowledge_entries WHERE project_id = ? ORDER BY file_path ASC
    `).all(projectId) as KnowledgeEntryRow[]).map(toKnowledgeEntry)
  }

  touchProject(projectId: string | null, updatedAt: number): void {
    if (projectId === null) {
      this.database.prepare("INSERT INTO settings(key,value) VALUES('board:revision','1') ON CONFLICT(key) DO UPDATE SET value=value+1").run()
      return
    }
    this.database.prepare(`
      UPDATE projects SET updated_at = ?, revision = revision + 1 WHERE id = ?
    `).run(updatedAt, projectId)
  }

  getSetting(key: string): string | null {
    const row = this.database.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    return row?.value ?? null
  }

  setSetting(key: string, value: string): void {
    this.database.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value)
  }

  insertRoutingDecision(decision: NewRoutingDecisionRecord): void {
    this.database.prepare(`
      INSERT INTO routing_decisions (
        id, project_id, card_id, trigger_id, purpose, difficulty, mode,
        adapter, model, permission_mode, candidates_json, reason, confidence,
        latency_ms, overridden_by, created_at
      ) VALUES (
        @id, @projectId, @cardId, @triggerId, @purpose, @difficulty, @mode,
        @adapter, @model, @permissionMode, @candidatesJson, @reason, @confidence,
        @latencyMs, @overriddenBy, @createdAt
      )
    `).run(decision)
  }

  listRoutingDecisions(filters: RoutingDecisionFilters): readonly RoutingDecision[] {
    const conditions: string[] = []
    const params: any[] = []

    if (filters.projectId !== undefined) {
      conditions.push('project_id = ?')
      params.push(filters.projectId)
    }
    if (filters.purpose !== undefined) {
      conditions.push('purpose = ?')
      params.push(filters.purpose)
    }
    if (filters.mode !== undefined) {
      conditions.push('mode = ?')
      params.push(filters.mode)
    }
    if (filters.adapter !== undefined) {
      conditions.push('adapter = ?')
      params.push(filters.adapter)
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    const rawLimit = filters.limit ?? 100
    const rawOffset = filters.offset ?? 0
    const limit = Math.min(500, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 100))
    const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0)

    const sql = `
      SELECT * FROM routing_decisions
      ${where}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `
    params.push(limit, offset)

    const rows = this.database.prepare(sql).all(...params) as RoutingDecisionRow[]
    return rows.map(toRoutingDecision)
  }

  listExecutionsByRunGroup(groupId: string): readonly Execution[] {
    return (this.database.prepare(`
      SELECT * FROM executions WHERE run_group_id = ? ORDER BY started_at ASC
    `).all(groupId) as ExecutionRow[]).map(toExecution)
  }

  sumTokensSince(since: number): number {
    const row = this.database.prepare(`
      SELECT COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) AS total
      FROM executions WHERE started_at >= ?
    `).get(since) as { total: number } | undefined
    return row?.total ?? 0
  }

  private requireProject(projectId: string): Project {
    const project = this.getProject(projectId)
    if (project === null) throw new Error(`Project disappeared after write: ${projectId}`)
    return project
  }

  private requireCard(cardId: string): Card {
    const card = this.getCard(cardId)
    if (card === null) throw new Error(`Card disappeared after write: ${cardId}`)
    return card
  }

  private requireExecution(executionId: string): Execution {
    const row = this.database.prepare('SELECT * FROM executions WHERE id = ?').get(executionId) as ExecutionRow | undefined
    if (row === undefined) throw new Error(`Execution not found: ${executionId}`)
    return toExecution(row)
  }

  private requireChecklistItem(itemId: string): ChecklistItem {
    const row = this.database.prepare('SELECT * FROM checklist_items WHERE id = ?').get(itemId) as ChecklistItemRow | undefined
    if (row === undefined) throw new Error(`Checklist item not found: ${itemId}`)
    return toChecklistItem(row)
  }

  private requireDocumentReview(reviewId: string): DocumentReview {
    const review = this.getDocumentReview(reviewId)
    if (review === null) throw new Error(`Document review not found: ${reviewId}`)
    return review
  }

  private requireDocumentAnnotation(annotationId: string): DocumentAnnotation {
    const row = this.database.prepare('SELECT * FROM document_annotations WHERE id = ?')
      .get(annotationId) as DocumentAnnotationRow | undefined
    if (row === undefined) throw new Error(`Document annotation not found: ${annotationId}`)
    return toDocumentAnnotation(row)
  }
}

import type {
  BoardSnapshot,
  Transition,
  TransitionActor,
} from '../contracts/board.js'
import type { Card, CardType, ReviewKind } from '../domain/card.js'
import type { Column, ColumnKey, DefaultColumn } from '../domain/column.js'
import type { AccessTokenRecord, AuthCredential, TokenScope } from '../domain/auth.js'
import type { Comment, Execution, ExecutionStatus, TriggerStatus, WorkflowTrigger } from '../domain/execution.js'
import type { KnowledgeEntry } from '../domain/knowledge.js'
import type { Project, ProjectStatus } from '../domain/project.js'
import { transitionMatrix } from '../domain/state-machine.js'
import type { KanbanDatabase } from './database.js'
import {
  toCard,
  toColumn,
  toComment,
  toExecution,
  toAccessToken,
  toAuthCredential,
  toKnowledgeEntry,
  toProject,
  toTrigger,
  toTransition,
  type AuthCredentialRow,
  type CardRow,
  type ColumnRow,
  type CommentRow,
  type ExecutionRow,
  type KnowledgeEntryRow,
  type ProjectRow,
  type TokenRow,
  type TriggerRow,
  type TransitionRow,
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
  readonly id: string
  readonly projectId: string
  readonly type: CardType
  readonly title: string
  readonly body: string
  readonly acceptanceCriteria: string
  readonly columnKey: ColumnKey
  readonly position: number
  readonly sessionId: string | null
  readonly contextSnapshot: string | null
  readonly reviewKind: ReviewKind | null
  readonly sourceCardId: string | null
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
  readonly id: string
  readonly cardId: string
  readonly sessionId: string | null
  readonly adapterType: string
  readonly status: ExecutionStatus
  readonly promptSnapshot: string
  readonly resultSummary: string | null
  readonly exitCode: number | null
  readonly inputTokens: number | null
  readonly outputTokens: number | null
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
  readonly id: string
  readonly cardId: string
  readonly transitionId: string | null
  readonly action: string
  readonly idempotencyKey: string
  readonly actionFingerprint: string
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
  readonly updatedAt: number
}

export interface KanbanRepository {
  transaction<T>(operation: () => T): T
  insertProject(project: NewProjectRecord): Project
  insertColumn(projectId: string, id: string, column: DefaultColumn): Column
  insertCard(card: NewCardRecord): Card
  listProjects(): readonly Project[]
  getProject(projectId: string): Project | null
  getCard(cardId: string): Card | null
  getColumn(projectId: string, key: ColumnKey): Column | null
  getBoard(projectId: string): BoardSnapshot | null
  nextCardPosition(projectId: string, columnKey: ColumnKey): number
  updateCardColumn(cardId: string, columnKey: ColumnKey, position: number, updatedAt: number): Card
  updateCardExecution(cardId: string, sessionId: string | null, contextSnapshot: string | null, updatedAt: number): Card
  updateCardContent(cardId: string, body: string, acceptanceCriteria: string, updatedAt: number): Card
  insertTransition(transition: NewTransitionRecord): Transition
  getTransitionByRequestId(requestId: string): Transition | null
  insertExecution(execution: NewExecutionRecord): Execution
  updateExecutionSession(executionId: string, sessionId: string, status: ExecutionStatus): Execution
  finishExecution(executionId: string, patch: Pick<NewExecutionRecord, 'status' | 'resultSummary' | 'exitCode' | 'inputTokens' | 'outputTokens' | 'tokenEstimated' | 'endedAt'>): Execution
  listExecutions(cardId: string): readonly Execution[]
  listOpenExecutions(): readonly Execution[]
  trimExecutions(cardId: string, retain: number): void
  insertComment(comment: NewCommentRecord): Comment
  listComments(cardId: string): readonly Comment[]
  insertTrigger(trigger: NewTriggerRecord): WorkflowTrigger
  getTriggerByIdempotencyKey(key: string): WorkflowTrigger | null
  updateTrigger(triggerId: string, status: TriggerStatus, updatedAt: number, options?: { leaseUntil?: number | null; lastError?: string | null; incrementAttempt?: boolean }): WorkflowTrigger
  listRecoverableTriggers(now: number): readonly WorkflowTrigger[]
  findCardsBySource(sourceCardId: string, type?: CardType): readonly Card[]
  insertToken(token: NewTokenRecord): AccessTokenRecord
  getTokenByHash(tokenHash: string): AccessTokenRecord | null
  listTokens(): readonly AccessTokenRecord[]
  touchToken(tokenId: string, now: number): void
  revokeToken(tokenId: string, now: number): void
  getCredential(): AuthCredential | null
  setCredential(passwordHash: string, hashVersion: number, now: number): AuthCredential
  upsertKnowledgeEntry(entry: NewKnowledgeEntryRecord): KnowledgeEntry
  listKnowledgeEntries(projectId: string): readonly KnowledgeEntry[]
  touchProject(projectId: string, updatedAt: number): void
}

export class SqliteKanbanRepository implements KanbanRepository {
  constructor(private readonly database: KanbanDatabase) {}

  transaction<T>(operation: () => T): T {
    return this.database.transaction(operation)()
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

  insertCard(card: NewCardRecord): Card {
    this.database.prepare(`
      INSERT INTO cards (
        id, project_id, type, title, body, acceptance_criteria, column_key, position,
        session_id, context_snapshot, review_kind, source_card_id, created_at, updated_at
      ) VALUES (
        @id, @projectId, @type, @title, @body, @acceptanceCriteria, @columnKey, @position,
        @sessionId, @contextSnapshot, @reviewKind, @sourceCardId, @createdAt, @updatedAt
      )
    `).run(card)
    return this.requireCard(card.id)
  }

  listProjects(): readonly Project[] {
    const rows = this.database.prepare(`
      SELECT * FROM projects
      WHERE status <> 'archived'
      ORDER BY updated_at DESC, name COLLATE NOCASE ASC
    `).all() as ProjectRow[]
    return rows.map(toProject)
  }

  getProject(projectId: string): Project | null {
    const row = this.database.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as ProjectRow | undefined
    return row === undefined ? null : toProject(row)
  }

  getCard(cardId: string): Card | null {
    const row = this.database.prepare('SELECT * FROM cards WHERE id = ?').get(cardId) as CardRow | undefined
    return row === undefined ? null : toCard(row)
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
      SELECT * FROM cards WHERE project_id = ? ORDER BY column_key ASC, position ASC, created_at ASC
    `).all(projectId) as CardRow[]).map(toCard)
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

  nextCardPosition(projectId: string, columnKey: ColumnKey): number {
    const row = this.database.prepare(`
      SELECT COALESCE(MAX(position), 0) + 1024 AS position
      FROM cards WHERE project_id = ? AND column_key = ?
    `).get(projectId, columnKey) as { position: number }
    return row.position
  }

  updateCardColumn(cardId: string, columnKey: ColumnKey, position: number, updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET column_key = ?, position = ?, updated_at = ? WHERE id = ?
    `).run(columnKey, position, updatedAt, cardId)
    return this.requireCard(cardId)
  }

  updateCardExecution(cardId: string, sessionId: string | null, contextSnapshot: string | null, updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET session_id = ?, context_snapshot = ?, updated_at = ? WHERE id = ?
    `).run(sessionId, contextSnapshot, updatedAt, cardId)
    return this.requireCard(cardId)
  }

  updateCardContent(cardId: string, body: string, acceptanceCriteria: string, updatedAt: number): Card {
    this.database.prepare(`
      UPDATE cards SET body = ?, acceptance_criteria = ?, updated_at = ? WHERE id = ?
    `).run(body, acceptanceCriteria, updatedAt, cardId)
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

  insertExecution(execution: NewExecutionRecord): Execution {
    this.database.prepare(`
      INSERT INTO executions (
        id, card_id, session_id, adapter_type, status, prompt_snapshot, result_summary,
        exit_code, input_tokens, output_tokens, token_estimated, started_at, ended_at
      ) VALUES (
        @id, @cardId, @sessionId, @adapterType, @status, @promptSnapshot, @resultSummary,
        @exitCode, @inputTokens, @outputTokens, @tokenEstimated, @startedAt, @endedAt
      )
    `).run({ ...execution, tokenEstimated: execution.tokenEstimated ? 1 : 0 })
    return this.requireExecution(execution.id)
  }

  updateExecutionSession(executionId: string, sessionId: string, status: ExecutionStatus): Execution {
    this.database.prepare('UPDATE executions SET session_id = ?, status = ? WHERE id = ?')
      .run(sessionId, status, executionId)
    return this.requireExecution(executionId)
  }

  finishExecution(
    executionId: string,
    patch: Pick<NewExecutionRecord, 'status' | 'resultSummary' | 'exitCode' | 'inputTokens' | 'outputTokens' | 'tokenEstimated' | 'endedAt'>,
  ): Execution {
    this.database.prepare(`
      UPDATE executions SET
        status = @status,
        result_summary = @resultSummary,
        exit_code = @exitCode,
        input_tokens = @inputTokens,
        output_tokens = @outputTokens,
        token_estimated = @tokenEstimated,
        ended_at = @endedAt
      WHERE id = @executionId
    `).run({ executionId, ...patch, tokenEstimated: patch.tokenEstimated ? 1 : 0 })
    return this.requireExecution(executionId)
  }

  listExecutions(cardId: string): readonly Execution[] {
    return (this.database.prepare(`
      SELECT * FROM executions WHERE card_id = ? ORDER BY started_at DESC, id DESC LIMIT 20
    `).all(cardId) as ExecutionRow[]).map(toExecution)
  }

  listOpenExecutions(): readonly Execution[] {
    return (this.database.prepare(`
      SELECT * FROM executions WHERE status IN ('pending', 'running') ORDER BY started_at ASC
    `).all() as ExecutionRow[]).map(toExecution)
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

  insertTrigger(trigger: NewTriggerRecord): WorkflowTrigger {
    this.database.prepare(`
      INSERT INTO triggers (
        id, card_id, transition_id, action, idempotency_key, action_fingerprint, status,
        attempt_count, lease_until, last_error, created_at, updated_at
      ) VALUES (
        @id, @cardId, @transitionId, @action, @idempotencyKey, @actionFingerprint, @status,
        @attemptCount, @leaseUntil, @lastError, @createdAt, @updatedAt
      )
    `).run(trigger)
    const created = this.getTriggerByIdempotencyKey(trigger.idempotencyKey)
    if (created === null) throw new Error('Inserted trigger could not be read')
    return created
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

  listRecoverableTriggers(now: number): readonly WorkflowTrigger[] {
    return (this.database.prepare(`
      SELECT * FROM triggers
      WHERE status = 'pending' OR (status = 'claimed' AND (lease_until IS NULL OR lease_until < ?))
      ORDER BY created_at ASC
    `).all(now) as TriggerRow[]).map(toTrigger)
  }

  findCardsBySource(sourceCardId: string, type?: CardType): readonly Card[] {
    const rows = type === undefined
      ? this.database.prepare('SELECT * FROM cards WHERE source_card_id = ? ORDER BY created_at ASC').all(sourceCardId)
      : this.database.prepare('SELECT * FROM cards WHERE source_card_id = ? AND type = ? ORDER BY created_at ASC').all(sourceCardId, type)
    return (rows as CardRow[]).map(toCard)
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
      INSERT INTO knowledge_entries (id, project_id, file_path, type, summary, word_count, updated_at)
      VALUES (@id, @projectId, @filePath, @type, @summary, @wordCount, @updatedAt)
      ON CONFLICT(project_id, file_path) DO UPDATE SET
        type = excluded.type, summary = excluded.summary,
        word_count = excluded.word_count, updated_at = excluded.updated_at
    `).run(entry)
    const row = this.database.prepare('SELECT * FROM knowledge_entries WHERE project_id = ? AND file_path = ?')
      .get(entry.projectId, entry.filePath) as KnowledgeEntryRow
    return toKnowledgeEntry(row)
  }

  listKnowledgeEntries(projectId: string): readonly KnowledgeEntry[] {
    return (this.database.prepare(`
      SELECT * FROM knowledge_entries WHERE project_id = ? ORDER BY file_path ASC
    `).all(projectId) as KnowledgeEntryRow[]).map(toKnowledgeEntry)
  }

  touchProject(projectId: string, updatedAt: number): void {
    this.database.prepare(`
      UPDATE projects SET updated_at = ?, revision = revision + 1 WHERE id = ?
    `).run(updatedAt, projectId)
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
}

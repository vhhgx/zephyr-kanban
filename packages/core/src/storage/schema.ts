import type { Card, CardChange, CardChangeActor, CardPriority, ChecklistItem, ReviewKind } from '../domain/card.js'
import type { DocumentAnnotation, DocumentAnnotationStatus, DocumentReview, DocumentReviewStatus, DocumentRoot } from '../domain/document.js'
import type { Column, ColumnKey } from '../domain/column.js'
import type { Project, ProjectStatus } from '../domain/project.js'
import type { Transition, TransitionActor } from '../contracts/board.js'
import type { AccessTokenRecord, AuthCredential, TokenScope } from '../domain/auth.js'
import type { Comment, Execution, ExecutionStatus, TriggerStatus, WorkflowTrigger } from '../domain/execution.js'
import type { KnowledgeEntry } from '../domain/knowledge.js'
import type { ProjectReviewScope } from '../domain/agent.js'

export interface ProjectRow {
  id: string
  name: string
  path: string
  knowledge_directory: string
  status: ProjectStatus
  created_at: number
  updated_at: number
  revision: number
  dev_branch: string | null
}

export interface ColumnRow {
  id: string
  project_id: string
  key: ColumnKey
  name: string
  position: number
  has_trigger: 0 | 1
  trigger_action_json: string | null
}

export interface CardRow {
  id: string
  project_id: string
  type: Card['type']
  title: string
  body: string
  acceptance_criteria: string
  column_key: ColumnKey
  position: number
  session_id: string | null
  session_adapter_type: string | null
  context_snapshot: string | null
  review_kind: ReviewKind | null
  review_type: ReviewKind | null
  source_card_id: string | null
  parent_card_id: string | null
  priority: CardPriority
  tags_json: string
  card_number: number | null
  memo_analysis: string | null
  memo_format: string | null
  due_at: number | null
  archived_at: number | null
  git_branch: string | null
  worktree_path: string | null
  review_batch_id: string | null
  version_card_id: string | null
  created_at: number
  updated_at: number
}

export interface ChecklistItemRow {
  id: string
  card_id: string
  title: string
  completed: 0 | 1
  status?: 'pending' | 'passed' | 'failed' | 'na'
  position: number
  created_at: number
  updated_at: number
}

export interface CardChangeRow {
  id: string
  project_id: string
  card_id: string
  actor: CardChangeActor
  action: string
  before_json: string | null
  after_json: string | null
  created_at: number
}

export interface DocumentRootRow {
  id: string
  project_id: string
  label: string
  path: string
  created_at: number
}

export interface DocumentReviewRow {
  id: string
  project_id: string
  card_id: string
  file_path: string
  source_url: string | null
  content_hash: string
  status: DocumentReviewStatus
  created_at: number
  updated_at: number
}

export interface DocumentAnnotationRow {
  id: string
  review_id: string
  start_offset: number
  end_offset: number
  quote: string
  context_before: string | null
  context_after: string | null
  comment: string
  status: DocumentAnnotationStatus
  created_at: number
  updated_at: number
}

export interface TransitionRow {
  id: string
  card_id: string
  from_column_key: ColumnKey
  to_column_key: ColumnKey
  triggered_by: TransitionActor
  request_id: string
  created_at: number
}

export interface ExecutionRow {
  review_batch_id: string | null
  review_role: string | null
  id: string
  card_id: string
  trigger_id: string | null
  session_id: string | null
  adapter_type: string
  status: ExecutionStatus
  prompt_snapshot: string
  result_summary: string | null
  exit_code: number | null
  input_tokens: number | null
  output_tokens: number | null
  token_estimated: 0 | 1
  started_at: number
  ended_at: number | null
}

export interface CommentRow {
  id: string
  card_id: string
  body: string
  author: string
  created_at: number
}

export interface TriggerRow {
  review_adapters_json: string | null
  id: string
  card_id: string
  transition_id: string | null
  action: string
  idempotency_key: string
  action_fingerprint: string
  adapter_type: string | null
  permission_mode: string | null
  review_scope_json: string
  git_base: string | null
  status: TriggerStatus
  attempt_count: number
  lease_until: number | null
  last_error: string | null
  created_at: number
  updated_at: number
}

export interface TokenRow {
  id: string
  token_hash: string
  scopes_json: string
  label: string
  created_at: number
  last_used_at: number | null
  revoked_at: number | null
}

export interface KnowledgeEntryRow {
  id: string
  project_id: string
  file_path: string
  type: string
  summary: string
  word_count: number
  injected: number
  updated_at: number
}

export interface AuthCredentialRow {
  password_hash: string
  hash_version: number
  updated_at: number
}

export function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    knowledgeDirectory: row.knowledge_directory,
    status: row.status,
    revision: row.revision,
    devBranch: row.dev_branch ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toColumn(row: ColumnRow): Column {
  return {
    id: row.id,
    projectId: row.project_id,
    key: row.key,
    name: row.name,
    position: row.position,
    hasTrigger: row.has_trigger === 1,
    triggerAction: row.trigger_action_json === null
      ? null
      : JSON.parse(row.trigger_action_json) as Readonly<Record<string, unknown>>,
  }
}

export function toCard(row: CardRow): Card {
  return {
    id: row.id,
    projectId: row.project_id,
    type: row.type,
    title: row.title,
    body: row.body,
    acceptanceCriteria: row.acceptance_criteria,
    columnKey: row.column_key,
    position: row.position,
    sessionId: row.session_id,
    sessionAdapterType: row.session_adapter_type,
    contextSnapshot: row.context_snapshot,
    reviewKind: row.review_type ?? row.review_kind,
    sourceCardId: row.source_card_id,
    parentCardId: row.parent_card_id,
    priority: row.priority,
    tags: JSON.parse(row.tags_json) as string[],
    cardNumber: row.card_number ?? 0,
    memoAnalysis: row.memo_analysis ?? null,
    memoFormat: (row.memo_format as 'text' | 'checklist' | null) ?? null,
    dueAt: row.due_at,
    archivedAt: row.archived_at,
    gitBranch: row.git_branch ?? null,
    worktreePath: row.worktree_path ?? null,
    reviewBatchId: row.review_batch_id ?? null,
    versionCardId: row.version_card_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toChecklistItem(row: ChecklistItemRow): ChecklistItem {
  return {
    id: row.id,
    cardId: row.card_id,
    title: row.title,
    completed: row.completed === 1,
    status: row.status ?? (row.completed === 1 ? 'passed' : 'pending'),
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toCardChange(row: CardChangeRow): CardChange {
  return {
    id: row.id,
    projectId: row.project_id,
    cardId: row.card_id,
    actor: row.actor,
    action: row.action,
    before: row.before_json === null ? null : JSON.parse(row.before_json) as Readonly<Record<string, unknown>>,
    after: row.after_json === null ? null : JSON.parse(row.after_json) as Readonly<Record<string, unknown>>,
    createdAt: row.created_at,
  }
}

export function toDocumentRoot(row: DocumentRootRow): DocumentRoot {
  return { id: row.id, projectId: row.project_id, label: row.label, path: row.path, createdAt: row.created_at }
}

export function toDocumentReview(row: DocumentReviewRow): DocumentReview {
  return {
    id: row.id,
    projectId: row.project_id,
    cardId: row.card_id,
    filePath: row.file_path,
    sourceUrl: row.source_url ?? null,
    contentHash: row.content_hash,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toDocumentAnnotation(row: DocumentAnnotationRow): DocumentAnnotation {
  return {
    id: row.id,
    reviewId: row.review_id,
    startOffset: row.start_offset,
    endOffset: row.end_offset,
    quote: row.quote,
    contextBefore: row.context_before ?? null,
    contextAfter: row.context_after ?? null,
    comment: row.comment,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toTransition(row: TransitionRow): Transition {
  return {
    id: row.id,
    cardId: row.card_id,
    fromColumnKey: row.from_column_key,
    toColumnKey: row.to_column_key,
    triggeredBy: row.triggered_by,
    requestId: row.request_id,
    createdAt: row.created_at,
  }
}

export function toExecution(row: ExecutionRow): Execution {
  return {
    id: row.id,
    cardId: row.card_id,
    triggerId: row.trigger_id,
    sessionId: row.session_id,
    adapterType: row.adapter_type,
    reviewBatchId: row.review_batch_id ?? null,
    reviewRole: (row.review_role as 'audit' | 'arbiter' | null) ?? null,
    status: row.status,
    promptSnapshot: row.prompt_snapshot,
    resultSummary: row.result_summary,
    exitCode: row.exit_code,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    tokenEstimated: row.token_estimated === 1,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  }
}

export function toComment(row: CommentRow): Comment {
  return {
    id: row.id,
    cardId: row.card_id,
    body: row.body,
    author: row.author,
    createdAt: row.created_at,
  }
}

export function toTrigger(row: TriggerRow): WorkflowTrigger {
  return {
    id: row.id,
    cardId: row.card_id,
    transitionId: row.transition_id,
    action: row.action,
    idempotencyKey: row.idempotency_key,
    actionFingerprint: row.action_fingerprint,
    adapterType: row.adapter_type,
    permissionMode: row.permission_mode,
    reviewScope: JSON.parse(row.review_scope_json) as ProjectReviewScope[],
    gitBase: row.git_base ?? null,
    reviewAdapters: row.review_adapters_json === null || row.review_adapters_json === ''
      ? null
      : JSON.parse(row.review_adapters_json) as { adapterTypes: string[]; arbiterAdapter: string | null },
    status: row.status,
    attemptCount: row.attempt_count,
    leaseUntil: row.lease_until,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toAccessToken(row: TokenRow): AccessTokenRecord {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    scopes: JSON.parse(row.scopes_json) as TokenScope[],
    label: row.label,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  }
}

export function toKnowledgeEntry(row: KnowledgeEntryRow): KnowledgeEntry {
  return {
    id: row.id,
    projectId: row.project_id,
    filePath: row.file_path,
    type: row.type,
    summary: row.summary,
    wordCount: row.word_count,
    injected: row.injected !== 0,
    updatedAt: row.updated_at,
  }
}

export function toAuthCredential(row: AuthCredentialRow): AuthCredential {
  return {
    passwordHash: row.password_hash,
    hashVersion: row.hash_version,
    updatedAt: row.updated_at,
  }
}

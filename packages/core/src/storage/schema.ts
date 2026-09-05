import type { Card, ReviewKind } from '../domain/card.js'
import type { Column, ColumnKey } from '../domain/column.js'
import type { Project, ProjectStatus } from '../domain/project.js'
import type { Transition, TransitionActor } from '../contracts/board.js'
import type { AccessTokenRecord, AuthCredential, TokenScope } from '../domain/auth.js'
import type { Comment, Execution, ExecutionStatus, TriggerStatus, WorkflowTrigger } from '../domain/execution.js'
import type { KnowledgeEntry } from '../domain/knowledge.js'

export interface ProjectRow {
  id: string
  name: string
  path: string
  knowledge_directory: string
  status: ProjectStatus
  created_at: number
  updated_at: number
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
  context_snapshot: string | null
  review_kind: ReviewKind | null
  source_card_id: string | null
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
  id: string
  card_id: string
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
  id: string
  card_id: string
  transition_id: string | null
  action: string
  idempotency_key: string
  action_fingerprint: string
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
    contextSnapshot: row.context_snapshot,
    reviewKind: row.review_kind,
    sourceCardId: row.source_card_id,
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
    sessionId: row.session_id,
    adapterType: row.adapter_type,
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

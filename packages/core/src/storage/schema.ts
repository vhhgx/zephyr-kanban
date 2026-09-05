import type { Card, ReviewKind } from '../domain/card.js'
import type { Column, ColumnKey } from '../domain/column.js'
import type { Project, ProjectStatus } from '../domain/project.js'
import type { Transition, TransitionActor } from '../contracts/board.js'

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

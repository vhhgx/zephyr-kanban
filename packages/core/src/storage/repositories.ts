import type {
  BoardSnapshot,
  Transition,
  TransitionActor,
} from '../contracts/board.js'
import type { Card, CardType, ReviewKind } from '../domain/card.js'
import type { Column, ColumnKey, DefaultColumn } from '../domain/column.js'
import type { Project, ProjectStatus } from '../domain/project.js'
import { transitionMatrix } from '../domain/state-machine.js'
import type { KanbanDatabase } from './database.js'
import {
  toCard,
  toColumn,
  toProject,
  toTransition,
  type CardRow,
  type ColumnRow,
  type ProjectRow,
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
  insertTransition(transition: NewTransitionRecord): Transition
  getTransitionByRequestId(requestId: string): Transition | null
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
}

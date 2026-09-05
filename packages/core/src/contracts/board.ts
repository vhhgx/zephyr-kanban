import type { Card, CardType, CreateCardInput } from '../domain/card.js'
import type { Column, ColumnKey } from '../domain/column.js'
import type { CreateProjectInput, Project } from '../domain/project.js'

export type TransitionActor = 'drag' | 'automatic' | 'manual'

export interface Transition {
  readonly id: string
  readonly cardId: string
  readonly fromColumnKey: ColumnKey
  readonly toColumnKey: ColumnKey
  readonly triggeredBy: TransitionActor
  readonly requestId: string
  readonly createdAt: number
}

export interface BoardSnapshot {
  readonly project: Project
  readonly columns: readonly Column[]
  readonly cards: readonly Card[]
  readonly allowedTransitions: Readonly<Record<ColumnKey, readonly ColumnKey[]>>
  readonly revision: number
}

export interface CreateProjectRequest extends CreateProjectInput {}

export interface CreateCardRequest extends CreateCardInput {}

export interface MoveCardRequest {
  readonly toColumnKey: ColumnKey
  readonly requestId: string
  readonly triggeredBy?: TransitionActor
}

export interface ApiErrorBody {
  readonly error: {
    readonly code: string
    readonly message: string
    readonly details?: Readonly<Record<string, unknown>>
  }
}

export { type Card, type CardType, type Column, type ColumnKey, type Project }

import type { ColumnKey } from './column.js'
import { invariant } from './errors.js'

export const CARD_TYPES = ['project', 'requirement', 'bug', 'task', 'acceptance'] as const
export type CardType = (typeof CARD_TYPES)[number]
export type ReviewKind = 'knowledge_change'

export interface Card {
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

export interface CreateCardInput {
  readonly projectId: string
  readonly type: Exclude<CardType, 'project'>
  readonly title: string
  readonly body?: string
  readonly acceptanceCriteria?: string
  readonly columnKey?: ColumnKey
  readonly reviewKind?: ReviewKind
  readonly sourceCardId?: string
}

export function validateCardInput(input: CreateCardInput): void {
  invariant(input.title.trim().length > 0, 'validation', 'Card title is required')
  invariant(input.title.trim().length <= 240, 'validation', 'Card title must not exceed 240 characters')
  invariant((input.body?.length ?? 0) <= 65_536, 'validation', 'Card body must not exceed 65536 characters')
  invariant(
    (input.acceptanceCriteria?.length ?? 0) <= 65_536,
    'validation',
    'Acceptance criteria must not exceed 65536 characters',
  )
}

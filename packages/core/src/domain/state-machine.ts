import type { Card } from './card.js'
import type { ColumnKey } from './column.js'
import { DomainError, invariant } from './errors.js'

const ALLOWED_TRANSITIONS: Readonly<Record<ColumnKey, readonly ColumnKey[]>> = {
  project: [],
  backlog: ['review', 'ready'],
  review: ['backlog', 'ready', 'done'],
  ready: ['backlog', 'dev'],
  dev: ['ready', 'test'],
  test: ['ready', 'dev', 'release'],
  release: ['test', 'done'],
  // 已上线卡可退回需求池，或被复审报告缺陷时复活回待开发。
  done: ['backlog', 'ready'],
  archive: ['project'],
}

export function transitionMatrix(): Readonly<Record<ColumnKey, readonly ColumnKey[]>> {
  return ALLOWED_TRANSITIONS
}

export function allowedTargets(from: ColumnKey): readonly ColumnKey[] {
  return ALLOWED_TRANSITIONS[from]
}

export function canMoveCard(card: Pick<Card, 'type' | 'columnKey'>, to: ColumnKey): boolean {
  if (card.type === 'project') return false
  return ALLOWED_TRANSITIONS[card.columnKey].includes(to)
}

export function assertCanMoveCard(card: Pick<Card, 'id' | 'type' | 'columnKey'>, to: ColumnKey): void {
  invariant(card.type !== 'project', 'invalid_transition', 'Project cards cannot leave the project column', {
    cardId: card.id,
  })
  if (!canMoveCard(card, to)) {
    throw new DomainError(
      'invalid_transition',
      `Cannot move card from ${card.columnKey} to ${to}`,
      { cardId: card.id, from: card.columnKey, to },
    )
  }
}

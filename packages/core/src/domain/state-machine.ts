import type { Card } from './card.js'
import type { ColumnKey } from './column.js'
import { DomainError, invariant } from './errors.js'

/**
 * 待审阅列的出口只经审批动作（`WorkflowEngine.approve` / `reject`）：
 * `review → ready` 与 `review → done` 携带必做的副作用（知识提案落盘、文档 hash 与批注校验、
 * 需求拆卡触发），任何拖拽或直连迁移跳过它们都会留下「状态已终态、副作用未发生」。
 * 因此对外矩阵不暴露这两个出口，只有审批动作能带着 `approvalExit` 走。
 */
const APPROVAL_EXITS: Readonly<Record<ColumnKey, readonly ColumnKey[]>> = {
  project: [],
  backlog: [],
  review: ['ready', 'done'],
  ready: [],
  dev: [],
  test: [],
  release: [],
  done: [],
  archive: [],
}

/** 对外（看板快照、直连 transitions、拖拽）暴露的迁移表。 */
const PUBLIC_TRANSITIONS: Readonly<Record<ColumnKey, readonly ColumnKey[]>> = {
  project: [],
  backlog: ['review', 'ready'],
  review: ['backlog'],
  ready: ['backlog', 'dev'],
  dev: ['ready', 'test'],
  test: ['ready', 'dev', 'release'],
  release: ['test', 'done'],
  // 已上线卡可退回需求池，或被复审报告缺陷时复活回待开发。
  done: ['backlog', 'ready'],
  archive: ['project'],
}

export function transitionMatrix(): Readonly<Record<ColumnKey, readonly ColumnKey[]>> {
  return PUBLIC_TRANSITIONS
}

export function allowedTargets(from: ColumnKey): readonly ColumnKey[] {
  return PUBLIC_TRANSITIONS[from]
}

export function canMoveCard(card: Pick<Card, 'type' | 'columnKey'>, to: ColumnKey): boolean {
  if (card.type === 'project') return false
  return PUBLIC_TRANSITIONS[card.columnKey].includes(to)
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

/** 该迁移是否属于「只能由审批动作执行」的待审阅出口。 */
export function isApprovalExit(card: Pick<Card, 'type' | 'columnKey'>, to: ColumnKey): boolean {
  if (card.type === 'project') return false
  return APPROVAL_EXITS[card.columnKey].includes(to)
}

/**
 * 审批动作专用的迁移校验：只接受待审阅列到 `ready` / `done` 的两个出口，
 * 其余目标仍按对外矩阵判定。职责分离后，`CardService.move` 的普通调用路径
 * 无论如何都到不了这两个出口。
 */
export function assertCanMoveCardByApproval(card: Pick<Card, 'id' | 'type' | 'columnKey'>, to: ColumnKey): void {
  invariant(
    isApprovalExit(card, to),
    'invalid_transition',
    `Approval cannot move card from ${card.columnKey} to ${to}`,
    { cardId: card.id, from: card.columnKey, to },
  )
}

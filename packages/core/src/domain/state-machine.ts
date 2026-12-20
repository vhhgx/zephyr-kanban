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

type MoveSource = Pick<Card, 'type' | 'columnKey'> & Partial<Pick<Card, 'mode' | 'projectId'>>

const WORK_TRANSITIONS: Readonly<Record<ColumnKey, readonly ColumnKey[]>> = {
  project: [], backlog: ['review'], review: ['backlog'], ready: ['dev'],
  dev: ['ready', 'test'], test: ['dev', 'release'], release: ['test', 'done'], done: ['dev'], archive: [],
}

// Project review creates a top-level bug linked directly to its project card.
// Ordinary bugs and regressions filed against another card keep the normal flow.
export function canRecheckFinding(card: Card, source?: Card | null): boolean {
  return card.type === 'bug' && card.mode !== 'work' && !!card.projectId
    && (!card.phase || (card.columnKey === 'dev' && card.canRecheckBlocked === true && card.phase === 'blocked'))
    && !card.parentCardId && !card.archivedAt && (card.columnKey === 'ready' || card.columnKey === 'dev')
    && source?.type === 'project' && source.id === card.sourceCardId && source.projectId === card.projectId
    && !source.archivedAt
}

export function canMoveCard(card: MoveSource, to: ColumnKey): boolean {
  if (card.type === 'project') return false
  if (card.mode === 'work') {
    if (card.type === 'memo') return false
    if (card.type === 'requirement' && to === 'ready') return false
    return WORK_TRANSITIONS[card.columnKey].includes(to)
  }
  if (card.projectId === null) {
    // Standalone requirements can be implemented outside a registered project.
    // They never start an Agent or enter project release and version workflows.
    if (card.columnKey === 'test') return card.type === 'requirement' && to === 'backlog'
    if (to === 'test') return card.type === 'requirement' && ['backlog', 'ready'].includes(card.columnKey)
    if (to !== 'backlog' && to !== 'ready') return false
  }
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
export function isApprovalExit(card: MoveSource, to: ColumnKey): boolean {
  if (card.type === 'project') return false
  if (card.mode === 'work') return card.type === 'requirement' && card.columnKey === 'review' && to === 'dev'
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

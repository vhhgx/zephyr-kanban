import type { ColumnKey } from '@zephyr-kanban/core'

/**
 * 卡片级投放目标是否接受这次拖拽。
 *
 * 同列一律接受——拖到同列某张卡上表示「插到它前面」，用于列内精确排序。
 * 跨列必须确认**被拖拽的那张卡**可以进入本列；这里不能拿目标卡自己的
 * 「可移动到的列」来判断（那是目标卡的能力，与拖拽源无关，且永远不会包含
 * 它自己所在的列，导致跨列投放恒被拒绝、只能落到列尾）。
 */
export function canAcceptCardDrop(args: {
  readonly sourceKind: unknown
  readonly sourceCardId: unknown
  readonly sourceColumnKey: unknown
  readonly targetCardId: string
  readonly targetColumnKey: ColumnKey
  readonly isTransitionAllowed: (cardId: string, target: ColumnKey) => boolean
}): boolean {
  if (args.sourceKind !== 'zephyr-card') return false
  if (typeof args.sourceCardId !== 'string' || args.sourceCardId.length === 0) return false
  if (args.sourceCardId === args.targetCardId) return false
  if (args.sourceColumnKey === args.targetColumnKey) return true
  return args.isTransitionAllowed(args.sourceCardId, args.targetColumnKey)
}

/**
 * 拖到版本容器卡（type = 'version'）上的投放规则：这不是移动，而是把源卡归入该版本
 * （走 update 写 versionCardId）。项目卡与版本卡既不能当来源，也不能再归入另一个容器；
 * 异项目的卡片同样拒绝（版本按项目走，服务端同项目约束在此前置）。
 *
 * 已在待发布列的卡直接归入；其它列的卡要求「能合法进入待发布列」——
 * 由调用方传入 isTransitionAllowed 判断，通过则一次完成「移动 + 归入」，
 * 不通过则拒绝。这样省掉先拖到列再拖进容器的两步，但不放开流转闸门。
 */
export function canAcceptVersionDrop(args: {
  readonly sourceKind: unknown
  readonly sourceCardId: unknown
  readonly sourceCardType: unknown
  readonly sourceColumnKey: unknown
  readonly sourceProjectId: unknown
  readonly targetProjectId: string
  readonly targetCardId: string
  readonly isTransitionAllowed?: ((cardId: string, target: ColumnKey) => boolean) | undefined
}): boolean {
  if (args.sourceKind !== 'zephyr-card') return false
  if (typeof args.sourceCardId !== 'string' || args.sourceCardId.length === 0) return false
  if (args.sourceCardId === args.targetCardId) return false
  if (args.sourceCardType === 'project' || args.sourceCardType === 'version') return false
  if (args.sourceProjectId !== args.targetProjectId) return false
  if (args.sourceColumnKey === 'release') return true
  return args.isTransitionAllowed?.(args.sourceCardId, 'release') === true
}

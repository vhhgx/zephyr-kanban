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

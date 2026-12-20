import { ref, type Ref } from 'vue'
import type { ColumnKey } from '@zephyr-kanban/core'
import { COLUMN_KEYS } from '@zephyr-kanban/core/domain/column'
import { canMoveCard } from '@zephyr-kanban/core/domain/state-machine'
import { columnsForMode } from '../board/presentation.ts'
import { api, type CardDetail } from '../../api/client.ts'

export interface UseCardDetailOptions {
  readonly cardId: () => string
  /** 详情落盘后同步面板侧表单与派生视图。 */
  readonly onLoaded?: (detail: CardDetail) => void
  readonly onChanged?: () => void
}

export interface CardDetailStore {
  readonly detail: Ref<CardDetail | null>
  readonly busy: Ref<boolean>
  readonly error: Ref<string | null>
  readonly tagPool: Ref<readonly string[]>
  readonly columnNames: Ref<Record<string, string>>
  readonly allowedTargets: Ref<readonly ColumnKey[]>
  /** 本卡是否已经转换过（看板上已有指向它的卡）：与后端 convertRequirementToDocument 的判据一致。 */
  readonly alreadyConverted: Ref<boolean>
  load: () => Promise<void>
  action: (operation: () => Promise<void>) => Promise<void>
}

/** 卡片详情的数据层：详情读取、忙碌/错误状态，以及操作后重载的 action 包装。 */
export function useCardDetail(options: UseCardDetailOptions): CardDetailStore {
  const detail = ref<CardDetail | null>(null)
  const busy = ref(false)
  const error = ref<string | null>(null)
  const tagPool = ref<readonly string[]>([])
  const columnNames = ref<Record<string, string>>({})
  const allowedTargets = ref<readonly ColumnKey[]>([])
  const alreadyConverted = ref(false)

  async function load(): Promise<void> {
    error.value = null
    try {
      const [next, board] = await Promise.all([api.card(options.cardId()), api.globalBoard()])
      detail.value = next
      tagPool.value = [...new Set(board.cards.flatMap(item => item.tags))]
      columnNames.value = Object.fromEntries(columnsForMode(board.columns, next.card.mode ?? 'development').map(column => [column.key, column.name]))
      // 与后端同一个状态机判据（含版本卡等按卡型才有的限制），不再只查静态列矩阵。
      allowedTargets.value = COLUMN_KEYS.filter(key => canMoveCard(next.card, key))
      // 后端 `convertRequirementToDocument` 用「看板上没有指向本卡的卡」判定已转换。
      alreadyConverted.value = board.cards.some(card => card.sourceCardId === next.card.id)
      options.onLoaded?.(next)
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '无法读取卡片'
    }
  }

  async function action(operation: () => Promise<void>): Promise<void> {
    if (busy.value) return
    busy.value = true
    error.value = null
    try {
      await operation()
      await load()
      options.onChanged?.()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '操作失败'
    } finally {
      busy.value = false
    }
  }

  return { detail, busy, error, tagPool, columnNames, allowedTargets, alreadyConverted, load, action }
}

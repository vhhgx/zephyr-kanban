import { ref, type Ref } from 'vue'
import type { ColumnKey } from '@zephyr-kanban/core'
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

  async function load(): Promise<void> {
    error.value = null
    try {
      const [next, board] = await Promise.all([api.card(options.cardId()), api.globalBoard()])
      detail.value = next
      tagPool.value = [...new Set(board.cards.flatMap(item => item.tags))]
      columnNames.value = Object.fromEntries(board.columns.map(column => [column.key, column.name]))
      allowedTargets.value = board.allowedTransitions[next.card.columnKey]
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

  return { detail, busy, error, tagPool, columnNames, allowedTargets, load, action }
}

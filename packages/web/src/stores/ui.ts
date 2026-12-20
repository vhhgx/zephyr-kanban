import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type { BoardMode, Card, ColumnKey, Project } from '@zephyr-kanban/core'

/** 移动端列选中状态的持久化键（跨刷新保留）。 */
export const MOBILE_COLUMN_KEY = 'zephyr-kanban.mobile-column'

/**
 * 纯 UI 状态：浮层 / 弹窗开关，以及那些「等用户在对话框里确认」的待办动作槽。
 * 不带任何数据请求——看板数据仍在 stores/board.ts。
 */
export const useUiStore = defineStore('ui', () => {
  function preference<T extends string>(key: string, fallback: T, alternative: T) {
    const value = ref<T>(fallback)
    try {
      if (localStorage.getItem(key) === alternative) value.value = alternative
    } catch { /* 浏览器禁用存储时保留会话内偏好 */ }
    watch(value, next => {
      try { localStorage.setItem(key, String(next)) } catch { /* 仅本次有效 */ }
    })
    return value
  }

  const boardMode = preference<BoardMode>('zephyr-kanban.board-mode', 'development', 'work')
  const density = preference('zephyr-kanban.card-density', 'standard', 'compact')
  const knowledgeOpen = ref(false)
  const documentReviewOpen = ref(false)
  const initialDocumentReviewId = ref<string | null>(null)
  const notificationView = ref<'all' | 'answer' | 'review' | null>(null)
  const archivedCardsOpen = ref(false)
  const settingsOpen = ref(false)
  const createProjectOpen = ref(false)
  const globalAgentOpen = ref(false)

  // 待确认动作：对话框的入参 + 同组动作的忙碌标记。
  const projectActionBusy = ref(false)
  const pendingDevelopmentMove = ref<{ card: Card; beforeCardId?: string } | null>(null)
  const pendingProjectReview = ref<Project | null>(null)
  const pendingToolLaunch = ref<'terminal' | 'agent' | null>(null)
  const toolProjectId = ref('')

  // 移动端：当前列 + 底部执行工具浮层。
  const mobileColumn = ref<ColumnKey>('project')
  const mobileDockOpen = ref(false)

  watch(mobileColumn, value => {
    localStorage.setItem(MOBILE_COLUMN_KEY, value)
  })

  // 看板列宽档位：与 mobileColumn 同为纯本机偏好，不落后端。
  const COLUMN_WIDTH_KEY = 'zephyr-kanban.column-width'
  const columnWidths = { sm: 260, md: 300, lg: 360 } as const
  type ColumnWidth = keyof typeof columnWidths

  function readColumnWidth(): ColumnWidth {
    try {
      const saved = localStorage.getItem(COLUMN_WIDTH_KEY)
      return saved === 'sm' || saved === 'lg' ? saved : 'md'
    } catch {
      return 'md'
    }
  }

  const columnWidth = ref<ColumnWidth>(readColumnWidth())
  const columnWidthPx = computed(() => `${columnWidths[columnWidth.value]}px`)

  watch(columnWidth, value => {
    localStorage.setItem(COLUMN_WIDTH_KEY, value)
  })

  function openDocumentReview(reviewId?: string): void {
    initialDocumentReviewId.value = reviewId ?? null
    documentReviewOpen.value = true
  }

  function closeDocumentReview(): void {
    documentReviewOpen.value = false
  }

  return {
    boardMode,
    density,
    knowledgeOpen,
    documentReviewOpen,
    initialDocumentReviewId,
    notificationView,
    archivedCardsOpen,
    settingsOpen,
    createProjectOpen,
    globalAgentOpen,
    projectActionBusy,
    pendingDevelopmentMove,
    pendingProjectReview,
    pendingToolLaunch,
    toolProjectId,
    mobileColumn,
    mobileDockOpen,
    columnWidth,
    columnWidthPx,
    openDocumentReview,
    closeDocumentReview,
  }
})

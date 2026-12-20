import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { MOBILE_COLUMN_KEY, useUiStore } from '../src/stores/ui.ts'

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

describe('useUiStore', () => {
  it('remembers the board mode and compact density separately, ignoring invalid preferences', async () => {
    localStorage.setItem('zephyr-kanban.board-mode', 'other')
    const ui = useUiStore()
    expect([ui.boardMode, ui.density]).toEqual(['development', 'standard'])
    ui.boardMode = 'work'
    ui.density = 'compact'
    await nextTick()
    setActivePinia(createPinia())
    expect([useUiStore().boardMode, useUiStore().density]).toEqual(['work', 'compact'])
  })

  it('移动端列变化时写入原键，未变化时不写', async () => {
    const ui = useUiStore()

    expect(localStorage.getItem(MOBILE_COLUMN_KEY)).toBeNull()

    ui.mobileColumn = 'dev'
    await nextTick()
    expect(localStorage.getItem(MOBILE_COLUMN_KEY)).toBe('dev')
    expect(ui.mobileColumn).toBe('dev')
  })

  it('文档审阅浮层带着初始审阅 id 打开，关闭后清空', () => {
    const ui = useUiStore()

    ui.openDocumentReview('review-1')
    expect([ui.documentReviewOpen, ui.initialDocumentReviewId]).toEqual([true, 'review-1'])

    ui.closeDocumentReview()
    expect(ui.documentReviewOpen).toBe(false)
    expect(ui.initialDocumentReviewId).toBe('review-1')

    ui.openDocumentReview()
    expect([ui.documentReviewOpen, ui.initialDocumentReviewId]).toEqual([true, null])
  })

  it('列宽默认中档，切换档位写入本机并更新像素值', async () => {
    const ui = useUiStore()

    expect([ui.columnWidth, ui.columnWidthPx]).toEqual(['md', '300px'])

    ui.columnWidth = 'lg'
    await nextTick()
    expect(localStorage.getItem('zephyr-kanban.column-width')).toBe('lg')
    expect(ui.columnWidthPx).toBe('360px')

    ui.columnWidth = 'sm'
    await nextTick()
    expect(ui.columnWidthPx).toBe('260px')
  })

  it('启动时读取已保存的列宽档位，非法值回落中档', () => {
    localStorage.setItem('zephyr-kanban.column-width', 'sm')
    expect(useUiStore().columnWidth).toBe('sm')

    setActivePinia(createPinia())
    localStorage.setItem('zephyr-kanban.column-width', 'huge')
    expect(useUiStore().columnWidth).toBe('md')
  })
})

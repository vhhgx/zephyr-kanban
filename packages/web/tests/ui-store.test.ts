import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { MOBILE_COLUMN_KEY, useUiStore } from '../src/stores/ui.ts'

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

describe('useUiStore', () => {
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
})

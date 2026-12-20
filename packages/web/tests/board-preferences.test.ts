import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Card } from '@zephyr-kanban/core'
import { api } from '../src/api/client.ts'
import { useUiStore } from '../src/stores/ui.ts'
import BoardPreferences from '../src/components/board/BoardPreferences.vue'
import IntakeDialog from '../src/components/board/IntakeDialog.vue'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})
afterEach(() => {
  vi.restoreAllMocks()
})

it('shows both choices and keeps display preferences synchronized between toolbar, settings and reload', async () => {
  const toolbar = mount(BoardPreferences)
  const settings = mount(BoardPreferences, { props: { settings: true } })
  const compact = toolbar.get('[aria-label="紧凑卡片"]')
  expect(compact.text()).toContain('紧凑')
  expect(toolbar.get('[aria-label="标准卡片"]').text()).toContain('标准')
  await compact.trigger('click')
  expect(settings.get('[aria-label="紧凑卡片"]').attributes('aria-pressed')).toBe('true')
  await settings.get('button[title=工作模式]').trigger('click')
  expect(toolbar.get('button[title=工作模式]').attributes('aria-pressed')).toBe('true')
  setActivePinia(createPinia())
  const restored = useUiStore()
  expect(restored.boardMode).toBe('work')
  expect(restored.density).toBe('compact')
  toolbar.unmount()
  settings.unmount()
})

it('fills the marketing example as an editable draft, never creates cards without saving', async () => {
  const create = vi.spyOn(api, 'createCard').mockImplementation(async (data) => ({ ...data, id: 'example' }) as Card)
  const wrapper = mount(IntakeDialog, {
    props: { mode: 'work', projects: [] },
    global: { stubs: { BaseDialog: { template: '<div><slot/></div>' }, AppSelect: true } },
  })
  const example = wrapper.get('.example button')
  await example.trigger('click')
  expect(create).not.toHaveBeenCalled()
  expect(wrapper.get('textarea').element.value.match(/^- \[ \] /gm)).toHaveLength(7)
  expect(wrapper.get('input.std-input').element.getAttribute('placeholder')).toContain('策划双十一活动')
  await wrapper.get('input.std-input').setValue('调整后的双十一计划')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(create).toHaveBeenCalledTimes(1)
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: 'work',
      type: 'requirement',
      title: '调整后的双十一计划',
      columnKey: 'backlog',
      projectId: null,
      body: expect.stringContaining('- [ ] 输出活动复盘报告'),
    }),
  )
  expect(wrapper.emitted('created')?.[0]?.[1]).toBe(false)
  wrapper.unmount()
})

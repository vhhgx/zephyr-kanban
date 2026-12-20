import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { Card, Project } from '@zephyr-kanban/core'
import { api } from '../src/api/client.ts'
import DetailAnswer from '../src/components/detail/DetailAnswer.vue'
import NotificationPanel from '../src/components/NotificationPanel.vue'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

it('accepts a choice, a choice with a note, or a free answer and never submits on selection', async () => {
  const wrapper = mount(DetailAnswer, { props: { question: '继续吗？', options: ['继续', '暂缓'], busy: false } })
  const submit = wrapper.get('button.button-primary')
  expect(submit.attributes('disabled')).toBeDefined()
  const choices = wrapper.findAll('.answer-options button')
  await choices[0]!.trigger('click')
  expect(wrapper.emitted('answer')).toBeUndefined()
  await submit.trigger('click')
  await wrapper.get('textarea').setValue('  等我确认  ')
  await choices[1]!.trigger('click')
  await submit.trigger('click')
  await choices[1]!.trigger('click')
  await submit.trigger('click')
  expect(wrapper.emitted('answer')).toEqual([['继续'], ['暂缓\n等我确认'], ['等我确认']])
  await wrapper.setProps({ busy: true })
  expect(submit.attributes('disabled')).toBeDefined()
  expect(wrapper.get('textarea').attributes('disabled')).toBeDefined()
  wrapper.unmount()
})

it('supports questions without choices and rejects whitespace', async () => {
  const wrapper = mount(DetailAnswer, { props: { question: '名称？', options: [], busy: false } })
  expect(wrapper.find('.answer-options').exists()).toBe(false)
  await wrapper.get('textarea').setValue('   ')
  expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  await wrapper.get('textarea').setValue('红色')
  await wrapper.get('button').trigger('click')
  expect(wrapper.emitted('answer')).toEqual([['红色']])
  wrapper.unmount()
})

const card = { id: 'task', type: 'task', cardNumber: 12, projectId: 'p', title: '修订正文', phase: 'awaiting_answer' } as Card
const projects = [{ id: 'p', name: '示例' } as Project]

it('counts a standalone memo once, opens it by id and excludes it from card actions', async () => {
  vi.spyOn(api, 'notifications').mockResolvedValue([])
  const note = { id: 'm', title: '旅行', createdAt: Date.now() }
  const wrapper = mount(NotificationPanel, { props: { memos: [note] }, attachTo: document.body })
  await flushPromises()
  expect(document.querySelector('.notification-count-pill')?.textContent).toBe('1')
  expect(document.querySelector('.empty-notifications')).toBeNull()
  expect(document.querySelector('.notification-item-actions')).toBeNull()
  document.querySelector<HTMLButtonElement>('li[data-kind="memo"] button')!.click()
  expect(wrapper.emitted('openMemo')).toEqual([['m']])
  expect(wrapper.emitted('open')).toBeUndefined()
  await wrapper.setProps({ reviewsOnly: true })
  expect(document.querySelector('li[data-kind="memo"]')).toBeNull()
  wrapper.unmount()
})

it('opens the pending card directly, never offering approval actions for it', async () => {
  vi.spyOn(api, 'notifications').mockResolvedValue([
    { kind: 'review', id: 'r', projectId: 'p', projectName: '示例', card: { ...card, id: 'other', phase: 'verified' } },
  ])
  const wrapper = mount(NotificationPanel, { props: { answers: [card], projects }, attachTo: document.body })
  await flushPromises()
  const row = document.querySelector('li[data-kind="answer"]')!
  expect(row.textContent).toContain('TSK-12')
  expect(row.textContent).toContain('示例')
  expect(row.querySelector('.notification-item-actions')).toBeNull()
  expect(document.querySelector('li[data-kind="review"] .success-icon')).not.toBeNull()
  document.querySelectorAll<HTMLButtonElement>('.notification-tab')[1]!.click()
  await flushPromises()
  expect(document.querySelector('li[data-kind="review"]')).toBeNull()
  row.querySelector('button')!.click()
  expect(wrapper.emitted('open')).toEqual([[card]])
  wrapper.unmount()
})

it('shows only questions in the topbar list and reflects their removal', async () => {
  const load = vi.spyOn(api, 'notifications')
  const wrapper = mount(NotificationPanel, { props: { answersOnly: true, answers: [card], projects, memos: [card] } })
  await flushPromises()
  expect(load).not.toHaveBeenCalled()
  expect(document.querySelectorAll('.notification-list li')).toHaveLength(1)
  await wrapper.setProps({ answers: [] })
  expect(document.body.textContent).toContain('当前没有待回答的卡片')
  wrapper.unmount()
})

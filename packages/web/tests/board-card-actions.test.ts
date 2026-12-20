import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { transitionMatrix } from '@zephyr-kanban/core/domain/state-machine'
import type { Card } from '@zephyr-kanban/core'
import { api, type RuntimeAdapter } from '../src/api/client.ts'
import BoardCardActions from '../src/components/detail/BoardCardActions.vue'
import { boardAnalysisOptions, invalidateRuntime } from '../src/runtime-cache.ts'
import { useBoardStore } from '../src/stores/board.ts'

const adapter = (type: string, permission: string, available = true): RuntimeAdapter => ({
  type,
  available,
  permissionModes: [permission],
  defaultPermissionMode: permission,
  silentModes: null,
  version: null,
})
const adapters = [adapter('codex', 'read-only'), adapter('kimi', 'auto'), adapter('claude', 'read-only', false)]
afterEach(() => {
  vi.restoreAllMocks()
  invalidateRuntime()
})

it('offers external delivery only for an independent unassigned requirement', async () => {
  setActivePinia(createPinia())
  const card = {
    id: 'req',
    projectId: null,
    mode: 'development',
    type: 'requirement',
    columnKey: 'backlog',
    body: '',
  } as Card
  const wrapper = mount(BoardCardActions, {
    props: { card, projects: [], busy: false, canSetScope: false, canAssign: true },
  })
  const action = (name: string) => wrapper.findAll('button').find((b) => b.text().includes(name))!
  await action('提交待测试').trigger('click')
  expect(wrapper.emitted('move')).toEqual([['test']])
  await wrapper.setProps({ card: { ...card, columnKey: 'test' }, canAssign: false })
  expect(wrapper.text()).toContain('等待人工验收')
  expect(wrapper.emitted('archive')).toBeUndefined()
  await action('退回需求池').trigger('click')
  expect(wrapper.emitted('move')).toEqual([['test'], ['backlog']])
  await wrapper.setProps({ card: { ...card, projectId: 'shop' }, canAssign: true })
  expect(wrapper.text()).not.toContain('提交待测试')
  wrapper.unmount()
})

it('asks for an explicit read-only assistant before sending a finding to a different provider', async () => {
  vi.spyOn(api, 'runtime').mockResolvedValue({ defaultAdapter: 'kimi', adapters })
  setActivePinia(createPinia())
  const store = useBoardStore()
  const source = { id: 'review', type: 'project', projectId: 'shop' } as Card
  const card = {
    id: 'bug',
    projectId: source.projectId,
    sourceCardId: source.id,
    type: 'bug',
    columnKey: 'ready',
    body: '',
  } as Card
  store.board = {
    cards: [source, card],
    cardActivity: {},
    projects: [],
    columns: [],
    revision: 0,
    allowedTransitions: transitionMatrix(),
  }
  const wrapper = mount(BoardCardActions, {
    props: { card, projects: [], busy: false, canSetScope: false, canAssign: false },
  })
  await flushPromises()
  const select = wrapper.get('select[aria-label=只读分析助手]')
  expect(select.findAll('option').map((o) => o.element.value)).toEqual(['', 'codex'])
  const button = wrapper.get('button')
  expect(button.element.disabled).toBe(true)
  expect(wrapper.text()).toContain('无法执行只读分析')
  await select.setValue('codex')
  expect(button.element.disabled).toBe(false)
  expect(wrapper.text()).not.toContain('无法执行只读分析')
  await button.trigger('click')
  expect(wrapper.emitted('analyze')).toEqual([['recheck', 'codex']])
  wrapper.unmount()
})

it('respects the server capability flag, local availability and the configured default assistant', () => {
  expect(boardAnalysisOptions({ defaultAdapter: 'codex', adapters })).toEqual({ types: ['codex'], preferred: 'codex' })
  expect(
    boardAnalysisOptions({ defaultAdapter: 'codex', adapters: [{ ...adapters[0]!, supportsBoardAnalysis: false }] }),
  ).toEqual({ types: [], preferred: '' })
  expect(
    boardAnalysisOptions({
      defaultAdapter: 'custom',
      adapters: [{ ...adapter('custom', 'inspect'), supportsBoardAnalysis: true }],
    }),
  ).toEqual({ types: ['custom'], preferred: 'custom' })
})

async function mountGroupRecheck() {
  const { default: ReviewRecheckDialog } = await import('../src/components/board/ReviewRecheckDialog.vue')
  vi.spyOn(api, 'runtime').mockResolvedValue({ defaultAdapter: 'kimi', adapters })
  setActivePinia(createPinia())
  const store = useBoardStore()
  const source = { id: 'source', projectId: 'shop', type: 'project' } as Card
  const cards = ['a', 'b', 'c', 'd'].map((id, i) => ({
    id, cardNumber: i + 1, type: 'bug', projectId: 'shop', sourceCardId: source.id, columnKey: 'ready', updatedAt: 1,
  } as Card))
  store.board = {
    cards: [source, ...cards], projects: [], columns: [], revision: 0, allowedTransitions: transitionMatrix(),
    cardActivity: {},
  }
  const wrapper = mount(ReviewRecheckDialog, {
    global: { stubs: { BaseDialog: { template: '<div><slot/><slot name="actions"/></div>' } } },
  })
  await wrapper.vm.open(cards)
  await flushPromises()
  const analyze = vi.spyOn(store, 'analyzeCard')
  return { store, wrapper, cards, analyze }
}

it('rechecks selected findings in order, skips moved cards and continues after individual failures', async () => {
  const { store, wrapper, cards, analyze } = await mountGroupRecheck()
  let finish!: () => void
  analyze.mockImplementationOnce(card => new Promise(resolve => {
    finish = () => resolve({ card: { ...card, columnKey: 'test' }, message: '已送测' })
  })).mockRejectedValueOnce(new Error('助手不可用')).mockResolvedValueOnce({ card: cards[3]!, message: '问题仍存在' })
  const start = wrapper.get<HTMLButtonElement>('.button-primary')
  expect(start.element.disabled).toBe(true)
  await wrapper.get('select').setValue('codex')
  await start.trigger('click')
  expect(analyze).toHaveBeenCalledTimes(1)
  store.board = { ...store.board!, cards: store.board!.cards.map(c => c.id === 'b' ? { ...c, columnKey: 'dev' } : c) }
  finish()
  await flushPromises()
  expect(analyze.mock.calls.map(([card, action, adapter]) => [card.id, action, adapter])).toEqual([
    ['a', 'recheck', 'codex'], ['c', 'recheck', 'codex'], ['d', 'recheck', 'codex'],
  ])
  expect(wrapper.findAll('.status').map(item => item.text())).toEqual(['已送测', '状态已变化', '助手不可用', '问题仍存在'])
  wrapper.unmount()
})

it('excludes busy and deselected issues and allows cancelling remaining checks while the active one finishes', async () => {
  const { store, wrapper, analyze } = await mountGroupRecheck()
  store.analyzing.set('a', 'recheck')
  await wrapper.get('select').setValue('codex')
  const boxes = wrapper.findAll<HTMLInputElement>('.issues input')
  expect(boxes[0]!.element.disabled).toBe(true)
  await boxes[1]!.setValue(false)
  let finish!: () => void
  analyze.mockImplementationOnce(card => new Promise(resolve => {
    finish = () => resolve({ card, message: '问题仍存在' })
  }))
  expect(wrapper.get('.button-primary').text()).toContain('2 项')
  await wrapper.get('.button-primary').trigger('click')
  await wrapper.get('.button-secondary').trigger('click')
  finish()
  await flushPromises()
  expect(analyze.mock.calls.map(([card]) => card.id)).toEqual(['c'])
  expect(wrapper.text()).toContain('已取消')
  wrapper.unmount()
})

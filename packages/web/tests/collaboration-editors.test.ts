import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { defaults, type Card } from '@zephyr-kanban/core'
import CollaborationSettings from '../src/components/collaboration/CollaborationSettings.vue'
import CollaborationPrompts from '../src/components/collaboration/CollaborationPrompts.vue'
import { request } from '../src/api/client.ts'

vi.mock('../src/api/client.ts', () => ({ request: vi.fn() }))
afterEach(() => vi.restoreAllMocks())

it('keeps limits and file rules in the same draft and exposes only allowed sections for a card', async () => {
  const cfg = reactive({ ...structuredClone(defaults), poolSize: 2 })
  const panel = mount(CollaborationSettings, { props: {
    scope: '项目', modelValue: cfg, card: { id: 'task', type: 'task', cardNumber: 5 } as Card,
    adapters: [], slots: [], cards: [], dirty: true, busy: false, notice: '', canLeave: () => true,
  } })
  const choose = (title: string) => panel.findAll('.cc-choices button').find(el => el.text().includes(title))!.trigger('click')
  await choose('工作树与并行')
  await panel.get('input[type=number]').setValue('4')
  expect(panel.get('[role=status]').text()).toContain('不能超过')
  expect(panel.get('.cc-save').attributes('disabled')).toBeDefined()
  await panel.get('input[type=number]').setValue('1')
  await choose('文件规则')
  await panel.get('textarea').setValue('a.ts\n  b.ts\n')
  expect(cfg.sensitive).toEqual(['a.ts','b.ts'])
  expect(cfg.poolSize).toBe(1)
  expect(panel.get('textarea').element.value).toContain('  b.ts\n')
  await panel.setProps({ scope: '卡片' })
  expect(panel.findAll('.cc-choices button').map(el => el.text())).toEqual(['执行策略','角色与模型'])
  expect(panel.find('[aria-label="子 Agent 自检"]').exists()).toBe(false)
  await panel.get('[aria-label="单卡文件上限"]').setValue('24')
  expect(cfg.maxFiles).toBe(24)
  panel.unmount()
})

it('validates template variables, protects drafts and saves to the displayed scope', async () => {
  const body = '{{card.title}}\n{{acceptance}}\n{{context}}'
  vi.mocked(request).mockResolvedValue({ current: { body, version: 0 }, versions: [] })
  const panel = mount(CollaborationPrompts, { props: {
    project: 'project-1', initialId: '', cards: [], templates: ['solo.execute', 'worker.backend'],
  } })
  await flushPromises()
  const area = panel.get('textarea')
  await area.setValue(body.replace('{{context}}',''))
  expect(panel.get('.cc-save').attributes('disabled')).toBeDefined()
  vi.spyOn(window, 'confirm').mockReturnValue(false)
  await panel.get('[title="worker.backend"]').trigger('click')
  expect(panel.get('code').text()).toBe('solo.execute')
  await panel.get('[title="插入 {{context}}"]').trigger('click')
  expect(area.element.value).toBe(body)
  await area.setValue('新要求\n' + body)
  await panel.get('.cc-save').trigger('click')
  await flushPromises()
  expect(request).toHaveBeenCalledWith('/api/v1/collaboration/templates/solo.execute?project=project-1', {
    method: 'PUT', body: JSON.stringify({ body: '新要求\n' + body }),
  })
  panel.unmount()
})

it('edits project policies in the shared draft and does not change other settings', async () => {
  const cfg = reactive(structuredClone(defaults))
  const panel = mount(CollaborationSettings, { props: {
    scope: '项目', modelValue: cfg, card: undefined, adapters: [], slots: [], cards: [], dirty: false, busy: false,
    notice: '', canLeave: () => true,
  } })
  await panel.findAll('.cc-choices button').find(el => el.text().includes('批次与验收'))!.trigger('click')
  await panel.get('[aria-label="单项暂停后"]').setValue('pause')
  await panel.get('[aria-label="回归测试范围"]').setValue('named')
  expect(cfg.testScope).toBe('named')
  await panel.get('[aria-label="回归测试范围"]').setValue('ask')
  await panel.findAll('.workflow-policies nav button')[2]!.trigger('click')
  await panel.get('[aria-label="并发验收上限"]').setValue(0)
  expect(panel.get('.policy-error').text()).toContain('1 到 32')
  await panel.get('[aria-label="最低可用内存（MB）"]').setValue('0')
  expect(cfg).toEqual({ ...defaults, batchFailure:'pause', testScope:'ask', minMemoryMB:0 })
  panel.unmount()
})

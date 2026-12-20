import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Card, Project } from '@zephyr-kanban/core'
import { api, type RuntimeAdapter } from '../src/api/client.ts'
import AppSelect from '../src/components/AppSelect.vue'
import ExecutionLaunchDialog from '../src/components/ExecutionLaunchDialog.vue'
import { invalidateRuntime, invalidateSettings } from '../src/runtime-cache.ts'

const adapter = (type: string, modes: string[]): RuntimeAdapter => ({
  type, permissionModes: modes, defaultPermissionMode: modes[0]!, silentModes: null, available: true, version: '1',
})
const codex = adapter('codex', ['workspace-write', 'read-only'])
const claude = adapter('claude', ['acceptEdits', 'default'])
const card = { id: 'bug', title: 'Issue', type: 'bug', cardNumber: 21, gitBranch: null, sessionAdapterType: 'codex' } as Card

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(api, 'runtime').mockResolvedValue({ defaultAdapter: 'codex', adapters: [codex, claude] })
  vi.spyOn(api, 'settings').mockResolvedValue({ gitGuideDismissed: false, gitSplitGranularity: 'feature' } as Awaited<ReturnType<typeof api.settings>>)
  vi.spyOn(api, 'gitInfo').mockResolvedValue({ isRepo: true, currentBranch: 'local-dev', defaultBase: 'main' })
})
afterEach(() => {
  invalidateRuntime()
  invalidateSettings()
  vi.restoreAllMocks()
  localStorage.clear()
})

async function open(target = card, findings?: Card[]) {
  const wrapper = mount(ExecutionLaunchDialog, {
    props: { card: target, ...(findings ? { findings } : {}), project: { id: 'project', name: 'Example' } as Project },
    global: { stubs: { BaseDialog: { template: '<div><slot/><slot name="actions"/></div>' } } },
  })
  await flushPromises()
  return wrapper
}

it('uses the current branch before the first commit instead of requesting a worktree', async () => {
  vi.mocked(api.gitInfo).mockResolvedValue({ isRepo: true, unborn: true, currentBranch: 'main', defaultBase: null })
  const wrapper = await open()
  expect(wrapper.text()).toContain('首次提交')
  expect(wrapper.find('.git-branch-field').exists()).toBe(false)
  await wrapper.get('.button-primary').trigger('click')
  expect(wrapper.emitted('confirm')?.[0]?.[0]).toMatchObject({ gitIsolation: 'none' })
  wrapper.unmount()
})

it('explicitly requests the current branch and remembers only confirmed agent and permission selections', async () => {
  const first = await open()
  const selects = first.findAllComponents(AppSelect)
  selects[0]!.vm.$emit('update:modelValue', 'claude')
  await flushPromises()
  selects[1]!.vm.$emit('update:modelValue', 'default')
  await first.get('[aria-label="Git 隔离"] button').trigger('click')
  expect(first.find('.git-branch-field').exists()).toBe(false)
  expect(first.find('.git-guide-note').exists()).toBe(false)
  await first.get('.button-primary').trigger('click')
  expect(first.emitted('confirm')?.[0]?.[0]).toEqual({ gitIsolation: 'none', adapterType: 'claude', permissionMode: 'default' })
  first.unmount()

  const next = await open()
  const restored = next.findAllComponents(AppSelect)
  expect(restored.map(select => select.props('modelValue'))).toEqual(['claude', 'default'])
  expect(next.find('.git-branch-field').exists()).toBe(true)
  restored[0]!.vm.$emit('update:modelValue', 'codex')
  await next.get('.button-secondary').trigger('click')
  next.unmount()
  const reopened = await open()
  await reopened.get('.button-primary').trigger('click')
  expect(reopened.emitted('confirm')?.[0]?.[0]).toMatchObject({
    gitIsolation: 'worktree', gitBranch: 'feat/ZK-21-issue', adapterType: 'claude', permissionMode: 'default',
  })
  reopened.unmount()
})

it('falls back if the saved agent or permission is unavailable and preserves existing bindings', async () => {
  const first = await open()
  first.findAllComponents(AppSelect)[0]!.vm.$emit('update:modelValue', 'claude')
  await flushPromises()
  await first.get('.button-primary').trigger('click')
  first.unmount()
  invalidateRuntime()
  vi.mocked(api.runtime).mockResolvedValue({ defaultAdapter: 'codex', adapters: [codex, adapter('claude', ['default'])] })
  const next = await open()
  expect(next.findAllComponents(AppSelect).map(select => select.props('modelValue'))).toEqual(['claude', 'default'])
  next.unmount()
  invalidateRuntime()
  vi.mocked(api.runtime).mockResolvedValue({ defaultAdapter: 'codex', adapters: [codex, { ...claude, available: false }] })
  const bound = await open({ ...card, gitBranch: 'existing' })
  expect(bound.find('[aria-label="Git 隔离"]').exists()).toBe(false)
  await bound.get('.button-primary').trigger('click')
  expect(bound.emitted('confirm')?.[0]?.[0]).toEqual({ adapterType: 'codex', permissionMode: 'workspace-write' })
  bound.unmount()
})

it('selects compatible findings only, shares the last agent and sends the confirmed current branch', async () => {
  localStorage.setItem('zephyr-kanban.development-agent', JSON.stringify({ adapterType: 'claude', permissionMode: 'default' }))
  const first = { ...card, updatedAt: 42, priority: 'high' as const }
  const wrapper = await open(first, [first, { ...first, id: 'second' }, { ...first, id: 'bound', gitBranch: 'existing' },
    { ...first, id: 'other', repoScope: ['other'] }])
  expect(wrapper.findAll('input:checked')).toHaveLength(2)
  expect(wrapper.findAll('input:disabled')).toHaveLength(2)
  expect(wrapper.text()).toContain('已绑定 existing')
  expect(wrapper.get('[role=radio][aria-checked=true]').text()).toContain('整批隔离')
  await wrapper.findAll('.batch-selection header button')[1]!.trigger('click')
  expect(wrapper.get('.button-primary').attributes('disabled')).toBeDefined()
  await wrapper.get('.batch-issues input').setValue(true)
  await wrapper.get('[role=radio]').trigger('click')
  await wrapper.get('.button-primary').trigger('click')
  expect(wrapper.emitted('confirm')).toBeUndefined()
  expect(wrapper.emitted('batch')?.[0]?.[0]).toEqual({
    members: [{ id: first.id, updatedAt: 42 }], mode: 'direct', currentBranch: 'local-dev',
    adapterType: 'claude', permissionMode: 'default',
  })
  wrapper.unmount()
})

it('shows the local review base and lets an isolated batch use the default branch instead', async () => {
  const first = { ...card, updatedAt: 42, priority: 'high' as const }
  const wrapper = await open(first, [first])
  expect(wrapper.text()).toContain('不包含本地未提交的修改')
  await wrapper.get('.button-primary').trigger('click')
  expect(wrapper.emitted('batch')?.[0]?.[0]).toMatchObject({ mode: 'shared', gitBase: 'local-dev' })
  const base = wrapper.findAllComponents(AppSelect).find(select => select.props('ariaLabel') === '修复基线及合并目标')!
  base.vm.$emit('update:modelValue', 'main')
  await wrapper.get('.button-primary').trigger('click')
  expect(wrapper.emitted('batch')?.[1]?.[0]).toMatchObject({ mode: 'shared', gitBase: 'main' })
  wrapper.unmount()
})

it('retains untouched child tasks and only offers an exact review start when all selected revisions agree', async () => {
  const review = { head: 'a'.repeat(40), branch:'topic', dirty: false }
  const first = { ...card, updatedAt:42, priority:'high' as const, reviewFixCheck:{ subtaskCount:1, review } }
  const second = { ...first, id:'second', reviewFixCheck:{ subtaskCount:0, review:{ ...review, head:'b'.repeat(40) } } }
  const wrapper = await open(first, [first, second, { ...first,id:'bound',reviewFixCheck:{ subtaskCount:1,reason:'子卡 #5 有独立状态' } }])
  expect(wrapper.text()).toContain('所选问题的审查版本不同')
  expect(wrapper.text()).toContain('保留 1 个子任务')
  expect(wrapper.findAll('.batch-selection input:disabled')).toHaveLength(1)
  expect(wrapper.find('select[aria-label="修复起点"]').exists()).toBe(false)
  await wrapper.findAll('.batch-issues input')[1]!.setValue(false)
  await wrapper.get('select[aria-label="修复起点"]').setValue('review')
  await wrapper.get('.button-primary').trigger('click')
  expect(wrapper.emitted('batch')?.[0]?.[0]).toMatchObject({ mode: 'shared', gitBase:'local-dev', startFrom:'review' })
  wrapper.unmount()
})

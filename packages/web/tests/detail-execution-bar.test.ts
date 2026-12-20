import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { Execution } from '@zephyr-kanban/core'
import DetailExecutionBar from '../src/components/detail/DetailExecutionBar.vue'

const execution = {
  id: 'step-one', status: 'running', adapterType: 'codex', runRole: 'worker', startedAt: 1000,
} as Execution
const props = { execution, output: 'diagnostic output', stopping: false, analysis: undefined, progress: { completed: 0, total: 1 } }

afterEach(() => vi.useRealTimers())

it('shows a worker as running, without warnings, planning guesses or an open log', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(13000)
  const bar = mount(DetailExecutionBar, { props })
  expect(bar.get('[role=status]').text()).toBe('执行中')
  expect(bar.find('[role=alert]').exists()).toBe(false)
  expect(bar.text()).toContain('Codex · 子 Agent')
  expect(bar.text()).not.toMatch(/拆解中|diagnostic output/)
  expect(bar.text()).toContain('12s')
  await vi.advanceTimersByTimeAsync(50000)
  expect(bar.text()).toContain('1m 2s')
  const logs = bar.get('[aria-label="实时日志"]')
  await logs.trigger('click')
  expect(bar.get('pre').text()).toBe('diagnostic output')
  await bar.setProps({ output: 'new output' })
  expect(bar.get('pre').text()).toBe('new output')
  await logs.trigger('click')
  expect(bar.find('pre').exists()).toBe(false)
  await bar.get('.group-link').trigger('click')
  expect(bar.emitted('openGroup')).toHaveLength(1)
  await bar.get('.stop').trigger('click')
  expect(bar.emitted('stop')).toHaveLength(1)
  bar.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps queue and analysis states distinct from previous groups and disables repeated stops', async () => {
  const bar = mount(DetailExecutionBar, { props: { ...props, execution: { ...execution, status: 'pending' }, progress: null } })
  expect(bar.text()).toContain('排队中')
  expect(bar.find('.execution-time').exists()).toBe(false)
  expect(bar.find('.group-link').exists()).toBe(false)
  await bar.setProps({ execution: null, analysis: 'recheck', stopping: true })
  expect(bar.text()).toContain('只读复查中')
  expect(bar.get('.stop').attributes('disabled')).toBeDefined()
  bar.unmount()
})

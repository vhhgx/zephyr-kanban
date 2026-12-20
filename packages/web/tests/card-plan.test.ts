import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import DetailPlanApproval from '../src/components/detail/DetailPlanApproval.vue'
import type { PendingPlan } from '../src/api/client.ts'

const plan: PendingPlan = {
  mode: 'Lead',
  since: 123,
  steps: [{ key: 'a', role: 'backend', adapter: 'example', instruction: '检查路径', scope: ['config.ts'], dependsOn: [] }],
  branch: 'fix/permission',
  workspace: '工作树',
}

it('shows the target in the card, edits a copy of the plan and disables approval for invalid edits', async () => {
  const wrapper = mount(DetailPlanApproval, { props: { plan, reason: '敏感路径', busy: false } })
  expect(wrapper.text()).toContain('fix/permission')
  expect(wrapper.text()).toContain('config.ts')
  await wrapper.get('textarea').setValue('')
  expect(wrapper.get('.button-primary').attributes('disabled')).toBeDefined()
  await wrapper.get('textarea').setValue('改为校验新路径')
  expect(plan.steps[0]!.instruction).toBe('检查路径')
  expect(wrapper.text()).not.toContain('改为 Solo')
  await wrapper.get('.button-primary').trigger('click')
  expect(wrapper.emitted('decide')).toEqual([[{ action: 'approve', steps: [{ ...plan.steps[0], instruction: '改为校验新路径' }] }]])
  wrapper.unmount()
})

it('requires feedback to reject and never offers approval without a readable plan', async () => {
  const wrapper = mount(DetailPlanApproval, { props: { plan, reason: '敏感路径', busy: false } })
  await wrapper.findAll('button').find(button => button.text() === '驳回')!.trigger('click')
  expect(wrapper.get('.reject').attributes('disabled')).toBeDefined()
  await wrapper.get('[aria-label="驳回意见"]').setValue('  请补充测试  ')
  await wrapper.get('.reject').trigger('click')
  expect(wrapper.emitted('decide')).toEqual([[{ action: 'reject', text: '请补充测试' }]])
  await wrapper.setProps({ plan: null })
  expect(wrapper.find('.button-primary').exists()).toBe(false)
  expect(wrapper.text()).toContain('刷新计划')
  wrapper.unmount()
})

it('marks the exact sensitive file in the approved scope', () => {
  const wrapper = mount(DetailPlanApproval, { props: {
    plan: { ...plan, sensitiveFiles: ['config.ts'], extraFiles: ['config.ts'] }, reason: '按风险审批 · 敏感路径', busy: false,
  } })
  expect(wrapper.get('.plan-files .sensitive').element.previousElementSibling?.textContent).toBe('config.ts')
  expect(wrapper.get('.plan-files').text()).toContain('新增范围')
  wrapper.unmount()
})

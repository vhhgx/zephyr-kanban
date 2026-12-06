import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@zephyr-kanban/core'
import ProjectReviewDialog from '../src/components/ProjectReviewDialog.vue'
import AppSelect from '../src/components/AppSelect.vue'
import { findAny, getAny, textAny } from './support/dom.ts'
import { mountProbed } from './support/mount.ts'

vi.mock('../src/api/client.ts', () => ({
  api: {
    runtime: vi.fn().mockResolvedValue({
      defaultAdapter: 'codex',
      adapters: [
        { type: 'claude', available: true, version: '2.1.0', permissionModes: ['default', 'acceptEdits'], defaultPermissionMode: 'acceptEdits' },
        { type: 'codex', available: true, version: '0.144.1', permissionModes: ['read-only', 'workspace-write'], defaultPermissionMode: 'workspace-write' },
      ],
    }),
  },
}))

const project: Project = {
  id: 'project-1',
  name: 'Atlas',
  path: '/workspace/atlas',
  knowledgeDirectory: '/workspace/atlas/.zephyr/knowledge',
  status: 'active',
  devBranch: null,
  revision: 0,
  createdAt: 1,
  updatedAt: 1,
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 弹窗正文由 Ark 传送到 document.body（见 support/dom.ts）；事件断言走 support/mount.ts。 */
function mountReview(props: Record<string, unknown> = {}) {
  return mountProbed(ProjectReviewDialog, { props: { project, ...props }, events: ['confirm', 'close'] })
}

describe('ProjectReviewDialog', () => {
  it('emits the chosen adapter, permission mode and structured review scope', async () => {
    const wrapper = mountReview()
    await flushPromises()

    const selects = wrapper.findAllComponents(AppSelect)
    await selects[0]!.vm.$emit('update:modelValue', 'claude')
    await flushPromises()
    await selects[1]!.vm.$emit('update:modelValue', 'acceptEdits')
    await findAny(wrapper, 'input[value="dependencies"]').setValue(false)
    await getAny(wrapper, 'button.button-primary').trigger('click')

    expect(wrapper.emitted('confirm')?.[0]?.[0]).toEqual({
      adapterType: 'claude',
      permissionMode: 'acceptEdits',
      reviewScope: ['architecture', 'bugs', 'tests'],
    })
  })

  it('keeps the dialog open and preserves options while an async review can be retried', async () => {
    let resolveReview: (() => void) | undefined
    const startReview = vi.fn(() => new Promise<void>(resolve => { resolveReview = resolve }))
    const wrapper = mountReview({ startReview })
    await flushPromises()

    await wrapper.findAllComponents(AppSelect)[0]!.vm.$emit('update:modelValue', 'claude')
    await flushPromises()
    await getAny(wrapper, 'button.button-primary').trigger('click')
    await flushPromises()

    expect(startReview).toHaveBeenCalledOnce()
    expect(findAny(wrapper, '.project-review-dialog').exists()).toBe(true)
    expect(getAny(wrapper, 'button.button-primary').text()).toContain('正在启动审查')
    expect((getAny(wrapper, 'button.button-primary').element as HTMLButtonElement).disabled).toBe(true)

    resolveReview?.()
    await flushPromises()
    expect(findAny(wrapper, '.project-review-dialog').exists()).toBe(true)
  })

  it('keeps the dialog and displays an error when async review rejects', async () => {
    const startReview = vi.fn().mockRejectedValue(new Error('Agent unavailable'))
    const wrapper = mountReview({ startReview })
    await flushPromises()
    await getAny(wrapper, 'button.button-primary').trigger('click')
    await flushPromises()

    expect(findAny(wrapper, '.project-review-dialog').exists()).toBe(true)
    expect(textAny(wrapper)).toContain('Agent unavailable')
    expect((getAny(wrapper, 'button.button-primary').element as HTMLButtonElement).disabled).toBe(false)
  })
})

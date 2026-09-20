import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ProjectReviewDialog from '../src/components/ProjectReviewDialog.vue'
import AppSelect from '../src/components/AppSelect.vue'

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

afterEach(() => {
  document.body.innerHTML = ''
})

describe('ProjectReviewDialog', () => {
  it('emits the chosen adapter, permission mode and structured review scope', async () => {
    const wrapper = mount(ProjectReviewDialog, {
      attachTo: document.body,
      props: {
        project: {
          id: 'project-1',
          name: 'Atlas',
          path: '/workspace/atlas',
          knowledgeDirectory: '/workspace/atlas/.zephyr/knowledge',
          status: 'active',
          devBranch: null,
          revision: 0,
          createdAt: 1,
          updatedAt: 1,
        },
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    const selects = wrapper.findAllComponents(AppSelect)
    await selects[0]!.vm.$emit('update:modelValue', 'claude')
    await flushPromises()
    await selects[1]!.vm.$emit('update:modelValue', 'acceptEdits')
    await wrapper.find('input[value="dependencies"]').setValue(false)
    await wrapper.get('button.button-primary').trigger('click')

    expect(wrapper.emitted('confirm')?.[0]?.[0]).toEqual({
      adapterType: 'claude',
      permissionMode: 'acceptEdits',
      reviewScope: ['architecture', 'bugs', 'tests'],
    })
  })

  it('keeps the dialog open and preserves options while an async review can be retried', async () => {
    let resolveReview: (() => void) | undefined
    const startReview = vi.fn(() => new Promise<void>(resolve => { resolveReview = resolve }))
    const wrapper = mount(ProjectReviewDialog, {
      attachTo: document.body,
      props: {
        project: {
          id: 'project-1',
          name: 'Atlas',
          path: '/workspace/atlas',
          knowledgeDirectory: '/workspace/atlas/.zephyr/knowledge',
          status: 'active',
          devBranch: null,
          revision: 0,
          createdAt: 1,
          updatedAt: 1,
        },
        startReview,
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    await wrapper.findAllComponents(AppSelect)[0]!.vm.$emit('update:modelValue', 'claude')
    await flushPromises()
    await wrapper.get('button.button-primary').trigger('click')
    await flushPromises()

    expect(startReview).toHaveBeenCalledOnce()
    expect(wrapper.find('.project-review-dialog').exists()).toBe(true)
    expect(wrapper.get('button.button-primary').text()).toContain('正在启动审查')
    expect((wrapper.get('button.button-primary').element as HTMLButtonElement).disabled).toBe(true)

    resolveReview?.()
    await flushPromises()
    expect(wrapper.find('.project-review-dialog').exists()).toBe(true)
  })

  it('keeps the dialog and displays an error when async review rejects', async () => {
    const startReview = vi.fn().mockRejectedValue(new Error('Agent unavailable'))
    const wrapper = mount(ProjectReviewDialog, {
      attachTo: document.body,
      props: {
        project: {
          id: 'project-1',
          name: 'Atlas',
          path: '/workspace/atlas',
          knowledgeDirectory: '/workspace/atlas/.zephyr/knowledge',
          status: 'active',
          devBranch: null,
          revision: 0,
          createdAt: 1,
          updatedAt: 1,
        },
        startReview,
      },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    await wrapper.get('button.button-primary').trigger('click')
    await flushPromises()

    expect(wrapper.find('.project-review-dialog').exists()).toBe(true)
    expect(wrapper.text()).toContain('Agent unavailable')
    expect((wrapper.get('button.button-primary').element as HTMLButtonElement).disabled).toBe(false)
  })
})

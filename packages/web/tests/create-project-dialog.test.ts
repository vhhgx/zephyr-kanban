import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import CreateProjectDialog from '../src/components/CreateProjectDialog.vue'

vi.mock('../src/api/client.ts', () => ({
  api: {
    directories: vi.fn().mockResolvedValue({
      path: '/workspace',
      parent: '/',
      directories: [{ name: 'atlas', path: '/workspace/atlas' }],
      shortcuts: [],
    }),
    runtime: vi.fn().mockResolvedValue({
      defaultAdapter: 'codex',
      adapters: [{ type: 'codex', available: true, version: '0.1', permissionModes: ['workspace-write'], defaultPermissionMode: 'workspace-write' }],
    }),
    settings: vi.fn().mockResolvedValue({ documentMode: 'central', defaultDocumentRoot: '/workspace/shared-docs' }),
  },
}))

describe('CreateProjectDialog', () => {
  it('keeps the single-page form open with values after project creation fails', async () => {
    const createProject = vi.fn().mockRejectedValue(new Error('项目目录已被占用'))
    const wrapper = mount(CreateProjectDialog, {
      props: { createProject },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    await wrapper.get('button.button-primary').trigger('click')
    await flushPromises()
    await wrapper.get('.directory-select').trigger('click')
    const reviewButton = wrapper.findAll('button').find(button => button.text().includes('登记并开始审查'))
    expect(reviewButton).toBeDefined()
    await reviewButton!.trigger('click')
    await flushPromises()

    expect(createProject).toHaveBeenCalledOnce()
    // 多项目模式：全局文档库下按项目目录名建子目录
    expect(createProject.mock.calls[0]?.[0]).toMatchObject({
      path: '/workspace/atlas',
      documentRoot: { label: '全局文档库', path: '/workspace/shared-docs/atlas' },
    })
    expect(wrapper.text()).toContain('项目目录已被占用')
    expect(wrapper.find('.project-wizard').exists()).toBe(true)
    expect(wrapper.text()).toContain('cwd: /workspace/atlas')
  })

  it('derives the project name from the chosen directory until edited manually', async () => {
    const createProject = vi.fn().mockResolvedValue(undefined)
    const wrapper = mount(CreateProjectDialog, {
      props: { createProject },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    await wrapper.get('button.button-primary').trigger('click')
    await flushPromises()
    await wrapper.get('.directory-select').trigger('click')
    expect(wrapper.get<HTMLInputElement>('.wizard-name-input').element.value).toBe('atlas')
    await wrapper.get('.wizard-name-input').setValue('自定义名称')
    await wrapper.get('.directory-address input').setValue('/workspace/other')
    await wrapper.get('.directory-address input').trigger('keydown.enter')
    await flushPromises()
    // 手动改过名称后，换路径不再覆盖
    expect(wrapper.get<HTMLInputElement>('.wizard-name-input').element.value).toBe('自定义名称')
  })
})

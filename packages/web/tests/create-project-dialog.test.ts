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
    settings: vi.fn().mockResolvedValue({ codexSandbox: null, defaultAdapter: null, gitSplitGranularity: 'task', gitGuideDismissed: false, worktreeRetention: 'keep', defaultPermissionModes: {} }),
  },
}))

type Wrapper = ReturnType<typeof mount>

function buttonByText(wrapper: Wrapper, text: string) {
  const button = wrapper.findAll('button').find(item => item.text().includes(text))
  expect(button).toBeDefined()
  return button!
}

/** 项目目录由独立的 DirectoryPickerDialog 提供：浏览 → 选中 → 确认选择。 */
async function chooseDirectory(wrapper: Wrapper, name: string): Promise<void> {
  await buttonByText(wrapper, '浏览').trigger('click')
  await flushPromises()
  const row = wrapper.findAll('.directory-select').find(item => item.text().includes(name))
  expect(row).toBeDefined()
  await row!.trigger('click')
  await flushPromises()
  await buttonByText(wrapper, '确认选择').trigger('click')
  await flushPromises()
}

async function openWizard(wrapper: Wrapper): Promise<void> {
  await wrapper.get('button.button-primary').trigger('click')
  await flushPromises()
}

function mountWizard(createProject: InstanceType<typeof CreateProjectDialog>['$props']['createProject']) {
  return mount(CreateProjectDialog, {
    props: { createProject },
    attachTo: document.body,
    global: { stubs: { teleport: true } },
  })
}

describe('CreateProjectDialog', () => {
  it('keeps the single-page form open with values after project creation fails', async () => {
    const createProject = vi.fn().mockRejectedValue(new Error('项目目录已被占用'))
    const wrapper = mountWizard(createProject)
    await openWizard(wrapper)
    await chooseDirectory(wrapper, 'atlas')
    await buttonByText(wrapper, '登记并开始审查').trigger('click')
    await flushPromises()

    expect(createProject).toHaveBeenCalledOnce()
    // 文档位置由后端在建项目时自动挂 <项目>/docs，向导不再传 documentRoot
    expect(createProject.mock.calls[0]?.[0]).toMatchObject({ path: '/workspace/atlas' })
    expect(wrapper.text()).toContain('项目目录已被占用')
    expect(wrapper.find('.project-wizard').exists()).toBe(true)
    expect(wrapper.text()).toContain('cwd: /workspace/atlas')
  })

  it('derives the project name from the chosen directory until edited manually', async () => {
    const createProject = vi.fn().mockResolvedValue(undefined)
    const wrapper = mountWizard(createProject)
    await openWizard(wrapper)
    await chooseDirectory(wrapper, 'atlas')
    expect(wrapper.get<HTMLInputElement>('.wizard-name-input').element.value).toBe('atlas')

    await wrapper.get('.wizard-name-input').setValue('自定义名称')
    // 手输路径和选择器的结果写进同一个字段：这里是最终生效的路径。
    const pathField = wrapper.get('.directory-field input')
    await pathField.setValue('/workspace/other')
    await pathField.trigger('change')
    await flushPromises()

    // 手动改过名称后，换路径不再覆盖
    expect(wrapper.get<HTMLInputElement>('.wizard-name-input').element.value).toBe('自定义名称')
    expect(wrapper.text()).toContain('cwd: /workspace/other')
  })
})

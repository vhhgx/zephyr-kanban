import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CreateProjectDialog from '../src/components/CreateProjectDialog.vue'
import { buttonByTextAny, findAllAny, findAny, getAny, textAny } from './support/dom.ts'
import { mountProbed } from './support/mount.ts'

// 先卸载组件，避免目录选择器的延迟更新写入已被移除的 Teleport 节点。
let mounted: ReturnType<typeof mountProbed> | undefined
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  document.body.innerHTML = ''
})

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

type Wrapper = ReturnType<typeof mountWizard>

/** 项目目录由独立的 DirectoryPickerDialog 提供：浏览 → 选中 → 确认选择。 */
async function chooseDirectory(wrapper: Wrapper, name: string): Promise<void> {
  await buttonByTextAny(wrapper, '浏览').trigger('click')
  await flushPromises()
  const row = findAllAny(wrapper, '.directory-select').find(item => item.text().includes(name))
  expect(row).toBeDefined()
  await row!.trigger('click')
  await flushPromises()
  await buttonByTextAny(wrapper, '确认选择').trigger('click')
  await flushPromises()
}

async function openWizard(wrapper: Wrapper): Promise<void> {
  await getAny(wrapper, 'button.button-primary').trigger('click')
  await flushPromises()
}

/** 向导与目录选择器都是 Ark 弹窗（正文在 document.body），DOM 断言走 dom.ts。 */
function mountWizard(createProject: InstanceType<typeof CreateProjectDialog>['$props']['createProject']) {
  mounted = mountProbed(CreateProjectDialog, { props: { createProject }, events: ['close', 'update:open'] })
  return mounted
}

describe('CreateProjectDialog', () => {
  it('keeps the single-page form open with values after project creation fails', async () => {
    const createProject = vi.fn().mockRejectedValue(new Error('项目目录已被占用'))
    const wrapper = mountWizard(createProject)
    await openWizard(wrapper)
    await chooseDirectory(wrapper, 'atlas')
    await buttonByTextAny(wrapper, '登记并开始审查').trigger('click')
    await flushPromises()

    expect(createProject).toHaveBeenCalledOnce()
    // 文档位置由后端在建项目时自动挂 <项目>/docs，向导不再传 documentRoot
    expect(createProject.mock.calls[0]?.[0]).toMatchObject({ path: '/workspace/atlas' })
    expect(textAny(wrapper)).toContain('项目目录已被占用')
    expect(findAny(wrapper, '.project-wizard').exists()).toBe(true)
    expect(textAny(wrapper)).toContain('cwd: /workspace/atlas')
  })

  it('derives the project name from the chosen directory until edited manually', async () => {
    const createProject = vi.fn().mockResolvedValue(undefined)
    const wrapper = mountWizard(createProject)
    await openWizard(wrapper)
    await chooseDirectory(wrapper, 'atlas')
    expect((getAny(wrapper, '.wizard-name-input').element as HTMLInputElement).value).toBe('atlas')

    await getAny(wrapper, '.wizard-name-input').setValue('自定义名称')
    // 手输路径和选择器的结果写进同一个字段：这里是最终生效的路径。
    const pathField = getAny(wrapper, '.directory-field input')
    await pathField.setValue('/workspace/other')
    await pathField.trigger('change')
    await flushPromises()

    // 手动改过名称后，换路径不再覆盖
    expect((getAny(wrapper, '.wizard-name-input').element as HTMLInputElement).value).toBe('自定义名称')
    expect(textAny(wrapper)).toContain('cwd: /workspace/other')
  })
})

import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { Project } from '@zephyr-kanban/core'
import CreateVersionDialog from '../src/components/board/CreateVersionDialog.vue'

const PROJECTS: readonly Project[] = [
  { id: 'p1', name: 'musicplayer', path: '/workspace/musicplayer', knowledgeDirectory: '', status: 'active', revision: 0, devBranch: null, createdAt: 1, updatedAt: 1 },
  { id: 'p2', name: 'cookbook', path: '/workspace/cookbook', knowledgeDirectory: '', status: 'active', revision: 0, devBranch: null, createdAt: 1, updatedAt: 1 },
]

function mountDialog(baseVersionByProject: Record<string, string> = { p1: '1.6.0', p2: '0.0.0' }, activeProjectId = 'p1') {
  return mount(CreateVersionDialog, {
    props: { open: true, projects: PROJECTS, activeProjectId, baseVersionByProject },
    attachTo: document.body,
    global: { stubs: { teleport: true } },
  })
}

function bumpOption(wrapper: ReturnType<typeof mountDialog>, label: string) {
  const option = wrapper.findAll('.version-bump-option').find(item => item.text().includes(label))
  expect(option).toBeDefined()
  return option!
}

describe('CreateVersionDialog', () => {
  it('defaults to the minor bump of the latest version and confirms the normalized number', async () => {
    const wrapper = mountDialog()

    // 默认选中「小版本」：1.6.0 → 1.7.0。
    expect(wrapper.get('.version-dialog-preview').text()).toContain('1.7.0')
    expect(bumpOption(wrapper, '小版本').classes()).toContain('active')

    await bumpOption(wrapper, '大版本').trigger('click')
    expect(wrapper.get('.version-dialog-preview').text()).toContain('2.0.0')

    await bumpOption(wrapper, '修订').trigger('click')
    expect(wrapper.get('.version-dialog-preview').text()).toContain('1.6.1')

    await wrapper.findAll('button').find(item => item.text().includes('创建版本容器'))!.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('confirm')).toEqual([['1.6.1', 'p1']])
    wrapper.unmount()
  })

  it('suggests 0.1.0 for a project without any version card', () => {
    const wrapper = mountDialog({ p1: '0.0.0' })
    expect(wrapper.get('.version-dialog-preview').text()).toContain('0.1.0')
    expect(wrapper.text()).toContain('0.0.0')
    wrapper.unmount()
  })

  it('normalizes manual input and blocks confirmation while it is invalid', async () => {
    const wrapper = mountDialog()
    const input = wrapper.get('#version-manual-input')

    await input.setValue('v2.3')
    await flushPromises()
    expect(wrapper.get('.version-dialog-preview').text()).toContain('2.3.0')
    expect(wrapper.find('.version-manual-hint.is-error').exists()).toBe(false)

    await input.setValue('two')
    await flushPromises()
    expect(wrapper.find('.version-manual-hint.is-error').text()).toContain('版本号格式不正确')
    const confirm = wrapper.findAll('button').find(item => item.text().includes('创建版本容器'))!
    expect(confirm.attributes('disabled')).toBeDefined()

    await input.setValue('3.0')
    await flushPromises()
    expect(confirm.attributes('disabled')).toBeUndefined()
    await confirm.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('confirm')).toEqual([['3.0.0', 'p1']])
    wrapper.unmount()
  })

  it('recalculates the bump base when switching project', async () => {
    const wrapper = mountDialog({ p1: '1.6.0', p2: '2.4.1' })
    expect(wrapper.get('.version-dialog-preview').text()).toContain('1.7.0')

    await wrapper.get('#version-project-select').setValue('p2')
    await flushPromises()

    expect(wrapper.text()).toContain('cookbook')
    expect(wrapper.text()).toContain('2.4.1')
    expect(wrapper.get('.version-dialog-preview').text()).toContain('2.5.0')
    wrapper.unmount()
  })
})

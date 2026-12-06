import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import type { Project } from '@zephyr-kanban/core'
import CreateVersionDialog from '../src/components/board/CreateVersionDialog.vue'
import { findAllAny, getAny, textAny } from './support/dom.ts'
import { mountProbed } from './support/mount.ts'

// 弹窗正文挂在 document.body：用例之间必须清干净，否则查询会命中上一个用例的残留节点。
afterEach(() => {
  document.body.innerHTML = ''
})

const PROJECTS: readonly Project[] = [
  { id: 'p1', name: 'musicplayer', path: '/workspace/musicplayer', knowledgeDirectory: '', status: 'active', revision: 0, devBranch: null, createdAt: 1, updatedAt: 1 },
  { id: 'p2', name: 'cookbook', path: '/workspace/cookbook', knowledgeDirectory: '', status: 'active', revision: 0, devBranch: null, createdAt: 1, updatedAt: 1 },
]

function mountDialog(baseVersionByProject: Record<string, string> = { p1: '1.6.0', p2: '0.0.0' }, activeProjectId = 'p1') {
  // 弹窗正文由 Ark 传送到 document.body：DOM 断言走 dom.ts，事件断言走 mount.ts。
  return mountProbed(CreateVersionDialog, {
    props: { open: true, projects: PROJECTS, activeProjectId, baseVersionByProject },
    events: ['confirm', 'update:open'],
  })
}

function bumpOption(wrapper: ReturnType<typeof mountDialog>, label: string) {
  const option = findAllAny(wrapper, '.version-bump-option').find(item => item.text().includes(label))
  expect(option).toBeDefined()
  return option!
}

describe('CreateVersionDialog', () => {
  it('defaults to the minor bump of the latest version and confirms the normalized number', async () => {
    const wrapper = mountDialog()

    // 默认选中「小版本」：1.6.0 → 1.7.0。
    expect(getAny(wrapper, '.version-dialog-preview').text()).toContain('1.7.0')
    expect(bumpOption(wrapper, '小版本').classes()).toContain('active')

    await bumpOption(wrapper, '大版本').trigger('click')
    expect(getAny(wrapper, '.version-dialog-preview').text()).toContain('2.0.0')

    await bumpOption(wrapper, '修订').trigger('click')
    expect(getAny(wrapper, '.version-dialog-preview').text()).toContain('1.6.1')

    await findAllAny(wrapper, 'button').find(item => item.text().includes('创建版本容器'))!.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('confirm')).toEqual([['1.6.1', 'p1']])
    wrapper.unmount()
  })

  it('suggests 0.1.0 for a project without any version card', () => {
    const wrapper = mountDialog({ p1: '0.0.0' })
    expect(getAny(wrapper, '.version-dialog-preview').text()).toContain('0.1.0')
    expect(textAny(wrapper)).toContain('0.0.0')
    wrapper.unmount()
  })

  it('normalizes manual input and blocks confirmation while it is invalid', async () => {
    const wrapper = mountDialog()
    const input = getAny(wrapper, '#version-manual-input')

    await input.setValue('v2.3')
    await flushPromises()
    expect(getAny(wrapper, '.version-dialog-preview').text()).toContain('2.3.0')
    expect(findAllAny(wrapper, '.version-manual-hint.is-error')).toHaveLength(0)

    await input.setValue('two')
    await flushPromises()
    expect(getAny(wrapper, '.version-manual-hint.is-error').text()).toContain('版本号格式不正确')
    const confirm = findAllAny(wrapper, 'button').find(item => item.text().includes('创建版本容器'))!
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
    expect(getAny(wrapper, '.version-dialog-preview').text()).toContain('1.7.0')

    await getAny(wrapper, '#version-project-select').setValue('p2')
    await flushPromises()

    expect(textAny(wrapper)).toContain('cookbook')
    expect(textAny(wrapper)).toContain('2.4.1')
    expect(getAny(wrapper, '.version-dialog-preview').text()).toContain('2.5.0')
    wrapper.unmount()
  })
})

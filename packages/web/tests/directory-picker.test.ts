import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import DirectoryPickerDialog from '../src/components/DirectoryPickerDialog.vue'
import { api } from '../src/api/client.ts'

vi.mock('../src/api/client.ts', () => {
  const listings: Record<string, unknown> = {
    '/workspace': {
      path: '/workspace',
      parent: '/',
      directories: [{ name: 'atlas', path: '/workspace/atlas' }],
      shortcuts: [{ name: 'Home', path: '/home/u' }],
    },
    '/workspace/atlas': {
      path: '/workspace/atlas',
      parent: '/workspace',
      directories: [{ name: 'src', path: '/workspace/atlas/src' }],
      shortcuts: [],
    },
    '/': { path: '/', parent: null, directories: [], shortcuts: [{ name: 'Home', path: '/home/u' }] },
    '/home/u': { path: '/home/u', parent: '/home', directories: [], shortcuts: [] },
  }
  return { api: { directories: vi.fn(async (path?: string) => listings[path ?? '/workspace']) } }
})

function mountPicker() {
  return mount(DirectoryPickerDialog, {
    props: { open: true },
    attachTo: document.body,
    global: { stubs: { teleport: true } },
  })
}

/** 行内两段式：名称按钮只选中，箭头按钮才进入子目录。 */
function rowButton(wrapper: ReturnType<typeof mountPicker>, selector: string) {
  const button = wrapper.find(selector)
  expect(button.exists()).toBe(true)
  return button
}

function confirmButton(wrapper: ReturnType<typeof mountPicker>) {
  const button = wrapper.findAll('button').find(item => item.text().includes('确认选择'))
  expect(button).toBeDefined()
  return button!
}

describe('DirectoryPickerDialog', () => {
  it('点击箭头进入子目录，点击名称只选中当前行', async () => {
    const wrapper = mountPicker()
    await flushPromises()
    const directories = vi.mocked(api.directories)
    expect(directories).toHaveBeenCalledWith(undefined)

    // 名称按钮：只改草稿，不导航、不回传。
    await rowButton(wrapper, '.directory-select').trigger('click')
    await flushPromises()
    expect(directories).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.directory-list li').classes()).toContain('selected')
    expect(wrapper.emitted('confirm')).toBeUndefined()
    expect(wrapper.get('.directory-picker-footer code').text()).toBe('/workspace/atlas')

    // 箭头按钮：进入子目录，列表换成子目录内容。
    await rowButton(wrapper, '.directory-open').trigger('click')
    await flushPromises()
    expect(directories).toHaveBeenLastCalledWith('/workspace/atlas')
    expect(wrapper.get<HTMLInputElement>('.directory-address input').element.value).toBe('/workspace/atlas')
    expect(wrapper.get('.directory-select').text()).toContain('src')
  })

  it('向上级与快捷导航都走真实接口，parent 为空时禁用向上', async () => {
    const wrapper = mountPicker()
    await flushPromises()
    const directories = vi.mocked(api.directories)

    await wrapper.get('.directory-address .icon-button').trigger('click')
    await flushPromises()
    expect(directories).toHaveBeenLastCalledWith('/')

    // 根目录没有 parent：向上按钮禁用。
    expect(wrapper.get('.directory-address .icon-button').attributes('disabled')).toBeDefined()

    await wrapper.get('.directory-shortcuts button').trigger('click')
    await flushPromises()
    expect(directories).toHaveBeenLastCalledWith('/home/u')
  })

  it('未选择时不能确认；确认后回调一次并关闭', async () => {
    const wrapper = mountPicker()
    await flushPromises()
    expect(confirmButton(wrapper).attributes('disabled')).toBeDefined()

    await rowButton(wrapper, '.directory-select').trigger('click')
    await flushPromises()
    expect(confirmButton(wrapper).attributes('disabled')).toBeUndefined()

    await confirmButton(wrapper).trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([['/workspace/atlas']])
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })

  it('取消不回传任何路径', async () => {
    const wrapper = mountPicker()
    await flushPromises()
    await rowButton(wrapper, '.directory-select').trigger('click')
    await flushPromises()

    const cancel = wrapper.findAll('button').find(item => item.text().includes('取消'))
    await cancel!.trigger('click')
    expect(wrapper.emitted('confirm')).toBeUndefined()
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })
})

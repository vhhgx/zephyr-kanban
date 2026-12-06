import { describe, afterEach, expect, it } from 'vitest'
import { h } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import BaseDialog from '../src/components/BaseDialog.vue'
import { findAny, getAny } from './support/dom.ts'
import { mountProbed } from './support/mount.ts'

afterEach(() => {
  document.body.innerHTML = ''
})

// 弹窗正文被 Ark 传送到 document.body（见 tests/support/dom.ts），
// 因此 DOM 断言走 getAny/findAny；事件断言走 mountProbed（见 tests/support/mount.ts）。
function mountDialog(props: Record<string, unknown> = {}, slots: Record<string, unknown> = {}) {
  return mountProbed(BaseDialog, { props: { title: '标题', ...props }, slots, events: ['close', 'update:open'] })
}

// 这组用例锁定 11 个弹窗迁移所依赖的外壳契约：
// 头部层级、关闭控件形态与无障碍名、正文容器标签、插槽位置。
describe('BaseDialog', () => {
  it('keeps eyebrow and title inside a single header block, with the close control as a sibling', () => {
    const wrapper = mountDialog({ eyebrow: 'GLOBAL SETTINGS' })

    expect(getAny(wrapper, '.dialog-header > div').text()).toContain('GLOBAL SETTINGS')
    expect(getAny(wrapper, '.dialog-header > div').text()).toContain('标题')
    // 关闭控件不能落进标题块内，否则头部对齐会变
    expect(findAny(wrapper, '.dialog-header > div .icon-button').exists()).toBe(false)
    expect(getAny(wrapper, '.dialog-header > .icon-button').element.tagName).toBe('BUTTON')
  })

  it('omits the eyebrow span entirely when no eyebrow is given', () => {
    const wrapper = mountDialog()
    expect(findAny(wrapper, '.eyebrow').exists()).toBe(false)
  })

  it('applies the accessibility label and disabled state to the close control', () => {
    const wrapper = mountDialog({ closeAriaLabel: '取消审查', closeDisabled: true })
    const close = getAny(wrapper, '.dialog-header > .icon-button')

    expect(close.attributes('aria-label')).toBe('取消审查')
    expect(close.attributes('title')).toBe('关闭')
    expect((close.element as HTMLButtonElement).disabled).toBe(true)
  })

  it('emits close when the close control is clicked', async () => {
    const wrapper = mountDialog()
    await getAny(wrapper, '.dialog-header > .icon-button').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('emits close when the positioner background is clicked', async () => {
    const wrapper = mountDialog()
    await getAny(wrapper, '.dialog-positioner').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('renders no close control when closeMode is none', () => {
    const wrapper = mountDialog({ closeMode: 'none' })
    expect(findAny(wrapper, '.dialog-header .icon-button').exists()).toBe(false)
  })

  it('renders a plain button for closeMode button', () => {
    const wrapper = mountDialog({ closeMode: 'button' })
    const close = getAny(wrapper, '.dialog-header > button.icon-button')
    expect(close.attributes('type')).toBe('button')
  })

  it('appends content and positioner classes without dropping the base classes', () => {
    const wrapper = mountDialog({
      contentClass: 'worktree-manager-dialog',
      positionerClass: 'execution-launch-positioner',
    })

    expect(getAny(wrapper, '.dialog-content').classes()).toContain('worktree-manager-dialog')
    expect(getAny(wrapper, '.dialog-positioner').classes()).toContain('execution-launch-positioner')
  })

  // bodyTag 是保真开关：原实现里只有 4 个弹窗有正文容器，
  // 无条件渲染会给其余 7 个多加一层布局容器。
  it('renders no body container by default', () => {
    const wrapper = mountDialog({}, { default: '<p class="probe">正文</p>' })
    expect(findAny(wrapper, '.dialog-body').exists()).toBe(false)
    expect(findAny(wrapper, '.probe').exists()).toBe(true)
  })

  it('renders a div body container when asked', () => {
    const wrapper = mountDialog({ bodyTag: 'div' }, { default: '<p class="probe">正文</p>' })
    const body = getAny(wrapper, '.dialog-body')
    expect(body.element.tagName).toBe('DIV')
    expect(body.find('.probe').exists()).toBe(true)
  })

  it('renders a section body container when asked', () => {
    const wrapper = mountDialog({ bodyTag: 'section' }, { default: '<p class="probe">正文</p>' })
    const body = getAny(wrapper, '.dialog-body')
    expect(body.element.tagName).toBe('SECTION')
    expect(body.find('.probe').exists()).toBe(true)
  })

  it('keeps the actions slot outside the body container', () => {
    const wrapper = mountDialog({ bodyTag: 'div' }, {
      default: '<p class="probe">正文</p>',
      actions: '<footer class="dialog-actions">操作</footer>',
    })

    const actions = getAny(wrapper, '.dialog-actions')
    expect(actions.element.parentElement?.classList.contains('dialog-body')).toBe(false)
    expect(actions.element.parentElement?.classList.contains('dialog-content')).toBe(true)
  })

  it('renders the header-extra slot before the close control', () => {
    const wrapper = mountDialog({}, { 'header-extra': '<button class="refresh-probe">刷新</button>' })

    const children = [...getAny(wrapper, '.dialog-header').element.children]
    const refreshIndex = children.findIndex(child => child.classList.contains('refresh-probe'))
    const closeIndex = children.findIndex(child => child.classList.contains('icon-button'))
    expect(refreshIndex).toBeGreaterThan(-1)
    expect(refreshIndex).toBeLessThan(closeIndex)
  })

  it('keeps a controlled dialog open until the owner changes the open prop', async () => {
    const wrapper = mountDialog({ open: true }, { default: '<p class="probe">正文</p>' })
    await getAny(wrapper, '.dialog-positioner').trigger('click')

    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false])
    expect(findAny(wrapper, '.probe').exists()).toBe(true)
  })

  // 受控弹窗由触发器打开时必须回传父级，否则 Ark 只是把内部状态切到 open，
  // 父级的 open 仍是 false，弹窗打不开。
  it('forwards an Ark trigger open to the owner in controlled mode', async () => {
    const wrapper = mountProbed(BaseDialog, {
      props: { title: '标题', open: false },
      slots: {
        trigger: () => h(Dialog.Trigger, { class: 'trigger-probe' }, () => '打开'),
        default: '<p class="probe">正文</p>',
      },
      events: ['close', 'update:open'],
    })

    await getAny(wrapper, '.trigger-probe').trigger('click')

    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([true])
  })

  it('does not emit open changes from a trigger when uncontrolled', async () => {
    const wrapper = mountProbed(BaseDialog, {
      props: { title: '标题' },
      slots: { trigger: () => h(Dialog.Trigger, { class: 'trigger-probe' }, () => '打开') },
      events: ['close', 'update:open'],
    })

    await getAny(wrapper, '.trigger-probe').trigger('click')

    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  // 受控模式下 update:open 会先于 close 生效，父级无法在 close 里否决关闭，
  // 所以忙碌拦截必须由 canClose 承担。
  it('ignores every close path while canClose returns false', async () => {
    let busy = true
    const wrapper = mountDialog({ open: true, canClose: () => !busy })

    await getAny(wrapper, '.dialog-positioner').trigger('click')
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(wrapper.emitted('update:open')).toBeUndefined()

    busy = false
    await getAny(wrapper, '.dialog-positioner').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})

import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, type Component } from 'vue'
import { vi, type Mock } from 'vitest'

export interface MountProbedOptions {
  readonly props?: Record<string, unknown>
  readonly slots?: Record<string, unknown>
  /** 需要断言的事件名（kebab 或 `update:open` 这类带冒号的名字都可）。 */
  readonly events: readonly string[]
  readonly attachTo?: boolean
}

/** 事件名 → Vue 监听 prop 名：`close` → `onClose`，`update:open` → `onUpdate:open`。 */
function listenerProp(event: string): string {
  return `on${event.charAt(0).toUpperCase()}${event.slice(1)}`
}

/**
 * 挂载组件并在父级挂监听采集事件，替代当前环境下失效的 `wrapper.emitted()`。
 *
 * `vue@3.5` + `@vue/test-utils@2.4.6` 组合里组件 `emit` 确实会发出、父级监听也收得到
 * （另有独立用例证明），但 VTU 不再把它记进 `emitted()`——实测 `emitted()` 返回 `{}`，
 * 只会混进原生 DOM 事件。这里用父级 spy 的调用记录回填 `wrapper.emitted`，
 * 形状与 VTU 一致（`[[arg1, arg2], ...]`，未触发时为 `undefined`），用例无需改写。
 */
export function mountProbed(component: Component, options: MountProbedOptions): VueWrapper {
  const spies = new Map<string, Mock>()
  const listeners: Record<string, unknown> = {}
  for (const event of options.events) {
    const spy = vi.fn()
    spies.set(event, spy)
    listeners[listenerProp(event)] = spy
  }
  const props = options.props ?? {}
  // 插槽必须交给 VTU 处理：字符串插槽由 VTU 编译成渲染函数，再由 Host 原样转发给被测组件。
  const Host = defineComponent({
    name: 'EventProbeHost',
    inheritAttrs: false,
    setup(_hostProps, { slots }) {
      return () => h(component as never, { ...props, ...listeners }, slots)
    },
  })
  const wrapper = mount(Host, {
    // VTU 的插槽类型是联合体（字符串 / 渲染函数 / 组件），这里按透传处理，由调用点保证形状。
    ...(options.slots === undefined ? {} : { slots: options.slots as never }),
    ...(options.attachTo === false ? {} : { attachTo: document.body }),
  })
  const fallback = wrapper.emitted.bind(wrapper)
  wrapper.emitted = ((name?: string) => {
    if (name === undefined) {
      const all: Record<string, unknown[][]> = {}
      for (const [event, spy] of spies) {
        if (spy.mock.calls.length > 0) all[event] = spy.mock.calls as unknown[][]
      }
      return all as never
    }
    const spy = spies.get(name)
    if (spy === undefined) return fallback(name)
    return (spy.mock.calls.length === 0 ? undefined : spy.mock.calls) as never
  }) as typeof wrapper.emitted
  return wrapper
}

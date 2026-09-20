import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import type { Card } from '@zephyr-kanban/core'
import {
  useOverlayStack,
  type CardLayer,
  type OverlayPanelHandle,
  type OverlayStack,
} from '../src/use-overlay-stack.ts'

function layerOf(id: string): CardLayer {
  return { card: { id } as Card, anchor: null }
}

function ids(stack: OverlayStack): string[] {
  return stack.layers.value.map(layer => layer.card.id)
}

/** 浏览器返回手势：真实 popstate 由 jsdom 异步派发，这里同步手动派发。 */
function pop(): void {
  window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
}

function mountStack(panels: readonly OverlayPanelHandle[] = []) {
  let stack: OverlayStack | undefined
  const wrapper = mount(defineComponent({
    setup() {
      stack = useOverlayStack({ panels })
      return () => null
    },
  }))
  if (stack === undefined) throw new Error('useOverlayStack 没有运行')
  return { stack, wrapper }
}

let back: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  window.history.replaceState(null, '')
  back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined)
})

afterEach(() => {
  back.mockRestore()
})

describe('useOverlayStack', () => {
  it('每开一层压一条历史条目，popstate 只关栈顶', () => {
    const push = vi.spyOn(window.history, 'pushState')
    const { stack } = mountStack()

    stack.openLayer(layerOf('a'))
    expect(push).toHaveBeenCalledTimes(1)
    expect(window.history.state).toEqual({ zephyrCardLayer: true })

    stack.openSubtaskLayer(layerOf('b'), 0)
    expect(push).toHaveBeenCalledTimes(2)
    expect(ids(stack)).toEqual(['a', 'b'])

    pop()
    expect(ids(stack)).toEqual(['a'])
    pop()
    expect(ids(stack)).toEqual([])
  })

  it('嵌套层按栈顶优先逐层解开', () => {
    const { stack } = mountStack()

    stack.openLayer(layerOf('a'))
    stack.openSubtaskLayer(layerOf('b'), 0)
    stack.openSubtaskLayer(layerOf('c'), 1)
    expect(ids(stack)).toEqual(['a', 'b', 'c'])

    pop()
    expect(ids(stack)).toEqual(['a', 'b'])
    pop()
    expect(ids(stack)).toEqual(['a'])
    pop()
    expect(ids(stack)).toEqual([])
  })

  it('从父层展开子任务会替换父层之上的层', () => {
    const { stack } = mountStack()

    stack.openLayer(layerOf('a'))
    stack.openSubtaskLayer(layerOf('b'), 0)
    stack.openSubtaskLayer(layerOf('c'), 0)
    expect(ids(stack)).toEqual(['a', 'c'])
  })

  it('主动关闭只退一条历史条目，紧跟的 popstate 被吞掉而不是多关一层', () => {
    const { stack } = mountStack()

    stack.openLayer(layerOf('a'))
    stack.openSubtaskLayer(layerOf('b'), 0)
    stack.closeLayer(1)

    expect(ids(stack)).toEqual(['a'])
    expect(back).toHaveBeenCalledTimes(1)

    pop()
    expect(ids(stack)).toEqual(['a'])

    pop()
    expect(ids(stack)).toEqual([])
  })

  it('closeAllLayers 逐层退历史条目，之后到来的 popstate 不会误关', () => {
    const { stack } = mountStack()

    stack.openLayer(layerOf('a'))
    stack.openSubtaskLayer(layerOf('b'), 0)
    stack.openSubtaskLayer(layerOf('c'), 1)
    stack.closeAllLayers()

    expect(ids(stack)).toEqual([])
    expect(back).toHaveBeenCalledTimes(3)

    pop()
    pop()
    pop()
    expect(ids(stack)).toEqual([])
    expect(() => pop()).not.toThrow()
  })

  it('不是自己压入的历史条目就不回退', () => {
    const { stack } = mountStack()

    stack.openLayer(layerOf('a'))
    window.history.replaceState({ unrelated: true }, '')
    stack.closeLayer(0)

    expect(back).not.toHaveBeenCalled()
  })

  it('弹出面板：详情栈清空后才按注册顺序关它们，且只关一个', () => {
    let knowledge = true
    let review = true
    const { stack } = mountStack([
      { isOpen: () => knowledge, close: () => { knowledge = false } },
      { isOpen: () => review, close: () => { review = false } },
    ])

    stack.openLayer(layerOf('a'))
    pop()
    expect(ids(stack)).toEqual([])
    expect([knowledge, review]).toEqual([true, true])

    pop()
    expect([knowledge, review]).toEqual([false, true])
    pop()
    expect([knowledge, review]).toEqual([false, false])
  })

  it('面板自己关闭时退掉它压入的历史条目', () => {
    let knowledge = true
    const { stack } = mountStack([{ isOpen: () => knowledge, close: () => { knowledge = false } }])

    stack.openPanel('knowledge')
    expect(window.history.state).toEqual({ zephyrPanel: 'knowledge' })

    knowledge = false
    stack.closePanel()
    expect(back).toHaveBeenCalledTimes(1)

    // 关闭时退的那条历史条目会带来一次 popstate：它已经被吞掉，不会再关任何东西。
    pop()
    expect(knowledge).toBe(false)
  })

  it('卸载后不再响应 popstate', () => {
    const { stack, wrapper } = mountStack()
    stack.openLayer(layerOf('a'))
    wrapper.unmount()

    pop()
    expect(ids(stack)).toEqual(['a'])
  })
})

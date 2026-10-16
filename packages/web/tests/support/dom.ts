import { DOMWrapper, type VueWrapper } from '@vue/test-utils'

/**
 * 弹窗内容查询工具。
 *
 * Ark UI 的 Dialog 通过 Portal/Teleport 把正文渲染到 `document.body`；在当前
 * `vue@3.5` + `@vue/test-utils@2.4.6` 组合下 `global.stubs.teleport` 已拦不住它
 * （Ark 内部直接引用 Teleport，不走模板编译的组件解析），于是 `wrapper.get('.dialog-header')`
 * 只会得到空结果。这里统一成「组件树优先、真实 DOM 兜底」：
 * - 触发器插槽等留在组件树里的节点仍由 wrapper 命中；
 * - 弹窗正文（`.dialog-header` / `.dialog-body` / 业务内容）由 document.body 命中。
 *
 * `findAllComponents` 与 `emitted()` 不受影响（它们走 VNode 树 / 事件记录），继续用 wrapper。
 */
function bodyWrapper(): DOMWrapper<Element> {
  return new DOMWrapper(document.body)
}

/**
 * 组件树与真实 DOM 的并集（按元素去重）。
 *
 * 不能「组件树优先、命中就返回」：弹窗里同时存在留在组件树的节点（trigger 插槽）
 * 与只在 body 里的节点（Dialog.Content 的正文），本地命中非空时会漏掉后者。
 * 组件挂在 document.body 上，所以本地节点同时也是 body 的后代，去重后即是全集。
 */
function union(wrapper: VueWrapper, selector: string): readonly DOMWrapper<Element>[] {
  const seen = new Set<Element>()
  const found: DOMWrapper<Element>[] = []
  for (const item of [...wrapper.findAll<Element>(selector), ...bodyWrapper().findAll<Element>(selector)]) {
    if (seen.has(item.element)) continue
    seen.add(item.element)
    found.push(item)
  }
  return found
}

export function findAny(wrapper: VueWrapper, selector: string): DOMWrapper<Element> {
  const found = union(wrapper, selector)[0]
  return found ?? new DOMWrapper(document.createElement('div')).find<Element>(selector)
}

export function getAny(wrapper: VueWrapper, selector: string): DOMWrapper<Element> {
  const found = union(wrapper, selector)[0]
  if (found === undefined) {
    throw new Error(`Unable to get ${selector} within the component tree or document.body`)
  }
  return found
}

export function findAllAny(wrapper: VueWrapper, selector: string): readonly DOMWrapper<Element>[] {
  return union(wrapper, selector)
}

/** 组件树 + 真实 DOM 的文本合并：弹窗正文的 `toContain` 断言需要它。 */
export function textAny(wrapper: VueWrapper): string {
  return `${wrapper.text()} ${document.body.textContent ?? ''}`
}

/** 在组件树与 document.body 中找到第一个文本包含 `text` 的按钮。 */
export function buttonByTextAny(wrapper: VueWrapper, text: string): DOMWrapper<Element> {
  const button = findAllAny(wrapper, 'button').find(item => item.text().includes(text))
  if (button === undefined) throw new Error(`No button containing ${text}`)
  return button
}

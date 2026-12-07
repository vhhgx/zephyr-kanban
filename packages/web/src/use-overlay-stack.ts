import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import type { Card } from '@zephyr-kanban/core'

/** 详情浮窗栈的一层：卡片 + 锚点元素，子任务层另记贴靠方向。 */
export interface CardLayer {
  readonly card: Card
  readonly anchor: HTMLElement | null
  readonly side?: 'left' | 'right'
}

/** 非栈浮层：详情栈清空之后，返回手势按注册顺序关闭它们。 */
export interface OverlayPanelHandle {
  readonly isOpen: () => boolean
  /** 只改开关状态；对应的历史条目已由返回手势自己退掉。 */
  readonly close: () => void
}

export interface UseOverlayStackOptions {
  /** 返回手势的关闭顺序：详情浮窗栈（栈顶优先）→ 这里的浮层（按数组顺序）。 */
  readonly panels?: readonly OverlayPanelHandle[]
}

export interface OverlayStack {
  /** 详情浮窗栈，末尾为栈顶。 */
  readonly layers: Ref<readonly CardLayer[]>
  /** 开一层并清空其上的层（看板 / 通知里直接打开卡片）。 */
  openLayer(layer: CardLayer): void
  /** 从第 parentIndex 层展开子任务，保留该层并追加新层。 */
  openSubtaskLayer(layer: CardLayer, parentIndex: number): void
  /** 关掉第 index 层及其之上的所有层。 */
  closeLayer(index: number): void
  /** 关掉全部详情层。 */
  closeAllLayers(): void
  /** 非栈浮层打开时压一条历史条目。 */
  openPanel(tag: string): void
  /** 浮层主动关闭：把打开时压入的历史条目退掉。 */
  closePanel(): void
}

/**
 * 「浏览器返回 = 关闭浮层」的手势语义。
 *
 * 打开浮层时压一条带标记的历史条目，popstate 时关掉最上层；浮层自己关闭（点关闭
 * 按钮、点面板外）时用 history.back() 退条目，并跳过一次随之而来的 popstate，避免
 * 多关一层。
 */
export function useOverlayStack(options: UseOverlayStackOptions = {}): OverlayStack {
  const layers = ref<readonly CardLayer[]>([])
  // 主动关闭后紧跟的 popstate 要跳过一次，否则会连带关掉下一层。
  let suppressedPopCount = 0

  function isZephyrEntry(): boolean {
    const state = window.history.state as { zephyrCardLayer?: boolean; zephyrPanel?: string } | null
    return state?.zephyrCardLayer === true || typeof state?.zephyrPanel === 'string'
  }

  function releaseHistoryEntries(count: number): void {
    if (count <= 0 || !isZephyrEntry()) return
    suppressedPopCount += count
    for (let index = 0; index < count; index += 1) {
      history.back()
    }
  }

  function handlePopState(): void {
    if (suppressedPopCount > 0) {
      suppressedPopCount -= 1
      // 浏览器可能将多次同步 history.back() 合并为更少次数的 popstate；
      // 栈已清空且已退回到非 zephyr 历史条目时，及时归零残余计数，防止吞掉后续真实返回。
      if (layers.value.length === 0 && !isZephyrEntry()) {
        suppressedPopCount = 0
      }
      return
    }
    if (layers.value.length > 0) { layers.value = layers.value.slice(0, -1); return }
    // 如果返回后仍落在面板自身的历史条目（如从文档详情退回文档列表），交由面板内部处理，不关闭整个面板。
    const currentPanel = (window.history.state as { zephyrPanel?: unknown } | null)?.zephyrPanel
    for (const panel of options.panels ?? []) {
      if (!panel.isOpen()) continue
      if (typeof currentPanel === 'string') return
      panel.close()
      return
    }
  }

  onMounted(() => { window.addEventListener('popstate', handlePopState) })
  onBeforeUnmount(() => { window.removeEventListener('popstate', handlePopState) })

  return {
    layers,
    openLayer(layer) {
      suppressedPopCount = 0
      layers.value = [layer]
      history.pushState({ zephyrCardLayer: true }, '')
    },
    openSubtaskLayer(layer, parentIndex) {
      layers.value = [...layers.value.slice(0, parentIndex + 1), layer]
      history.pushState({ zephyrCardLayer: true }, '')
    },
    closeLayer(index) {
      const closed = Math.max(0, layers.value.length - index)
      layers.value = layers.value.slice(0, index)
      releaseHistoryEntries(closed)
    },
    closeAllLayers() {
      const closed = layers.value.length
      if (closed === 0) return
      layers.value = []
      releaseHistoryEntries(closed)
    },
    openPanel(tag) {
      suppressedPopCount = 0
      history.pushState({ zephyrPanel: tag }, '')
    },
    closePanel() {
      releaseHistoryEntries(1)
    },
  }
}

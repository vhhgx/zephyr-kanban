/**
 * 浮层层级表的唯一 TS 来源。
 *
 * 卡片详情浮窗每深一层，遮罩 / 面板 / 侧挂浮窗各前进一个 OVERLAY_LAYER_STEP；
 * 工具窗（终端 / Agent GUI）从 TOOL_LAYER_START 起逐窗递增，相邻窗口再按
 * TOOL_OFFSET_STEP 像素错位堆叠。
 *
 * CSS 侧对应 styles/tokens.css 的 --z-* 与各面板的层叠规则，本文件只收敛 TS 里
 * 重复推导的算式，不改动这些数值。
 */

/** 详情浮窗层与层之间的层号步长。 */
export const OVERLAY_LAYER_STEP = 3
/** 工具窗层级起点；首个窗口取 TOOL_LAYER_START + 1。 */
export const TOOL_LAYER_START = 300
/** 相邻工具窗的错位像素（--tool-offset）。 */
export const TOOL_OFFSET_STEP = 28

/** layer 0 的遮罩层号，与 styles/shell.css 里 .detail-dismiss-layer 的默认值一致。 */
const DETAIL_DISMISS_BASE = 29
const DETAIL_PANEL_BASE = 30
const DETAIL_POPOVER_BASE = 31

/** 详情浮窗的点外关闭遮罩。 */
export function detailDismissZ(layer: number): number {
  return DETAIL_DISMISS_BASE + layer * OVERLAY_LAYER_STEP
}

/** 详情浮窗面板本体。 */
export function detailPanelZ(layer: number): number {
  return DETAIL_PANEL_BASE + layer * OVERLAY_LAYER_STEP
}

/** 详情浮窗旁挂的动态 / 输出浮窗。 */
export function detailPopoverZ(layer: number): number {
  return DETAIL_POPOVER_BASE + layer * OVERLAY_LAYER_STEP
}

/** 第 windowIndex 个工具窗的 --tool-offset 像素值。 */
export function toolOffsetPx(windowIndex: number): number {
  return windowIndex * TOOL_OFFSET_STEP
}

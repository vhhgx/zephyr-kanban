import { describe, expect, it } from 'vitest'
import {
  detailDismissZ,
  detailPanelZ,
  detailPopoverZ,
  OVERLAY_LAYER_STEP,
  TOOL_LAYER_START,
  TOOL_OFFSET_STEP,
  toolOffsetPx,
} from '../src/overlay-layers.ts'

// 这组用例锁定被收敛掉的魔法数字：改动这些值就会改变浮层层叠顺序。
describe('overlay-layers', () => {
  it('详情浮窗的第 0 层是遮罩 29 / 面板 30 / 侧挂 31', () => {
    expect(detailDismissZ(0)).toBe(29)
    expect(detailPanelZ(0)).toBe(30)
    expect(detailPopoverZ(0)).toBe(31)
  })

  it('每深一层按 OVERLAY_LAYER_STEP 整层推进', () => {
    expect(OVERLAY_LAYER_STEP).toBe(3)
    expect([detailDismissZ(2), detailPanelZ(2), detailPopoverZ(2)]).toEqual([35, 36, 37])
    for (let layer = 1; layer < 5; layer += 1) {
      expect(detailPanelZ(layer) - detailPanelZ(layer - 1)).toBe(OVERLAY_LAYER_STEP)
      expect(detailPopoverZ(layer)).toBe(detailPanelZ(layer) + 1)
      expect(detailDismissZ(layer)).toBe(detailPanelZ(layer) - 1)
    }
  })

  it('工具窗层级从 300 起、错位 28px', () => {
    expect(TOOL_LAYER_START).toBe(300)
    expect(TOOL_OFFSET_STEP).toBe(28)
    expect(toolOffsetPx(0)).toBe(0)
    expect(toolOffsetPx(3)).toBe(84)
  })
})

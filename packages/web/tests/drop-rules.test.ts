import { describe, expect, it, vi } from 'vitest'
import { canAcceptCardDrop } from '../src/components/board/drop-rules.ts'

function drop(overrides: Partial<Parameters<typeof canAcceptCardDrop>[0]> = {}) {
  return canAcceptCardDrop({
    sourceKind: 'zephyr-card',
    sourceCardId: 'card-a',
    sourceColumnKey: 'ready',
    targetCardId: 'card-b',
    targetColumnKey: 'ready',
    isTransitionAllowed: () => true,
    ...overrides,
  })
}

describe('canAcceptCardDrop', () => {
  it('rejects anything that is not a card drag', () => {
    expect(drop({ sourceKind: 'zephyr-column' })).toBe(false)
    expect(drop({ sourceKind: undefined })).toBe(false)
  })

  it('rejects a drag without a usable card id', () => {
    expect(drop({ sourceCardId: undefined })).toBe(false)
    expect(drop({ sourceCardId: '' })).toBe(false)
  })

  it('rejects dropping a card onto itself', () => {
    expect(drop({ sourceCardId: 'card-b', targetCardId: 'card-b' })).toBe(false)
  })

  it('accepts a same-column drop without consulting the state machine', () => {
    const isTransitionAllowed = vi.fn(() => false)
    expect(drop({ sourceColumnKey: 'ready', targetColumnKey: 'ready', isTransitionAllowed })).toBe(true)
    expect(isTransitionAllowed).not.toHaveBeenCalled()
  })

  // 回归守卫：跨列投放必须拿「被拖拽的卡」去问「目标列」。
  // 旧实现拿目标卡自己的「可移动到的列」判断（永远不含它所在的列），
  // 导致跨列拖到卡片上恒被拒绝，只能落到列尾。
  it('asks the state machine about the dragged card and the target column', () => {
    const isTransitionAllowed = vi.fn(() => true)
    const accepted = drop({ sourceCardId: 'card-a', sourceColumnKey: 'ready', targetColumnKey: 'dev', isTransitionAllowed })

    expect(accepted).toBe(true)
    expect(isTransitionAllowed).toHaveBeenCalledWith('card-a', 'dev')
  })

  it('rejects a cross-column drop the state machine forbids', () => {
    const isTransitionAllowed = vi.fn(() => false)
    expect(drop({ sourceColumnKey: 'backlog', targetColumnKey: 'done', isTransitionAllowed })).toBe(false)
    expect(isTransitionAllowed).toHaveBeenCalledWith('card-a', 'done')
  })

  it('treats a missing state machine as "same column only"', () => {
    const args = {
      sourceKind: 'zephyr-card',
      sourceCardId: 'card-a',
      sourceColumnKey: 'ready',
      targetCardId: 'card-b',
      targetColumnKey: 'ready' as const,
    }
    expect(canAcceptCardDrop({ ...args, isTransitionAllowed: () => false })).toBe(true)
  })
})

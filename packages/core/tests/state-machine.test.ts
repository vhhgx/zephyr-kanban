import { describe, expect, it } from 'vitest'
import { allowedTargets, assertCanMoveCard, assertCanMoveCardByApproval, canMoveCard, isApprovalExit, DomainError } from '../src/index.js'

describe('state machine', () => {
  it('exposes deterministic targets for each workflow state', () => {
    expect(allowedTargets('ready')).toEqual(['backlog', 'dev'])
    expect(allowedTargets('dev')).toEqual(['ready', 'test'])
    expect(allowedTargets('release')).toEqual(['test', 'done'])
  })

  it('keeps the two approval-only exits out of the public transition matrix', () => {
    // 待审阅列的 ready / done 出口携带必做副作用，只允许审批动作走，矩阵不对外暴露。
    expect(allowedTargets('review')).toEqual(['backlog'])
    expect(canMoveCard({ type: 'requirement', columnKey: 'review' }, 'done')).toBe(false)
    expect(canMoveCard({ type: 'requirement', columnKey: 'review' }, 'ready')).toBe(false)
    expect(canMoveCard({ type: 'requirement', columnKey: 'review' }, 'backlog')).toBe(true)

    expect(isApprovalExit({ type: 'requirement', columnKey: 'review' }, 'done')).toBe(true)
    expect(isApprovalExit({ type: 'requirement', columnKey: 'review' }, 'ready')).toBe(true)
    expect(isApprovalExit({ type: 'requirement', columnKey: 'backlog' }, 'ready')).toBe(false)
    expect(isApprovalExit({ type: 'project', columnKey: 'project' }, 'ready')).toBe(false)

    expect(() => assertCanMoveCardByApproval({ id: 'card-1', type: 'requirement', columnKey: 'review' }, 'ready')).not.toThrow()
    expect(() => assertCanMoveCardByApproval({ id: 'card-1', type: 'requirement', columnKey: 'backlog' }, 'review'))
      .toThrowError(DomainError)
  })

  it('allows a task to enter development', () => {
    expect(canMoveCard({ type: 'task', columnKey: 'ready' }, 'dev')).toBe(true)
  })

  it('rejects a skipped transition with structured evidence', () => {
    expect(() => assertCanMoveCard({ id: 'card-1', type: 'task', columnKey: 'ready' }, 'release'))
      .toThrowError(DomainError)
    try {
      assertCanMoveCard({ id: 'card-1', type: 'task', columnKey: 'ready' }, 'release')
    } catch (error) {
      expect(error).toMatchObject({
        code: 'invalid_transition',
        details: { cardId: 'card-1', from: 'ready', to: 'release' },
      })
    }
  })

  it('keeps the canonical project card fixed', () => {
    expect(canMoveCard({ type: 'project', columnKey: 'project' }, 'backlog')).toBe(false)
    expect(() => assertCanMoveCard({ id: 'project-card', type: 'project', columnKey: 'project' }, 'backlog'))
      .toThrow('Project cards cannot leave the project column')
  })
})

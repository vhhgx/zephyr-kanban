import { describe, expect, it } from 'vitest'
import { allowedTargets, assertCanMoveCard, canMoveCard, DomainError } from '../src/index.js'

describe('state machine', () => {
  it('exposes deterministic targets for each workflow state', () => {
    expect(allowedTargets('ready')).toEqual(['backlog', 'dev'])
    expect(allowedTargets('dev')).toEqual(['ready', 'test'])
    expect(allowedTargets('release')).toEqual(['test', 'done'])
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

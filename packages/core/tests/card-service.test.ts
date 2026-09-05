import { beforeEach, describe, expect, it } from 'vitest'
import { createKanbanCore, DomainError, type KanbanCore } from '../src/index.js'

function ids(): () => string {
  let value = 0
  return () => `id-${++value}`
}

describe('CardService', () => {
  let core: KanbanCore

  beforeEach(() => {
    core = createKanbanCore(':memory:', { id: ids(), now: () => 2_000 })
  })

  it('atomically records a legal transition', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Build the API' })

    const result = core.cards.move(card.id, { toColumnKey: 'dev', requestId: 'request-1' })

    expect(result).toMatchObject({
      replayed: false,
      card: { columnKey: 'dev' },
      transition: { fromColumnKey: 'ready', toColumnKey: 'dev', requestId: 'request-1' },
    })
    const transitionCount = core.database.prepare('SELECT COUNT(*) AS count FROM transitions').get() as { count: number }
    expect(transitionCount.count).toBe(1)
    core.close()
  })

  it('replays the same request without duplicating the transition', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'bug', title: 'Fix the worker' })
    const first = core.cards.move(card.id, { toColumnKey: 'dev', requestId: 'stable-request' })
    const second = core.cards.move(card.id, { toColumnKey: 'dev', requestId: 'stable-request' })

    expect(second.replayed).toBe(true)
    expect(second.transition.id).toBe(first.transition.id)
    const transitionCount = core.database.prepare('SELECT COUNT(*) AS count FROM transitions').get() as { count: number }
    expect(transitionCount.count).toBe(1)
    core.close()
  })

  it('rejects request id reuse for a different action', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const firstCard = core.cards.create({ projectId: project.id, type: 'task', title: 'First' })
    const secondCard = core.cards.create({ projectId: project.id, type: 'task', title: 'Second' })
    core.cards.move(firstCard.id, { toColumnKey: 'dev', requestId: 'request-1' })

    expect(() => core.cards.move(secondCard.id, { toColumnKey: 'dev', requestId: 'request-1' }))
      .toThrowError(DomainError)
    try {
      core.cards.move(secondCard.id, { toColumnKey: 'dev', requestId: 'request-1' })
    } catch (error) {
      expect(error).toMatchObject({ code: 'conflict' })
    }
    core.close()
  })

  it('rolls back an invalid transition without writing history', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Build the API' })

    expect(() => core.cards.move(card.id, { toColumnKey: 'release', requestId: 'request-2' }))
      .toThrowError(DomainError)
    try {
      core.cards.move(card.id, { toColumnKey: 'release', requestId: 'request-2' })
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid_transition' })
    }
    expect(core.repository.getCard(card.id)?.columnKey).toBe('ready')
    const transitionCount = core.database.prepare('SELECT COUNT(*) AS count FROM transitions').get() as { count: number }
    expect(transitionCount.count).toBe(0)
    core.close()
  })

  it('assigns workflow-specific default columns', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const requirement = core.cards.create({ projectId: project.id, type: 'requirement', title: 'Discuss export' })
    const acceptance = core.cards.create({ projectId: project.id, type: 'acceptance', title: 'Verify export' })

    expect(requirement.columnKey).toBe('backlog')
    expect(acceptance.columnKey).toBe('test')
    core.close()
  })

  it('rejects missing projects and empty transition request ids', () => {
    expect(() => core.cards.create({ projectId: 'missing', type: 'task', title: 'Orphan task' }))
      .toThrowError(DomainError)
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Build the API' })
    expect(() => core.cards.move(card.id, { toColumnKey: 'dev', requestId: '   ' }))
      .toThrowError(DomainError)
    expect(() => core.cards.move('missing', { toColumnKey: 'dev', requestId: 'missing-card' }))
      .toThrowError(DomainError)
    core.close()
  })
})

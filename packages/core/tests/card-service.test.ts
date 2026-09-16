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

  it('reorders top-level cards persistently across projects on the global board', () => {
    const atlas = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const boreal = core.projects.create({ name: 'Boreal', path: '/workspace/boreal' })
    const first = core.cards.create({ projectId: atlas.id, type: 'task', title: 'First' })
    const second = core.cards.create({ projectId: boreal.id, type: 'bug', title: 'Second' })
    const third = core.cards.create({ projectId: atlas.id, type: 'task', title: 'Third' })

    core.cards.reorder(third.id, { beforeCardId: second.id })

    expect(core.projects.globalBoard().cards.filter(card => card.columnKey === 'ready').map(card => card.id))
      .toEqual([first.id, third.id, second.id])
    expect(core.repository.listCardChanges(third.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'card.reordered', actor: 'human' }),
    ]))
    core.close()
  })

  it('places a moved card before the requested target and does not reapply placement on replay', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const anchor = core.cards.create({ projectId: project.id, type: 'task', title: 'Anchor' })
    const moving = core.cards.create({ projectId: project.id, type: 'task', title: 'Moving' })
    core.cards.move(anchor.id, { toColumnKey: 'dev', requestId: 'anchor-dev' })

    core.cards.move(moving.id, { toColumnKey: 'dev', beforeCardId: anchor.id, requestId: 'moving-dev' })
    core.cards.reorder(anchor.id, { beforeCardId: moving.id })
    const replay = core.cards.move(moving.id, { toColumnKey: 'dev', beforeCardId: anchor.id, requestId: 'moving-dev' })

    expect(replay.replayed).toBe(true)
    expect(core.projects.globalBoard().cards.filter(card => card.columnKey === 'dev').map(card => card.id))
      .toEqual([anchor.id, moving.id])
    core.close()
  })

  it('soft archives and restores cards without losing their change history', () => {
    const project = core.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Keep history' })
    core.comments.add(card.id, 'Keep this instruction')

    const archived = core.cards.archive(card.id)
    expect(archived.archivedAt).toBe(2_000)
    expect(core.projects.globalBoard().cards.some(item => item.id === card.id)).toBe(false)
    expect(core.repository.listArchivedCards(project.id).map(item => item.id)).toEqual([card.id])

    const restored = core.cards.restore(card.id)
    expect(restored.archivedAt).toBeNull()
    expect(core.comments.list(card.id)[0]?.body).toBe('Keep this instruction')
    expect(core.repository.listCardChanges(card.id).map(change => change.action)).toEqual(expect.arrayContaining([
      'card.archived', 'card.restored',
    ]))
    core.close()
  })
})

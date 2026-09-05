import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, DomainError } from '../src/index.js'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function ids(): () => string {
  let value = 0
  return () => `id-${++value}`
}

describe('SQLite storage', () => {
  it('creates every authoritative MVP table', () => {
    const core = createKanbanCore(':memory:')
    const rows = core.database.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
    `).all() as Array<{ name: string }>
    expect(rows.map(row => row.name)).toEqual(expect.arrayContaining([
      'auth_credentials',
      'cards',
      'columns',
      'comments',
      'executions',
      'knowledge_entries',
      'projects',
      'schema_migrations',
      'tokens',
      'transitions',
      'triggers',
    ]))
    core.close()
  })

  it('persists a complete project board across restart', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-kanban-'))
    temporaryDirectories.push(directory)
    const databaseFile = join(directory, 'kanban.db')
    const first = createKanbanCore(databaseFile, { id: ids(), now: () => 1_000 })
    const project = first.projects.create({ name: 'Atlas', path: join(directory, 'atlas') })
    first.cards.create({ projectId: project.id, type: 'bug', title: 'Repair cache invalidation' })
    first.close()

    const second = createKanbanCore(databaseFile)
    const board = second.projects.board(project.id)
    expect(board.columns).toHaveLength(8)
    expect(board.cards).toHaveLength(2)
    expect(board.cards.find(card => card.type === 'project')).toMatchObject({
      title: 'Atlas',
      columnKey: 'project',
    })
    expect(board.cards.find(card => card.type === 'bug')).toMatchObject({
      title: 'Repair cache invalidation',
      columnKey: 'ready',
    })
    second.close()
  })

  it('enforces one project per normalized path', () => {
    const core = createKanbanCore(':memory:', { id: ids(), now: () => 1_000 })
    core.projects.create({ name: 'First', path: '/workspace/atlas' })
    expect(() => core.projects.create({ name: 'Second', path: '/workspace/atlas' }))
      .toThrowError(DomainError)
    try {
      core.projects.create({ name: 'Second', path: '/workspace/atlas' })
    } catch (error) {
      expect(error).toMatchObject({ code: 'conflict' })
    }
    core.close()
  })
})

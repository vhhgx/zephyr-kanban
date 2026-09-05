import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createServer } from '../src/server/create-server.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'zephyr-server-'))
  directories.push(directory)
  const projectPath = join(directory, 'project')
  mkdirSync(projectPath)
  return { directory, projectPath, databaseFile: join(directory, 'kanban.db') }
}

describe('HTTP server', () => {
  it('serves health and the project board workflow', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })

    const health = await server.inject({ method: 'GET', url: '/api/v1/health' })
    expect(health.json()).toEqual({ status: 'ok', service: 'zephyr-kanban' })

    const createdProject = await server.inject({
      method: 'POST',
      url: '/api/v1/projects',
      payload: { name: 'Atlas', path: projectPath },
    })
    expect(createdProject.statusCode).toBe(201)
    const projectId = (createdProject.json() as { project: { id: string } }).project.id

    const createdCard = await server.inject({
      method: 'POST',
      url: '/api/v1/cards',
      payload: { projectId, type: 'task', title: 'Ship the API' },
    })
    expect(createdCard.statusCode).toBe(201)
    const cardId = (createdCard.json() as { card: { id: string } }).card.id

    const moved = await server.inject({
      method: 'POST',
      url: `/api/v1/cards/${cardId}/transitions`,
      payload: { toColumnKey: 'dev', requestId: 'request-1' },
    })
    expect(moved.statusCode).toBe(200)
    expect(moved.json()).toMatchObject({ card: { columnKey: 'dev' }, replayed: false })

    const board = await server.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/board` })
    expect(board.json()).toMatchObject({ project: { name: 'Atlas' } })
    expect((board.json() as { cards: unknown[] }).cards).toHaveLength(2)
    await server.close()
  })

  it('returns a stable domain error for an invalid project directory', async () => {
    const { directory, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const response = await server.inject({
      method: 'POST',
      url: '/api/v1/projects',
      payload: { name: 'Missing', path: join(directory, 'missing') },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'validation' } })
    await server.close()
  })
})

import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { setup } from '../src/commands/setup.js'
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

function cookieHeader(response: { headers: { readonly ['set-cookie']?: unknown } }): string {
  const raw = response.headers['set-cookie']
  const values = Array.isArray(raw) ? raw.filter(value => typeof value === 'string') : typeof raw === 'string' ? [raw] : []
  return values.map(value => value.split(';')[0]).join('; ')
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

  it('completes remote setup and enforces cookie CSRF before serving the GUI API', async () => {
    const { projectPath, databaseFile } = fixture()
    const setupToken = setup({ database: databaseFile }).setupToken
    expect(setupToken).toBeTypeOf('string')
    const server = await createServer({ databaseFile })
    const remoteAddress = '10.20.30.40'

    const anonymous = await server.inject({ method: 'GET', url: '/api/v1/projects', remoteAddress })
    expect(anonymous.statusCode).toBe(401)

    const configured = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/setup',
      remoteAddress,
      payload: { setupToken, password: 'correct horse battery staple' },
    })
    expect(configured.statusCode).toBe(200)
    expect(configured.headers['set-cookie']).toEqual(expect.arrayContaining([
      expect.stringContaining('zephyr_session='),
      expect.stringContaining('HttpOnly'),
      expect.stringContaining('zephyr_csrf='),
    ]))
    const cookies = cookieHeader(configured)
    const csrf = (configured.json() as { csrfToken: string }).csrfToken

    const rejectedMutation = await server.inject({
      method: 'POST',
      url: '/api/v1/projects',
      remoteAddress,
      headers: { cookie: cookies },
      payload: { name: 'Remote Atlas', path: projectPath },
    })
    expect(rejectedMutation.statusCode).toBe(403)

    const created = await server.inject({
      method: 'POST',
      url: '/api/v1/projects',
      remoteAddress,
      headers: { cookie: cookies, 'x-csrf-token': csrf },
      payload: { name: 'Remote Atlas', path: projectPath },
    })
    expect(created.statusCode).toBe(201)

    const issuedToken = await server.inject({
      method: 'POST',
      url: '/api/v1/tokens',
      remoteAddress,
      headers: { cookie: cookies, 'x-csrf-token': csrf },
      payload: { scopes: ['read', 'approve'], label: 'companion' },
    })
    expect(issuedToken.statusCode).toBe(201)
    expect(issuedToken.json()).toMatchObject({ token: { scopes: ['read', 'approve'], label: 'companion' } })
    await server.close()
  })

  it('renders card and knowledge markdown through the runtime VitePress pipeline', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const created = await server.inject({
      method: 'POST',
      url: '/api/v1/projects',
      payload: { name: 'Docs', path: projectPath },
    })
    const projectId = (created.json() as { project: { id: string } }).project.id

    const rendered = await server.inject({
      method: 'POST',
      url: '/api/v1/markdown/render',
      payload: { markdown: '# Review\n\n- one\n- two' },
    })
    expect(rendered.statusCode).toBe(200)
    expect((rendered.json() as { html: string }).html).toContain('<h1 id="review"')

    const knowledge = await server.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/knowledge/INDEX.md`,
    })
    expect(knowledge.statusCode).toBe(200)
    expect(knowledge.json()).toMatchObject({ file: 'INDEX.md' })
    expect((knowledge.json() as { html: string }).html).toContain('Knowledge Index')
    await server.close()
  })
})

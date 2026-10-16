import { execSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { setup } from '../src/commands/setup.js'
import { createKanbanCore } from '@zephyr-kanban/core'
import { trustedBrowserOrigin } from '../src/server/auth.js'
import { createServer } from '../src/server/create-server.js'

const directories: string[] = []
const httpServers: HttpServer[] = []

afterEach(async () => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  await Promise.all(httpServers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
})

async function bridgeHealthServer(): Promise<string> {
  const server = createHttpServer((request, response) => {
    if (request.headers.authorization !== 'Bearer bridge-secret') {
      response.writeHead(403).end()
      return
    }
    if (request.url === '/health') {
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ service: 'zephyr-kanban-harness-bridge', adapterType: 'harness' }))
      return
    }
    if (request.url === '/execute') {
      request.resume()
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/x-ndjson' })
        response.write(`${JSON.stringify({ kind: 'event', event: { type: 'session', sessionId: 'dsh-integration-session' } })}\n`)
        response.write(`${JSON.stringify({ kind: 'event', event: { type: 'status', status: 'running' } })}\n`)
        response.end(`${JSON.stringify({ kind: 'result', result: { summary: 'Harness integration complete', exitCode: 0, inputTokens: 20, outputTokens: 5, tokenEstimated: true } })}\n`)
      })
      return
    }
    if (request.url === '/stop') {
      request.resume()
      request.on('end', () => {
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ stopped: true }))
      })
      return
    }
    response.writeHead(404).end()
  })
  httpServers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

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
  it('rejects untrusted browser origins for WebSocket routes', () => {
    expect(trustedBrowserOrigin('https://evil.example')).toBe(false)
    expect(trustedBrowserOrigin('http://localhost:4178')).toBe(true)
    expect(trustedBrowserOrigin('capacitor://localhost')).toBe(true)
    expect(trustedBrowserOrigin(undefined)).toBe(true)
  })

  it('does not trust a spoofed X-Forwarded-For loopback address', async () => {
    const { databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const response = await server.inject({
      method: 'GET',
      url: '/api/v1/projects',
      remoteAddress: '10.20.30.40',
      headers: { 'x-forwarded-for': '127.0.0.1' },
    })
    expect(response.statusCode).toBe(401)
    await server.close()
  })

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

  it('creates a version container, assigns a card and releases the batch', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const projectId = ((
      await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Atlas', path: projectPath } })
    ).json() as { project: { id: string } }).project.id

    // 版本容器卡：标题归一化（v1.6 → 1.6.0）并落在待发布列。
    const version = await server.inject({
      method: 'POST',
      url: '/api/v1/cards',
      payload: { projectId, type: 'version', title: 'v1.6' },
    })
    expect(version.statusCode).toBe(201)
    const versionId = (version.json() as { card: { id: string; title: string; columnKey: string } }).card.id
    expect(version.json()).toMatchObject({ card: { title: '1.6.0', columnKey: 'release' } })

    // 普通卡走 dev → test → release 进入待发布，再 PATCH 归入版本容器。
    const taskId = ((
      await server.inject({
        method: 'POST',
        url: '/api/v1/cards',
        payload: { projectId, type: 'task', title: 'Ship the API' },
      })
    ).json() as { card: { id: string } }).card.id
    for (const [column, requestId] of [['dev', 'task-dev'], ['test', 'task-test'], ['release', 'task-release']] as const) {
      const moved = await server.inject({
        method: 'POST',
        url: `/api/v1/cards/${taskId}/transitions`,
        payload: { toColumnKey: column, requestId },
      })
      expect(moved.statusCode).toBe(200)
    }
    const assigned = await server.inject({
      method: 'PATCH',
      url: `/api/v1/cards/${taskId}`,
      payload: { versionCardId: versionId },
    })
    expect(assigned.json()).toMatchObject({ card: { versionCardId: versionId } })

    // 发布：版本卡与本批卡一起进已上线。
    const released = await server.inject({
      method: 'POST',
      url: `/api/v1/cards/${versionId}/release`,
      payload: { requestId: 'release-1' },
    })
    expect(released.statusCode).toBe(200)
    const releasedCards = (released.json() as { cards: { id: string; columnKey: string }[] }).cards
    expect(releasedCards.map(card => card.id).sort()).toEqual([taskId, versionId].sort())
    expect(releasedCards.every(card => card.columnKey === 'done')).toBe(true)

    // 项目卡上留下这次发布的记录。
    const board = ((
      await server.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/board` })
    ).json() as { cards: { type: string; id: string }[] })
    const projectCardId = board.cards.find(card => card.type === 'project')!.id
    const comments = ((
      await server.inject({ method: 'GET', url: `/api/v1/cards/${projectCardId}` })
    ).json() as { comments: { body: string }[] }).comments
    expect(comments.some(comment => comment.body.includes('[发布版本] 1.6.0'))).toBe(true)

    // 重复发布被拒绝；把普通卡指向普通卡也被拒绝（错误信息为中文）。
    const again = await server.inject({
      method: 'POST',
      url: `/api/v1/cards/${versionId}/release`,
      payload: { requestId: 'release-2' },
    })
    expect(again.statusCode).toBe(400)
    expect((again.json() as { error: { message: string } }).error.message).toContain('待发布列')
    const badLink = await server.inject({
      method: 'PATCH',
      url: `/api/v1/cards/${taskId}`,
      payload: { versionCardId: taskId },
    })
    expect(badLink.statusCode).toBe(400)
    expect((badLink.json() as { error: { message: string } }).error.message).toContain('版本容器卡')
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

  it('rejects an invalid structured project review scope', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const created = await server.inject({
      method: 'POST', url: '/api/v1/projects', payload: { name: 'Atlas', path: projectPath },
    })
    const projectId = (created.json() as { project: { id: string } }).project.id

    const response = await server.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/review`,
      payload: { requestId: 'review-1', reviewScope: ['bugs', 'everything'] },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'validation', message: 'Project review scope is invalid' } })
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

    const loggedOut = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      remoteAddress,
      headers: { cookie: cookies, 'x-csrf-token': csrf },
    })
    expect(loggedOut.statusCode).toBe(200)
    const revokedSession = await server.inject({
      method: 'GET', url: '/api/v1/projects', remoteAddress, headers: { cookie: cookies },
    })
    expect(revokedSession.statusCode).toBe(401)
    await server.close()
  })

  it('lets approve-only tokens reject acceptance without resuming source development', async () => {
    const { projectPath, databaseFile } = fixture()
    const core = createKanbanCore(databaseFile)
    const token = core.auth.issue(['read', 'approve'], 'approval-only')
    const project = core.projects.create({ name: 'Approval scope', path: projectPath })
    const source = core.cards.create({ projectId: project.id, type: 'bug', title: 'Fix state', columnKey: 'test' })
    const acceptance = core.cards.create({
      projectId: project.id,
      type: 'acceptance',
      title: 'Verify state',
      columnKey: 'test',
      sourceCardId: source.id,
    })
    core.close()
    const server = await createServer({ databaseFile })

    const rejected = await server.inject({
      method: 'POST',
      url: `/api/v1/cards/${acceptance.id}/reject`,
      remoteAddress: '10.0.0.8',
      headers: { authorization: `Bearer ${token.token}` },
      payload: { requestId: 'approval-only-reject', feedback: 'Need another pass' },
    })
    expect(rejected.statusCode).toBe(200)
    await server.close()

    const inspected = createKanbanCore(databaseFile)
    expect(inspected.repository.getCard(source.id)?.columnKey).toBe('test')
    // 低权限 token 只记录返工重点、不触发 Agent；验收卡照常软归档。
    expect(inspected.repository.getCard(acceptance.id)?.archivedAt).not.toBeNull()
    expect(inspected.workflow.executions(source.id)).toHaveLength(0)
    expect(inspected.comments.list(source.id)).toHaveLength(1)
    inspected.close()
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
      payload: { markdown: '# Review\n\nUse **workspace-write**.\n\n<script>alert(1)</script>' },
    })
    expect(rendered.statusCode).toBe(200)
    const renderedHtml = (rendered.json() as { html: string }).html
    expect(renderedHtml).toContain('<h1 data-zk-source-start="0"')
    expect(renderedHtml).toContain('data-zk-inline-start=')
    expect(renderedHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(renderedHtml).not.toContain('<script>')

    const knowledge = await server.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/knowledge/INDEX.md`,
    })
    expect(knowledge.statusCode).toBe(200)
    expect(knowledge.json()).toMatchObject({ file: 'INDEX.md' })
    expect((knowledge.json() as { html: string }).html).toContain('Knowledge Index')
    await server.close()
  })

  it('renders task list syntax as read-only checkboxes', async () => {
    const { databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const rendered = await server.inject({
      method: 'POST',
      url: '/api/v1/markdown/render',
      payload: { markdown: '- [ ] Target: CONVENTIONS.md\n- [x] 已完成项\n- [] 空框项\n- 普通列表项' },
    })
    expect(rendered.statusCode).toBe(200)
    const html = (rendered.json() as { html: string }).html
    expect(html.match(/task-checkbox/g)).toHaveLength(3)
    expect(html.match(/task-list-item/g)?.length).toBeGreaterThanOrEqual(3)
    expect(html).toContain('is-checked')
    expect(html).toContain('普通列表项')
    expect(html).not.toContain('[ ]')
    await server.close()
  })

  it('reads and updates global settings', async () => {
    const { databaseFile } = fixture()
    const server = await createServer({ databaseFile })

    const initial = await server.inject({ method: 'GET', url: '/api/v1/settings' })
    expect(initial.statusCode).toBe(200)
    expect(initial.json()).toEqual({ settings: { codexSandbox: null, defaultAdapter: null, gitSplitGranularity: 'task', gitGuideDismissed: false, worktreeRetention: 'keep', defaultPermissionModes: {}, preferredFont: null, gitAutoCommitNonWorktree: false, gitCommitTemplate: '{type}({scope}): {title}' } })

    const updated = await server.inject({
      method: 'PUT',
      url: '/api/v1/settings',
      payload: { defaultAdapter: 'kimi' },
    })
    expect(updated.statusCode).toBe(200)
    expect(updated.json()).toEqual({ settings: { codexSandbox: null, defaultAdapter: 'kimi', gitSplitGranularity: 'task', gitGuideDismissed: false, worktreeRetention: 'keep', defaultPermissionModes: {}, preferredFont: null, gitAutoCommitNonWorktree: false, gitCommitTemplate: '{type}({scope}): {title}' } })

    const invalid = await server.inject({
      method: 'PUT',
      url: '/api/v1/settings',
      payload: { gitSplitGranularity: 'nope' },
    })
    expect(invalid.statusCode).toBe(400)
    await server.close()
  })

  it('reports git info for a project, false for non-git directories', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const createdProject = await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Plain', path: projectPath } })
    const projectId = (createdProject.json() as { project: { id: string } }).project.id

    const response = await server.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/git-info` })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ isRepo: false, currentBranch: null, defaultBase: null, devBranch: null })
    await server.close()
  })

  it('lists worktrees and merges a card branch into the dev branch', async () => {
    const { projectPath, databaseFile } = fixture()
    execSync('git init -b main', { cwd: projectPath, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: projectPath, stdio: 'ignore' })
    const server = await createServer({ databaseFile })
    const createdProject = await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Repo', path: projectPath } })
    const projectId = (createdProject.json() as { project: { id: string } }).project.id
    const card = (await server.inject({ method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'Mergeable' } })
      .then(response => response.json()) as { card: { id: string } }).card

    // 造一个带提交的功能分支并关联到卡片
    execSync('git checkout -q -b feat/ZK-1-mergeable', { cwd: projectPath, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit -q --allow-empty -m "feat: merged work"', { cwd: projectPath, stdio: 'ignore' })
    execSync('git checkout -q main', { cwd: projectPath, stdio: 'ignore' })
    await server.inject({ method: 'POST', url: `/api/v1/cards/${card.id}/git-attach`, payload: { branch: 'feat/ZK-1-mergeable' } })

    const list = await server.inject({ method: 'GET', url: '/api/v1/worktrees' })
    expect(list.statusCode).toBe(200)
    const entries = (list.json() as { worktrees: { branch: string; cardId: string; target: string | null; exists: boolean }[] }).worktrees
    expect(entries).toEqual([
      expect.objectContaining({ branch: 'feat/ZK-1-mergeable', cardId: card.id, target: 'main', exists: false }),
    ])

    const merged = await server.inject({ method: 'POST', url: `/api/v1/cards/${card.id}/git-merge` })
    expect(merged.statusCode).toBe(200)
    expect(merged.json()).toMatchObject({ merged: true, branch: 'feat/ZK-1-mergeable', target: 'main' })
    expect(execSync('git log --oneline main', { cwd: projectPath, encoding: 'utf8' })).toContain('feat: merged work')

    // 没有关联分支的卡片删除工作树返回 400
    const plain = ((await server.inject({ method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'Plain' } })
      .then(response => response.json())) as { card: { id: string } }).card
    expect((await server.inject({ method: 'DELETE', url: `/api/v1/cards/${plain.id}/git-worktree` })).statusCode).toBe(400)
    await server.close()
  })

  it('removing a worktree clears every card that shares the branch', async () => {
    const { projectPath, databaseFile } = fixture()
    execSync('git init -b main', { cwd: projectPath, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: projectPath, stdio: 'ignore' })
    const server = await createServer({ databaseFile })
    const projectId = ((await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Shared', path: projectPath } })
      .then(response => response.json())) as { project: { id: string } }).project.id
    const first = ((await server.inject({ method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'A' } })
      .then(response => response.json())) as { card: { id: string } }).card
    const second = ((await server.inject({ method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'B' } })
      .then(response => response.json())) as { card: { id: string } }).card
    for (const card of [first, second]) {
      await server.inject({ method: 'POST', url: `/api/v1/cards/${card.id}/git-attach`, payload: { branch: 'feat/ZK-9-shared' } })
    }

    const removed = await server.inject({ method: 'DELETE', url: `/api/v1/cards/${first.id}/git-worktree` })
    expect(removed.statusCode).toBe(200)
    expect(removed.json()).toMatchObject({ removed: true, clearedCards: 2 })

    const list = await server.inject({ method: 'GET', url: '/api/v1/worktrees' })
    expect((list.json() as { worktrees: unknown[] }).worktrees).toEqual([])
    for (const card of [first, second]) {
      const detail = await server.inject({ method: 'GET', url: `/api/v1/cards/${card.id}` })
      expect((detail.json() as { card: { gitBranch: string | null } }).card.gitBranch).toBeNull()
    }
    await server.close()
  })

  it('rejects remote document imports pointing at private or loopback hosts', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const createdProject = await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Docs', path: projectPath } })
    const projectId = (createdProject.json() as { project: { id: string } }).project.id

    for (const url of ['http://127.0.0.1:4178/spec.md', 'http://192.168.1.10/a.md', 'http://169.254.169.254/latest/meta-data/']) {
      const response = await server.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/document-reviews/remote`,
        payload: { url },
      })
      expect(response.statusCode).toBe(403)
    }
    await server.close()
  })

  it('lists project worktrees and attaches a card to an existing branch', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const createdProject = await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Repo', path: projectPath } })
    const projectId = (createdProject.json() as { project: { id: string } }).project.id
    const owner = (await server.inject({ method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'Owner' } })
      .then(response => response.json()) as { card: { id: string } }).card
    const joiner = (await server.inject({ method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'Joiner' } })
      .then(response => response.json()) as { card: { id: string } }).card

    expect((await server.inject({ method: 'POST', url: `/api/v1/cards/${owner.id}/git-attach`, payload: { branch: 'feat/ZK-1-owner' } })).statusCode).toBe(200)
    expect((await server.inject({ method: 'POST', url: `/api/v1/cards/${joiner.id}/git-attach`, payload: { branch: 'bad name!' } })).statusCode).toBe(400)
    expect((await server.inject({ method: 'POST', url: `/api/v1/cards/${joiner.id}/git-attach`, payload: { branch: 'feat/ZK-1-owner' } })).statusCode).toBe(200)
    // 已有关联分支的卡不能再次加入
    expect((await server.inject({ method: 'POST', url: `/api/v1/cards/${joiner.id}/git-attach`, payload: { branch: 'feat/ZK-2-other' } })).statusCode).toBe(409)

    const list = await server.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/worktrees` })
    expect(list.statusCode).toBe(200)
    expect((list.json() as { worktrees: { branch: string }[] }).worktrees.map(item => item.branch)).toEqual(['feat/ZK-1-owner'])
    await server.close()
  })

  it('serves one global board with editable card hierarchy, checklist and change history', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const createdProject = await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Atlas', path: projectPath } })
    const projectId = (createdProject.json() as { project: { id: string } }).project.id
    const createdCard = await server.inject({
      method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'Parent task' },
    })
    const cardId = (createdCard.json() as { card: { id: string } }).card.id

    const updated = await server.inject({
      method: 'PATCH', url: `/api/v1/cards/${cardId}`,
      payload: { title: 'Edited parent', priority: 'high', tags: ['security', 'p0'] },
    })
    expect(updated.json()).toMatchObject({ card: { priority: 'high', tags: ['security', 'p0'] } })
    await server.inject({ method: 'POST', url: `/api/v1/cards/${cardId}/checklist`, payload: { title: 'Run tests' } })
    await server.inject({ method: 'POST', url: `/api/v1/cards/${cardId}/subtasks`, payload: { title: 'Child task' } })

    const globalBoard = await server.inject({ method: 'GET', url: '/api/v1/board' })
    expect(globalBoard.json()).toMatchObject({ projects: [{ id: projectId }], columns: expect.any(Array) })
    const detail = await server.inject({ method: 'GET', url: `/api/v1/cards/${cardId}` })
    expect(detail.json()).toMatchObject({
      card: { title: 'Edited parent' },
      checklist: [{ title: 'Run tests' }],
      subtasks: [{ title: 'Child task', checklist: [] }],
      changes: expect.arrayContaining([expect.objectContaining({ action: 'card.updated' })]),
    })
    await server.close()
  })

  it('persists card placement through the reorder endpoint', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const createdProject = await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Atlas', path: projectPath } })
    const projectId = (createdProject.json() as { project: { id: string } }).project.id
    const firstResponse = await server.inject({
      method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'First' },
    })
    const secondResponse = await server.inject({
      method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'Second' },
    })
    const firstId = (firstResponse.json() as { card: { id: string } }).card.id
    const secondId = (secondResponse.json() as { card: { id: string } }).card.id

    const reordered = await server.inject({
      method: 'POST', url: `/api/v1/cards/${secondId}/reorder`, payload: { beforeCardId: firstId },
    })
    expect(reordered.statusCode).toBe(200)
    const board = await server.inject({ method: 'GET', url: '/api/v1/board' })
    expect((board.json() as { cards: { id: string; columnKey: string }[] }).cards
      .filter(card => card.columnKey === 'ready').map(card => card.id)).toEqual([secondId, firstId])
    await server.close()
  })

  it('archives cards outside the active board and restores them with history intact', async () => {
    const { projectPath, databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const createdProject = await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Atlas', path: projectPath } })
    const projectId = (createdProject.json() as { project: { id: string } }).project.id
    const created = await server.inject({ method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'Archive me' } })
    const cardId = (created.json() as { card: { id: string } }).card.id

    expect((await server.inject({ method: 'POST', url: `/api/v1/cards/${cardId}/archive` })).statusCode).toBe(200)
    const active = await server.inject({ method: 'GET', url: '/api/v1/board' })
    expect((active.json() as { cards: { id: string }[] }).cards.some(card => card.id === cardId)).toBe(false)
    const archived = await server.inject({ method: 'GET', url: `/api/v1/cards/archived?projectId=${projectId}` })
    expect(archived.json()).toMatchObject({ cards: [{ id: cardId, archivedAt: expect.any(Number) }] })

    expect((await server.inject({ method: 'POST', url: `/api/v1/cards/${cardId}/restore` })).statusCode).toBe(200)
    const restored = await server.inject({ method: 'GET', url: '/api/v1/board' })
    expect((restored.json() as { cards: { id: string }[] }).cards.some(card => card.id === cardId)).toBe(true)
    await server.close()
  })

  it('configures an external document root and creates an anchored review', async () => {
    const { directory, projectPath, databaseFile } = fixture()
    const docs = join(directory, 'central-docs')
    mkdirSync(docs)
    const filePath = join(docs, 'spec.md')
    writeFileSync(filePath, '# API\n\nAuthenticate every request.')
    const server = await createServer({ databaseFile })
    const createdProject = await server.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Docs', path: projectPath } })
    const projectId = (createdProject.json() as { project: { id: string } }).project.id

    const root = await server.inject({
      method: 'POST', url: `/api/v1/projects/${projectId}/document-roots`, payload: { label: 'Central', path: docs },
    })
    expect(root.statusCode).toBe(201)
    const index = await server.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/document-roots` })
    expect(index.json()).toMatchObject({ files: [{ relativePath: 'spec.md' }] })
    const review = await server.inject({
      method: 'POST', url: `/api/v1/projects/${projectId}/document-reviews`, payload: { filePath },
    })
    expect(review.statusCode).toBe(201)
    expect(review.json()).toMatchObject({ review: { status: 'reviewing' }, markdown: expect.stringContaining('Authenticate') })
    await server.close()
  })

  it('registers, renews and unregisters a live Harness bridge on loopback', async () => {
    const { databaseFile, projectPath } = fixture()
    const bridgeUrl = await bridgeHealthServer()
    const server = await createServer({ databaseFile, adapterLeaseMs: 100 })
    const payload = { registrationId: 'registration-1', bridgeUrl, token: 'bridge-secret' }

    const registered = await server.inject({
      method: 'POST', url: '/api/v1/internal/adapters/harness/register', payload,
    })
    expect(registered.statusCode).toBe(200)
    expect((await server.inject({ method: 'GET', url: '/api/v1/runtime' })).json())
      .toMatchObject({ adapters: [expect.objectContaining({ type: 'harness', available: true })] })

    const projectResponse = await server.inject({
      method: 'POST', url: '/api/v1/projects', payload: { name: 'Harness project', path: projectPath },
    })
    const projectId = (projectResponse.json() as { project: { id: string } }).project.id
    const cardResponse = await server.inject({
      method: 'POST', url: '/api/v1/cards', payload: { projectId, type: 'task', title: 'Run through DSH' },
    })
    const cardId = (cardResponse.json() as { card: { id: string } }).card.id
    expect((await server.inject({
      method: 'POST',
      url: `/api/v1/cards/${cardId}/transitions`,
      payload: { toColumnKey: 'dev', requestId: 'harness-development', adapterType: 'harness', permissionMode: 'default' },
    })).statusCode).toBe(200)
    let card: { columnKey?: string } = {}
    for (let attempt = 0; attempt < 30; attempt += 1) {
      card = ((await server.inject({ method: 'GET', url: `/api/v1/cards/${cardId}` })).json() as { card: { columnKey: string } }).card
      if (card.columnKey === 'test') break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(card.columnKey).toBe('test')
    expect(((await server.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/executions` })).json() as {
      executions: { adapterType: string; sessionId: string; status: string }[]
    }).executions).toContainEqual(expect.objectContaining({
      adapterType: 'harness', sessionId: 'dsh-integration-session', status: 'succeeded',
    }))

    expect((await server.inject({
      method: 'POST', url: '/api/v1/internal/adapters/harness/register', payload,
    })).statusCode).toBe(200)
    expect((await server.inject({
      method: 'POST', url: '/api/v1/internal/adapters/harness/unregister', payload: { registrationId: 'wrong' },
    })).json()).toEqual({ unregistered: false })
    expect((await server.inject({
      method: 'POST', url: '/api/v1/internal/adapters/harness/unregister', payload: { registrationId: 'registration-1' },
    })).json()).toEqual({ unregistered: true })
    expect((await server.inject({ method: 'GET', url: '/api/v1/runtime' })).json())
      .toMatchObject({ adapters: [] })
    await server.close()
  })

  it('expires a Harness registration that stops renewing its loopback lease', async () => {
    const { databaseFile } = fixture()
    const bridgeUrl = await bridgeHealthServer()
    const server = await createServer({ databaseFile, adapterLeaseMs: 30 })
    await server.inject({
      method: 'POST',
      url: '/api/v1/internal/adapters/harness/register',
      payload: { registrationId: 'short-lease', bridgeUrl, token: 'bridge-secret' },
    })
    await new Promise(resolve => setTimeout(resolve, 60))
    expect((await server.inject({ method: 'GET', url: '/api/v1/runtime' })).json()).toMatchObject({ adapters: [] })
    await server.close()
  })

  it('rejects non-loopback and non-loopback-URL Harness registrations', async () => {
    const { databaseFile } = fixture()
    const server = await createServer({ databaseFile })
    const remote = await server.inject({
      method: 'POST',
      url: '/api/v1/internal/adapters/harness/register',
      remoteAddress: '10.0.0.8',
      payload: { registrationId: 'remote', bridgeUrl: 'http://127.0.0.1:1', token: 'secret' },
    })
    expect(remote.statusCode).toBe(401)
    const externalUrl = await server.inject({
      method: 'POST',
      url: '/api/v1/internal/adapters/harness/register',
      payload: { registrationId: 'external', bridgeUrl: 'https://example.com/bridge', token: 'secret' },
    })
    expect(externalUrl.statusCode).toBe(400)
    await server.close()
  })

  it('reserves filesystem-bearing project and document-root configuration for admin tokens', async () => {
    const { directory, projectPath, databaseFile } = fixture()
    const core = createKanbanCore(databaseFile)
    const writer = core.auth.issue(['read', 'write', 'terminal'], 'writer')
    const admin = core.auth.issue(['admin'], 'administrator')
    core.close()
    const server = await createServer({ databaseFile })
    const remoteAddress = '10.0.0.9'

    const writerProject = await server.inject({
      method: 'POST', url: '/api/v1/projects', remoteAddress,
      headers: { authorization: `Bearer ${writer.token}` },
      payload: { name: 'Escalated root', path: '/' },
    })
    expect(writerProject.statusCode).toBe(403)
    const adminProject = await server.inject({
      method: 'POST', url: '/api/v1/projects', remoteAddress,
      headers: { authorization: `Bearer ${admin.token}` },
      payload: { name: 'Controlled project', path: projectPath },
    })
    expect(adminProject.statusCode).toBe(201)
    const projectId = (adminProject.json() as { project: { id: string } }).project.id

    const writerRoot = await server.inject({
      method: 'POST', url: `/api/v1/projects/${projectId}/document-roots`, remoteAddress,
      headers: { authorization: `Bearer ${writer.token}` },
      payload: { label: 'Outside', path: directory },
    })
    expect(writerRoot.statusCode).toBe(403)
    const adminRoot = await server.inject({
      method: 'POST', url: `/api/v1/projects/${projectId}/document-roots`, remoteAddress,
      headers: { authorization: `Bearer ${admin.token}` },
      payload: { label: 'Controlled docs', path: directory },
    })
    expect(adminRoot.statusCode).toBe(201)
    await server.close()
  })

  it('reserves dangerous default permission modes for loopback or admin callers', async () => {
    const { databaseFile } = fixture()
    const core = createKanbanCore(databaseFile)
    const writer = core.auth.issue(['read', 'write'], 'writer')
    const admin = core.auth.issue(['admin'], 'administrator')
    core.close()
    const server = await createServer({ databaseFile })
    const remoteAddress = '10.0.0.10'

    // 把危险档写成默认值等价于让之后每次执行都无沙箱运行，write scope 不够
    const writerDanger = await server.inject({
      method: 'PUT', url: '/api/v1/settings', remoteAddress,
      headers: { authorization: `Bearer ${writer.token}` },
      payload: { defaultPermissionModes: { codex: 'danger-full-access' } },
    })
    expect(writerDanger.statusCode).toBe(403)
    const writerSandbox = await server.inject({
      method: 'PUT', url: '/api/v1/settings', remoteAddress,
      headers: { authorization: `Bearer ${writer.token}` },
      payload: { codexSandbox: 'danger-full-access' },
    })
    expect(writerSandbox.statusCode).toBe(403)

    // 非危险档不受限制
    const writerSafe = await server.inject({
      method: 'PUT', url: '/api/v1/settings', remoteAddress,
      headers: { authorization: `Bearer ${writer.token}` },
      payload: { defaultPermissionModes: { codex: 'workspace-write' }, defaultAdapter: 'codex' },
    })
    expect(writerSafe.statusCode).toBe(200)
    expect((writerSafe.json() as { settings: { defaultPermissionModes: unknown } }).settings.defaultPermissionModes)
      .toEqual({ codex: 'workspace-write' })

    // admin 令牌可以写入
    const adminDanger = await server.inject({
      method: 'PUT', url: '/api/v1/settings', remoteAddress,
      headers: { authorization: `Bearer ${admin.token}` },
      payload: { defaultPermissionModes: { codex: 'danger-full-access' } },
    })
    expect(adminDanger.statusCode).toBe(200)

    // 回环请求（无令牌）同样可以写入
    const loopbackDanger = await server.inject({
      method: 'PUT', url: '/api/v1/settings',
      payload: { codexSandbox: 'danger-full-access' },
    })
    expect(loopbackDanger.statusCode).toBe(200)
    await server.close()
  })

  it('rejects an illegal worktree base before it reaches git', async () => {
    const { databaseFile, projectPath } = fixture()
    const core = createKanbanCore(databaseFile)
    const project = core.projects.create({ name: 'Branchy', path: projectPath })
    core.knowledge.initialize(project.id)
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Based' })
    core.close()
    const server = await createServer({ databaseFile })

    const badBase = await server.inject({
      method: 'POST', url: `/api/v1/cards/${card.id}/transitions`,
      payload: { toColumnKey: 'dev', requestId: 'bad-base', gitIsolation: 'worktree', gitBase: '--upload-pack=evil' },
    })
    expect(badBase.statusCode).toBe(400)
    expect((badBase.json() as { error: { message: string } }).error.message).toContain('分支名不合法')

    const badBranch = await server.inject({
      method: 'POST', url: `/api/v1/cards/${card.id}/transitions`,
      payload: { toColumnKey: 'dev', requestId: 'bad-branch', gitIsolation: 'worktree', gitBranch: 'release/..' },
    })
    expect(badBranch.statusCode).toBe(400)
    await server.close()
  })
})

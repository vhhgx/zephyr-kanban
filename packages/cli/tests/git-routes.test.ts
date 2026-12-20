import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentAdapter, GitAction, GitSnapshot } from '@zephyr-kanban/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from '../src/server/create-server.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close()
})

async function fixture(adapter?: AgentAdapter) {
  const dir = mkdtempSync(join(tmpdir(), 'zephyr-git-http-'))
  const path = join(dir, 'repo')
  mkdirSync(path)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: path, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim()
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Z')
  git('config', 'commit.gpgsign', 'false')
  git('commit', '--allow-empty', '-m', 'initial')
  const server = await createServer({
    databaseFile: join(dir, 'test.db'), adapters: adapter ? [adapter] : [], defaultAdapter: 'test',
  })
  cleanup.push(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }) })
  const post = (url: string, payload: object) => server.inject({ method: 'POST', url: '/api/v1/' + url, payload })
  const get = (url: string) => server.inject({ method: 'GET', url: '/api/v1/' + url })
  const id = (await post('projects', { name: 'Atlas', path })).json().project.id as string
  const base = 'projects/' + id
  const route = base + '/git'
  const read = async () => (await get(route)).json().repo as GitSnapshot
  const act = async (action: GitAction, before?: GitSnapshot) => post(route + '/actions', { action, version: (before ?? await read()).version })
  return { server, git, path, get, post, id, route, base, read, act }
}

describe('project Git HTTP API', () => {
  it('separates unique uncommitted paths, linked worktrees and review branches without checkouts', async () => {
    const { git, path, post, get, id } = await fixture()
    git('add', '.')
    git('commit', '--allow-empty', '-m', 'board knowledge files')
    git('checkout', '-b', 'fix/only')
    writeFileSync(join(path, 'from branch'), 'branch')
    git('add', 'from branch')
    git('commit', '-m', 'delivery')
    git('checkout', 'main')
    const card = (await post('cards', { projectId: id, type: 'task', title: 'Review', body: 'private-test-field' })).json().card
    expect((await post('cards/' + card.id + '/git-attach', { branch: 'fix/only' })).statusCode).toBe(200)
    const nested = join(path, '..', 'temp tree')
    git('worktree', 'add', '--detach', nested, 'HEAD')
    writeFileSync(join(nested, 'pending.txt'), 'draft')
    writeFileSync(join(path, 'both'), 'index')
    git('add', 'both')
    writeFileSync(join(path, 'both'), 'worktree')
    writeFileSync(join(path, 'untracked'), 'draft')
    mkdirSync(join(path, '.zephyr'), { recursive: true })
    writeFileSync(join(path, '.zephyr', 'private-overview.md'), 'board data')
    const result = await get('projects/overview')
    expect(result.statusCode, result.body).toBe(200)
    expect(result.body).not.toContain('private-test-field')
    expect(result.json().projects[0].repos[0].workspaces).toMatchObject([
      { branch: 'main', kind: 'primary', changes: { total: 2, staged: 1, unstaged: 1, untracked: 1, internal: 1 } },
      { branch: null, kind: 'worktree', path: nested, changes: { total: 1 } },
      { branch: 'fix/only', kind: 'branch', path: null, changes: null, base: 'main', committed: 1, ahead: 1, behind: 0, cards: [{ id: card.id }] },
    ])
    expect((await get('worktrees')).json().worktrees).toContainEqual(expect.objectContaining({ branch: 'fix/only', exists: false, target: 'main', ahead: 1 }))
    expect(git('branch', '--show-current')).toBe('main')
  })

  it('keeps missing, non-Git and unborn repos separate, including multiple repositories', async () => {
    const { path, post, get, id } = await fixture()
    for (const name of ['missing','plain','empty']) {
      const dir = join(path, '..', name)
      mkdirSync(dir)
      if (name !== 'plain') execFileSync('git', ['init', '-b', 'empty'], { cwd: dir })
      const created = await post(name === 'plain' ? 'projects' : 'admin/systems/' + id + '/saveRepo', { name, path: dir })
      expect(created.statusCode, created.body).toBeLessThan(300)
      if (name === 'missing') rmSync(dir, { recursive: true })
    }
    const response = await get('projects/overview')
    expect(response.json().projects.find((p: { name: string }) => p.name === 'plain').repos).toMatchObject([
      { git: 'plain', workspaces: [{ head: null }] },
    ])
    expect(response.json().projects.find((p: { id: string }) => p.id === id).repos).toMatchObject([
      { git: 'ready', workspaces: [{ branch: 'main' }] },
      { git: 'missing', workspaces: [{ changes: null }] },
      { git: 'ready', workspaces: [{ head: null, branch: 'empty' }] },
    ])
  })

  it('initializes only the selected directory on main without staging or committing', async () => {
    const { path, post, get, route } = await fixture()
    const plain = join(path, '..', 'plain')
    mkdirSync(plain)
    writeFileSync(join(plain, 'notes'), 'existing')
    const id = (await post('projects', { name: 'Plain', path: plain })).json().project.id
    const git = 'projects/' + id + '/git'
    expect((await get(git + '-info')).json().isRepo).toBe(false)
    expect((await get(git)).json().repo).toBeNull()
    expect((await post(route + '/init?repoId=' + id, {})).statusCode).toBe(404)
    const response = await post(git + '/init?repoId=' + id, { path, branch: 'other' })
    expect(response.statusCode, response.body).toBe(200)
    const repo = (await get(git)).json().repo as GitSnapshot
    expect((await get(git + '-info')).json()).toMatchObject({ isRepo: true, unborn: true, currentBranch: 'main', defaultBase: null })
    expect(repo).toMatchObject({ root: plain, head: null, current: 'main', remotes: [] })
    expect(repo.files).toContainEqual({ path: 'notes', staged: '', unstaged: '?', conflict: false })
    expect(repo.files.every(file => !file.staged)).toBe(true)
    expect((await post(git + '/init', {})).statusCode).toBe(409)
  })

  it('targets only registered repositories of the selected project, including previews, Git writes and history', async () => {
    const { server, path, post, id, base, route, get, read, act } = await fixture()
    const apiDir = join(path, '..', 'api')
    mkdirSync(apiDir)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: apiDir, stdio: 'pipe' })
    git('init', '-b', 'backend')
    git('-c', 'user.email=test@example.com', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'backend only')
    const saved = await post('admin/systems/' + id + '/saveRepo', { name: 'API', path: apiDir, devBranch: 'backend' })
    expect(saved.statusCode, saved.body).toBe(200)
    const repos = (await get(base + '/repositories?status=1')).json().repos
    expect(repos).toMatchObject([{ id, isPrimary: true }, { name: 'API', isPrimary: false, modules: 1 }])
    const scope = '?repoId=' + repos[1].id
    expect((await get(base + '/git-info' + scope)).json()).toMatchObject({ defaultBase: 'backend', currentBranch: 'backend' })
    const modules = (await get('projects')).json().projects[0].moduleOptions
    const secondary = modules.find((m: { repoId: string }) => m.repoId === repos[1].id)
    const task = (await post('cards', { projectId: id, type: 'task', title: 'API task' })).json().card
    const url = 'cards/' + task.id
    expect((await get(url)).json().canSetScope).toBe(true)
    const patch = (repoScope: string[]) => server.inject({
      method: 'PATCH', url: '/api/v1/' + url, payload: { repoScope, expectedUpdatedAt: task.updatedAt },
    })
    expect((await patch([secondary.id])).json().card.repoScope).toEqual([secondary.id])
    expect((await patch([])).statusCode).toBe(409)
    const snapshot = (await get(route + scope)).json().repo
    expect(snapshot).toMatchObject({ current: 'backend', root: apiDir, devBranch: 'backend' })
    const action = { type: 'create', name: 'fix', mode: 'switch', track: false, base: 'refs/heads/backend' }
    const switched = await post(route + '/actions' + scope, { action, version: snapshot.version })
    expect(switched.statusCode, switched.body).toBe(200)
    expect((await get(route + scope)).json().repo.current).toBe('fix')
    expect((await read()).current).toBe('main')
    const history = await get(route + '/history' + scope + '&ref=refs/heads/fix')
    expect(history.json().commits[0].subject).toBe('backend only')
    const create = { type: 'create', mode: 'worktree', name: 'same', track: false } as const
    expect((await post(route + '/actions' + scope, {
      action: { ...create, base: 'refs/heads/backend' }, version: (await get(route + scope)).json().repo.version,
    })).statusCode).toBe(200)
    expect((await act({ ...create, base: 'refs/heads/main' })).statusCode).toBe(200)
    const otherTask = (await post('cards', { projectId: id, type: 'task', title: 'UI task' })).json().card
    for (const card of [task, otherTask]) {
      const attached = await post('cards/' + card.id + '/git-attach', { branch: 'same' })
      expect(attached.statusCode, attached.body).toBe(200)
    }
    expect((await get(url)).json().canSetScope).toBe(false)
    const trees = (await get('worktrees')).json().worktrees
    expect(trees).toHaveLength(2)
    expect(trees).toEqual(expect.arrayContaining([
      expect.objectContaining({ cardId: task.id, repoId: secondary.repoId, repoName: 'API' }),
      expect.objectContaining({ cardId: otherTask.id, repoId: id, repoName: 'Atlas' }),
    ]))
    const another = join(path, '..', 'other')
    mkdirSync(another)
    const outside = (await post('projects', { name: 'Other', path: another })).json().project.id
    expect((await get('projects/' + outside + '/git' + scope)).statusCode).toBe(404)
    expect((await get(route + '?repoId=' + encodeURIComponent(apiDir))).statusCode).toBe(404)
    expect((await post(route + '/actions?repoId=missing', { action, version: (await read()).version })).statusCode).toBe(404)
    expect((await read()).current).toBe('main')
  })

  it('selects paths by pinned revisions and validates patch URLs before invoking git diff', async () => {
    const { get, route, git, path } = await fixture()
    git('checkout', '-b', 'dev')
    const file = '部分 + #1.md'
    writeFileSync(join(path, file), 'first line\n')
    git('add', '--', file)
    git('commit', '-m', 'delivery')
    const diff = (await get(route + '/compare?source=refs/heads/dev&target=refs/heads/main')).json()
    expect(diff).toMatchObject({ files: 1, fileList: [{ path: file, additions: 1, deletions: 0 }] })
    const query = { kind: 'compare', sourceOid: diff.sourceOid, targetOid: diff.targetOid }
    const patch = (params: Record<string, string>) => get(route + '/patch?' + new URLSearchParams(params))
    expect((await patch({ ...query, path: file })).json().patch).toContain('+first line')
    expect((await patch({ kind: 'commit', oid: diff.sourceOid })).json().fileList).toEqual(diff.fileList)
    for (const invalid of [{ path: '../secret' }, { path: '/tmp/outside' }, { previousPath: file },
      { sourceOid: 'HEAD^' }, { targetOid: '--help' }, { offset: '-1' }, { offset: '1.5' }]) {
      expect((await patch({ ...query, ...invalid })).statusCode).toBe(400)
    }
  })

  it('invalidates git-info, verifies the preview and prevents a stale UI from switching branches', async () => {
    const { get, post, git, route, base, read, act } = await fixture()
    expect((await get(base + '/git-info')).json().currentBranch).toBe('main')
    const before = await read()
    const created = await act({ type: 'create', name: 'dev', mode: 'switch', track: false, base: 'refs/heads/main' }, before)
    expect(created.statusCode).toBe(200)
    expect((await get(base + '/git-info')).json().currentBranch).toBe('dev')
    expect((await act({ type: 'switch', name: 'main' }, before)).statusCode).toBe(409)
    expect((await act({ type: 'dev', name: 'dev' })).statusCode).toBe(200)
    expect((await get(base + '/git-info')).json().devBranch).toBe('dev')
    git('commit', '--allow-empty', '-m', 'another commit')
    const comparison = await get(route + '/compare?source=refs/heads/dev&target=refs/heads/main')
    expect(comparison.json()).toMatchObject({ count: 1, conflicts: [] })
    const { sourceOid, targetOid } = comparison.json()
    const merge = { type: 'merge', source: 'refs/heads/dev', target: 'main', sourceOid, targetOid, strategy: 'ff-only' } as const
    expect((await act({ ...merge, targetOid: sourceOid })).statusCode).toBe(409)
    const merged = await act(merge)
    expect(merged.statusCode, merged.body + git('status', '--porcelain')).toBe(200)
    expect(git('rev-parse', 'main')).toBe(sourceOid)
    const history = (await get(route + '/history?ref=refs/heads/main')).json()
    expect(history.commits).toHaveLength(2)
    expect((await get(route + '/patch?kind=commit&oid=' + sourceOid)).json().patch).toContain('another commit')
    expect((await get(route + '/patch?kind=arbitrary')).statusCode).toBe(400)
    expect((await get(route + '/compare?source=--help&target=--all')).statusCode).toBe(400)
    expect((await post(route + '/actions', { action: { type: 'reset' }, version: (await read()).version })).statusCode).toBe(400)
    expect((await get('projects/missing/git')).statusCode).toBe(404)
  })

  it('makes manually created worktrees reusable and clears all card bindings on safe removal', async () => {
    const { post, get, id, base, read, act } = await fixture()
    const name = 'feature/checkout'
    expect((await act({ type: 'create', name, mode: 'worktree', track: false, base: 'refs/heads/main' })).statusCode).toBe(200)
    const trees = (await get(base + '/worktrees')).json().worktrees
    expect(trees).toMatchObject([{ branch: name, available: true, cardId: null }])
    for (const title of ['checkout', 'test checkout']) {
      const card = (await post('cards', { projectId: id, type: 'task', title })).json().card
      const joined = await post('cards/' + card.id + '/git-attach', { branch: name })
      expect(joined.json().card.worktreePath).toBe(trees[0].worktreePath)
    }
    expect((await read()).cards).toHaveLength(2)
    expect((await act({ type: 'remove-worktree', name })).statusCode).toBe(200)
    expect((await read()).cards).toHaveLength(0)
    expect((await read()).refs.some(r => r.name === name)).toBe(true)
  })

  it('uses only staged changes and read-only mode to draft a message without a commit', async () => {
    const run = vi.fn<AgentAdapter['run']>().mockResolvedValue({
      sessionId: 'draft', completed: Promise.resolve({ summary: 'feat: 新增测试\nextra', exitCode: 0, inputTokens: 0, outputTokens: 0, tokenEstimated: false }),
    })
    const { post, path, git, route, read } = await fixture({ type: 'test', permissionModes: ['read-only'], run, resume: vi.fn(), stop: vi.fn() })
    writeFileSync(join(path, 'example'), 'staged line')
    git('add', 'example')
    writeFileSync(join(path, 'example'), 'private unstaged line')
    const result = await post(route + '/message', { version: (await read()).version })
    expect(result.json()).toEqual({ message: 'feat: 新增测试', truncated: false })
    const [task, , context] = run.mock.calls[0]!
    expect(task.permissionMode).toBe('read-only')
    expect(context.prompt).toContain('staged line')
    expect(context.prompt).not.toContain('private unstaged line')
    expect(git('rev-list', '--count', 'HEAD')).toBe('1')
  })

  it('redacts configured credentials in responses and requires authorization for writes', async () => {
    const { server, git, read, route } = await fixture()
    git('remote', 'add', 'origin', 'https://example:secret@example.org/project.git')
    expect(JSON.stringify(await read())).not.toContain('secret')
    const response = await server.inject({
      method: 'POST', url: '/api/v1/' + route + '/actions', remoteAddress: '192.168.10.2',
      payload: { action: { type: 'remove-remote', name: 'origin' }, version: (await read()).version },
    })
    expect([401, 403]).toContain(response.statusCode)
    expect(git('remote')).toBe('origin')
  })
})

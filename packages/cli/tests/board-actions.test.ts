import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git, type AgentAdapter, type Card } from '@zephyr-kanban/core'
import { afterEach, expect, it } from 'vitest'
import { createServer } from '../src/server/create-server.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close()
})

async function setup(adapters: AgentAdapter[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'zephyr-intake-'))
  const server = await createServer({ databaseFile: join(dir, 'board.db'), adapters, defaultAdapter: 'demo' })
  cleanup.push(async () => {
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const get = (path: string) => server.inject({ method: 'GET', url: '/api/v1/' + path })
  const post = (path: string, payload: object) => server.inject({ method: 'POST', url: '/api/v1/' + path, payload })
  const assign = (card: Card, projectId?: string | null) =>
    server.inject({
      method: 'PUT',
      url: '/api/v1/cards/' + card.id + '/project',
      payload: { expectedUpdatedAt: card.updatedAt, projectId },
    })
  const project = async (name: string) => {
    const path = join(dir, name)
    mkdirSync(path)
    return (await post('projects', { name, path })).json().project.id as string
  }
  return { get, post, assign, project, dir }
}

it('does not infer project membership from the first, only or most recent project', async () => {
  const { get, post, assign, project } = await setup()
  const first = await project('Music')
  const input = { type: 'requirement', title: '紧凑看板', body: '从全局 Agent 形成需求' }
  const global: Card = (await post('cards', input)).json().card
  expect(global).toMatchObject({ projectId: null, mode: 'development', columnKey: 'backlog' })
  const next = await project('Office')
  const explicit = (await post('cards', { ...input, projectId: null })).json().card
  expect(explicit.projectId).toBeNull()
  expect((await get('projects/' + first + '/board')).json().cards).toHaveLength(1)
  expect((await get('projects/' + next + '/board')).json().cards).toHaveLength(1)
  expect((await get('board')).json().cards).toHaveLength(4)
  expect((await get('cards/' + global.id)).json().canAssign).toBe(true)
  expect((await assign(global)).statusCode).toBe(400)
  expect((await assign(global, 'missing')).statusCode).toBe(400)
  const assigned = (await assign(global, next)).json().card
  expect(assigned).toMatchObject({ id: global.id, projectId: next, body: input.body })
  expect((await assign({ ...global, updatedAt: -1 }, first)).statusCode).toBe(409)
  expect((await assign(assigned, null)).json().card.projectId).toBeNull()
  expect(
    (await get('cards/' + global.id)).json().changes.filter((c: { action: string }) => c.action === 'card.assigned'),
  ).toHaveLength(2)
  expect((await post('cards', { ...input, type: 'version' })).statusCode).toBe(400)
  expect((await post('cards', { ...input, mode: 'fake' })).statusCode).toBe(400)
  expect((await post('cards', { ...input, repoScope: [first] })).statusCode).toBe(400)
  expect((await post('cards', { ...input, projectId: '', mode: 'development' })).statusCode).toBe(400)
})

it('keeps external acceptance on the original unassigned card, with no implicit release or Agent execution', async () => {
  const { get, post, assign, project } = await setup()
  const projectId = await project('Other')
  const req = (await post('cards', { type: 'requirement', title: '看板卡片显示' })).json().card
  const path = 'cards/' + req.id
  const move = (toColumnKey: string, requestId: string) =>
    post(path + '/transitions', { toColumnKey, requestId, triggeredBy: 'manual' })
  const result = await move('test', 'manual-test')
  expect(result.statusCode, result.body).toBe(200)
  expect(result.json()).toMatchObject({ card: { id: req.id, projectId: null, columnKey: 'test' }, trigger: null })
  expect((await move('test', 'manual-test')).json().replayed).toBe(true)
  expect((await assign(result.json().card, projectId)).statusCode).toBe(409)
  expect((await move('release', 'release')).statusCode).not.toBe(200)
  const detail = (await get(path)).json()
  expect(detail.card.columnKey).toBe('test')
  expect(detail.executions).toHaveLength(0)
  expect(detail.transitions).toHaveLength(1)
  expect((await move('backlog', 'return-to-pool')).json().card).toMatchObject({ projectId: null, columnKey: 'backlog' })
  expect((await get(path)).json().canAssign).toBe(true)
})

it('keeps the history but drops a stale acceptance from notifications and blocks stale actions until retest', async () => {
  const { get, post, project } = await setup()
  const projectId = await project('Cookbook')
  const source: Card = (await post('cards', { projectId, type:'bug', title:'Review item', columnKey:'test' })).json().card
  const make = async (sourceCardId?: string): Promise<Card> =>
    (await post('cards', { projectId, type:'acceptance', title:'Check', sourceCardId })).json().card
  const check = await make(source.id)
  const standalone = await make()
  const pending = async () => (await get('notifications')).json().notifications.map((n: { card: Card }) => n.card.id)
  const move = (toColumnKey: string) => post('cards/' + source.id + '/transitions', { toColumnKey, requestId: toColumnKey })
  expect(await pending()).toContain(check.id)
  expect((await move('release')).statusCode).toBe(200)
  const path = 'cards/' + check.id
  expect((await get(path)).json().card).toMatchObject({ inactiveAcceptance: true, archivedAt: null })
  expect((await get('board')).json().cards.find((c: Card) => c.id === check.id).inactiveAcceptance).toBe(true)
  expect(await pending()).toEqual([standalone.id])
  expect((await get(path + '/delivery')).statusCode).toBe(409)
  expect((await post(path + '/approve', { requestId: 'stale' })).statusCode).toBe(409)
  expect((await post(path + '/reject', { requestId: 'stale2', feedback: 'Skip' })).statusCode).toBe(409)
  expect((await get('cards/' + source.id)).json()).toMatchObject({ card: { columnKey:'release' }, comments: [] })
  expect((await move('test')).statusCode).toBe(200)
  expect((await get(path)).json().card.inactiveAcceptance).toBeUndefined()
  expect(await pending()).toContain(check.id)
  expect((await post(path + '/approve', { requestId: 'retested' })).statusCode).toBe(409)
  const { trial } = (await get(path + '/delivery')).json().plan
  expect((await post(path + '/approve/trial', { version:trial.version, method:'external', note:'Verified manually in test' })).statusCode).toBe(200)
  expect((await post(path + '/approve', { requestId: 'retested' })).statusCode).toBe(200)
  expect(await pending()).toEqual([standalone.id])
})

it('reviews and splits an imported work document with zero projects and no coding CLI', async () => {
  const { get, post } = await setup()
  const input = { type: 'requirement', mode: 'work', title: '双十一', body: '- [ ] 确定预算\n- [ ] 核对物料' }
  const goal = (await post('cards', input)).json().card
  const path = 'cards/' + goal.id
  const action = (name: string, expectedUpdatedAt?: number) =>
    post(path + '/board-action', { action: name, expectedUpdatedAt })
  expect((await action('split')).statusCode).toBe(400)
  expect((await action('not-an-action', goal.updatedAt)).statusCode).toBe(400)
  expect((await action('recheck', goal.updatedAt)).statusCode).toBe(400)
  const review = await post(path + '/transitions', { requestId: 'review', toColumnKey: 'review' })
  expect(review.json().trigger).toBeNull()
  const approval = await action('checklist', review.json().card.updatedAt)
  expect(approval.statusCode, approval.body).toBe(200)
  expect(approval.json().todos).toMatchObject([
    { projectId: null, mode: 'work', title: '确定预算', columnKey: 'ready', sourceCardId: goal.id },
    { projectId: null, mode: 'work', title: '核对物料', columnKey: 'ready', sourceCardId: goal.id },
  ])
  expect((await get('board')).json().projects).toHaveLength(0)
  expect((await get('board')).json().cards).toHaveLength(3)
  expect((await action('checklist', approval.json().card.updatedAt)).statusCode).toBe(409)
})

it('rechecks only the requested finding via a selected read-only CLI and creates exactly one acceptance', async () => {
  const calls: string[] = []
  const assistant: AgentAdapter = {
    type: 'inspector',
    permissionModes: ['read-only'],
    async run(task, cwd, context) {
      calls.push(cwd)
      expect(task.boardAnalysis).toBe('recheck')
      expect(task.permissionMode).toBe('read-only')
      expect(context.prompt).toContain('未判空')
      expect(context.prompt).not.toContain('排序错误')
      const conclusion = {
        verdict: 'fixed',
        reason: '已使用空串兜底',
        evidence: [{ file: 'example.ts', line: 1, quote: 'return (value ?? "").trim()' }],
      }
      return {
        sessionId: 'isolated',
        completed: Promise.resolve({
          summary: '<<<BUG_RECHECK>>>' + JSON.stringify(conclusion) + '<<<END_BUG_RECHECK>>>',
          exitCode: 0,
          inputTokens: 10,
          outputTokens: 5,
          tokenEstimated: false,
        }),
      }
    },
    async resume() {
      throw Error('must not resume')
    },
    async stop() {},
  }
  const { dir, get, post, project } = await setup([
    assistant,
    { ...assistant, type: 'demo', permissionModes: ['auto'] },
  ])
  const projectId = await project('Portal')
  const root = join(dir, 'Portal')
  git(root, 'init', '-b', 'main')
  const file = join(root, 'example.ts')
  writeFileSync(file, 'return value.trim()')
  git(root, 'add', 'example.ts')
  git(
    root,
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'base',
  )
  const cards = async () => (await get('board')).json().cards as Card[]
  const sourceCardId = (await cards()).find((card) => card.type === 'project')!.id
  const finding = async (title: string) =>
    (await post('cards', { projectId, sourceCardId, type: 'bug', title })).json().card as Card
  const bug = await finding('未判空')
  const other = await finding('排序错误')
  writeFileSync(file, 'return (value ?? "").trim()')
  const url = 'cards/' + bug.id + '/board-action'
  const payload = { action: 'recheck', expectedUpdatedAt: bug.updatedAt }
  expect((await post(url, payload)).statusCode).toBe(403)
  expect(calls).toHaveLength(0)
  const execute = () => post(url, { ...payload, adapterType: assistant.type })
  const result = await execute()
  expect(result.statusCode, result.body).toBe(200)
  expect(result.json().card).toMatchObject({ id: bug.id, columnKey: 'test' })
  expect((await execute()).statusCode).toBe(409)
  expect(calls).toEqual([root])
  const board = await cards()
  expect(board.find((card) => card.id === other.id)?.columnKey).toBe('ready')
  expect(board.filter((card) => card.type === 'acceptance')).toMatchObject([
    { sourceCardId: bug.id, columnKey: 'test' },
  ])
})

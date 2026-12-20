import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentAdapter, MemoDraft } from '@zephyr-kanban/core'
import { createServer } from '../src/server/create-server.js'

const draft: MemoDraft = {
  projectId: null, title: '带上雨伞', body: '周六上午出门', pinned: false, checklist: [],
}
const root = '/api/v1/memos'

it('keeps memos out of the board, exports only recent titles there and links a single explicit conversion both ways', async () => {
  const path = mkdtempSync(join(tmpdir(), 'zk-memo-http-'))
  let calls = 0
  const adapter: AgentAdapter = {
    type: 'test', permissionModes: ['read-only'],
    async run(task, cwd, context) {
      calls++
      expect(task).toMatchObject({ permissionMode: 'read-only', boardAnalysis: 'memo' })
      expect(cwd).not.toEqual(path)
      expect(context.prompt).toContain(draft.body)
      const summary = '<<<MEMO_DIGEST>>>{"summary":"准备出门","format":"checklist","items":["查看天气"]}<<<END_MEMO_DIGEST>>>'
      return { sessionId: 'm', completed: Promise.resolve({ summary, exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: true }) }
    },
    async resume() { throw new Error('Memo must not resume a development session') },
    async stop() {},
  }
  const server = await createServer({ databaseFile: ':memory:', adapters: [adapter], defaultAdapter: 'test' })
  try {
    const post = (url: string, payload: object) => server.inject({ method: 'POST', url, payload })
    const get = async (url: string) => (await server.inject({ url })).json()
    const project = (await post('/api/v1/projects', { name: 'Notes', path })).json().project
    const board = await get('/api/v1/board')
    const res = await post(root, { draft, requestId: 'memo-01' })
    expect(res.statusCode).toBe(201)
    const { memo } = res.json()
    const url = root + '/' + memo.id
    expect((await post(root, { draft, requestId: 'memo-01' })).json().memo.id).toBe(memo.id)
    expect((await get(root)).memos).toEqual([memo])
    expect((await get(url)).memo).toEqual(memo)
    const after = await get('/api/v1/board')
    expect(after.cards).toEqual(board.cards)
    expect(after.recentMemos).toEqual([{ id: memo.id, title: draft.title, createdAt: memo.createdAt }])
    const patch = { version: 1, draft: { ...draft, pinned: true, projectId: project.id } }
    const update = () => server.inject({ method: 'PUT', url, payload: patch })
    expect((await update()).json().memo).toMatchObject({ ...patch.draft, version: 2 })
    expect((await update()).statusCode).toBe(409)
    expect(calls).toBe(0)
    const organized = (await post(url + '/analyze', { version: 2 })).json().memo
    expect(organized).toMatchObject({ analysis: '准备出门', checklist: [{ title: '查看天气', completed: false }] })
    expect(calls).toBe(1)
    expect((await post(url + '/archive', { version: 3, archived: true })).json().memo.archivedAt).toBeTypeOf('number')
    expect((await get('/api/v1/board')).recentMemos).toEqual([])
    expect((await post(url + '/convert', { version: 4, mode: 'work' })).statusCode).toBe(409)
    expect((await post(url + '/archive', { version: 4, archived: false })).json().memo.archivedAt).toBeNull()
    const convert = async () => (await post(url + '/convert', { version: 5, mode: 'development' })).json().memo
    const card = (await convert()).convertedCard
    expect((await convert()).convertedCard.id).toEqual(card.id)
    expect((await get('/api/v1/board')).cards).toHaveLength(board.cards.length + 1)
    expect(await get('/api/v1/cards/' + card.id)).toMatchObject({
      sourceMemo: { id: memo.id, title: draft.title },
      card: { type: 'requirement', title: draft.title, projectId: project.id, body: draft.body, columnKey: 'backlog' },
      checklist: [{ title: '查看天气' }],
    })
  } finally { await server.close(); rmSync(path, { recursive: true, force: true }) }
})

it('enforces access scopes, rejects invalid writes and tells old clients to refresh', async () => {
  const server = await createServer({ databaseFile: ':memory:' })
  try {
    const remoteAddress = '10.0.0.10'
    const token = (await server.inject({ method: 'POST', url: '/api/v1/tokens', payload: { scopes: ['read'], label: 'test' } })).json().token.token
    const headers = { authorization: 'Bearer ' + token }
    expect((await server.inject({ url: root, remoteAddress })).statusCode).toBe(401)
    expect((await server.inject({ url: root, remoteAddress, headers })).statusCode).toBe(200)
    expect((await server.inject({ method: 'POST', url: root, remoteAddress, headers, payload: { draft, requestId: 'r' } })).statusCode).toBe(403)
    expect((await server.inject({ method: 'POST', url: root, payload: {} })).statusCode).toBe(400)
    expect((await server.inject({ url: root + '/not-present' })).statusCode).toBe(404)
    const old = await server.inject({ method: 'POST', url: '/api/v1/cards', payload: { type: 'memo', title: '旧版' } })
    expect(old.statusCode).toBe(400)
    expect(old.json().error.message).toContain('备忘已独立')
    expect((await server.inject({ url: root })).json().memos).toEqual([])
  } finally { await server.close() }
})

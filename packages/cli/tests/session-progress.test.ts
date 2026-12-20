import { Socket } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentAdapter, AgentEventHandler, AgentResult } from '@zephyr-kanban/core'
import { expect, it } from 'vitest'
import { createServer } from '../src/server/create-server.js'

it('converts the selected audit reply through the board without resuming a CLI or duplicating findings', async () => {
  const path = mkdtempSync(join(tmpdir(), 'zk-chat-review-'))
  let calls = 0
  const adapter: AgentAdapter = {
    type: 'test', permissionModes: ['read-only'], silentModes: { review: 'read-only', write: 'read-only' },
    async run(task, _cwd, context) {
      calls++
      expect(task).toMatchObject({ boardAnalysis: 'session-review', permissionMode: 'read-only', selfCheck: 'none' })
      expect(context.prompt).toContain('文档服务没有更新索引')
      expect(context.prompt).not.toContain('不相关的后续回答')
      const summary = JSON.stringify({ bugs: [{ quote: '文档服务没有更新索引', title: '文档索引未更新', body: '更新后搜索无结果',
        priority: 'medium', acceptanceCriteria: '保存后可检索新内容' }] })
      return { sessionId: 'extract-only', completed: Promise.resolve({ summary, exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: true }) }
    },
    async resume() { throw new Error('Unexpected resume') },
    async stop() {},
  }
  const server = await createServer({ databaseFile: ':memory:', adapters: [adapter], defaultAdapter: 'test' })
  try {
    const post = (url: string, payload: object) => server.inject({ method: 'POST', url, payload })
    const projectId = (await post('/api/v1/projects', { name: 'Docs', path })).json().project.id
    const root = '/api/v1/requirement-sessions'
    const url = root + '/' + (await post(root, { projectId })).json().session.id
    const reviewMessageId = (await post(url + '/messages', { role: 'assistant', content: '审计发现文档服务没有更新索引' })).json().message.id
    await post(url + '/messages', { role: 'assistant', content: '不相关的后续回答' })
    for (const attempt of [1, 2]) {
      const response = await post(url + '/run', { content: '根据这条回复生成审查卡', reviewMessageId, boardMode: 'development' })
      expect(response.statusCode).toBe(202)
      const get = async () => (await server.inject({ url })).json()
      await expect.poll(async () => (await get()).running).toBe(false)
      const receipt = (await get()).messages.at(-1)
      expect(receipt.channel).toBe('review_receipt')
      expect(receipt.content).toContain(attempt === 1 ? '新增 1 项' : '未重复建卡')
      const { cards } = (await server.inject({ url: '/api/v1/board' })).json()
      expect(cards).toHaveLength(2)
      const source = cards.find((card: { type: string }) => card.type === 'project')
      expect(cards).toContainEqual(expect.objectContaining({ projectId, type: 'bug', sourceCardId: source.id, columnKey: 'ready' }))
    }
    expect(calls).toBe(1)
  } finally {
    await server.close()
    rmSync(path, { recursive: true, force: true })
  }
})

it('recovers the same in-flight chat via HTTP and WebSocket, then only the saved message ID after completion', async () => {
  const task = Promise.withResolvers<AgentResult>()
  let report!: AgentEventHandler
  const adapter: AgentAdapter = {
    type: 'test',
    async run(_task, _cwd, context, emit) {
      expect(context.streamActivity).toBe(true)
      report = emit
      return { sessionId: 'live-chat', completed: task.promise }
    },
    async resume() { throw new Error('Unexpected resume') },
    async stop() {},
  }
  const server = await createServer({ databaseFile: ':memory:', adapters: [adapter], defaultAdapter: 'test' })
  const finish = () => task.resolve({ summary: '已检查', exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: true })
  try {
    const address = await server.listen({ host: '127.0.0.1', port: 0 })
    const root = '/api/v1/requirement-sessions'
    const create = await server.inject({ method: 'POST', url: root, payload: {} })
    const id = create.json().session.id
    const url = root + '/' + id
    const snapshot = () => new Promise<unknown>((resolve, reject) => {
      const ws = new WebSocket(address.replace(/^http/, 'ws') + '/ws/events?sessionId=' + id)
      ws.onerror = reject
      ws.onmessage = event => {
        ws.close()
        resolve(JSON.parse(String(event.data)))
      }
    })
    const response = await server.inject({ method: 'POST', url: url + '/run', payload: { content: '检查文件' } })
    expect(response.statusCode).toBe(202)
    report({ type: 'activity', activity: { action: 'read', file: 'main.ts', state: 'done' } })
    report({ type: 'stdout', text: '已检查' })
    const active = (await server.inject({ url })).json()
    expect(active.turn).toMatchObject({ answer: '已检查', activities: [{ action: 'read', file: 'main.ts' }] })
    expect(await snapshot()).toEqual({
      type: 'session_snapshot', sessionId: id, running: true, turn: active.turn, lastMessageId: response.json().userMessage.id,
    })
    finish()
    await expect.poll(async () => (await server.inject({ url })).json().running).toBe(false)
    const ended = (await server.inject({ url })).json()
    expect(ended.turn).toBeNull()
    expect(ended.messages.at(-1).progress.activities).toEqual(active.turn.activities)
    expect(ended.messages.map((item: { content: string }) => item.content)).toEqual(['检查文件', '已检查'])
    expect(await snapshot()).toEqual({
      type: 'session_snapshot', sessionId: id, running: false, turn: null, lastMessageId: ended.messages.at(-1).id,
    })
    await server.inject({ method: 'PATCH', url: url + '/messages/' + ended.messages.at(-1).id, payload: { content: '校对完成' } })
    expect((await server.inject({ url })).json().messages.at(-1).progress).toBeUndefined()
  } finally {
    finish()
    await server.close()
  }
})

it('keeps command previews behind terminal scope for HTTP, socket snapshots, updates and completed replies', async () => {
  const task = Promise.withResolvers<AgentResult>()
  let report!: AgentEventHandler
  const adapter: AgentAdapter = {
    type: 'test',
    async run(_task, _cwd, _context, emit) {
      report = emit
      return { sessionId: 'socket-test', completed: task.promise }
    },
    async resume() { throw new Error('Unexpected resume') },
    async stop() {},
  }
  const server = await createServer({ databaseFile: ':memory:', adapters: [adapter], defaultAdapter: 'test' })
  const sockets: Array<{ terminate(): void }> = []
  const finish = () => task.resolve({ summary: '检查完成。', exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: true })
  try {
    const root = '/api/v1/requirement-sessions'
    const id = (await server.inject({ method: 'POST', url: root, payload: {} })).json().session.id
    const url = root + '/' + id
    const remoteAddress = '10.0.0.9'
    const connect = async (scopes: string[]) => {
      const token = (await server.inject({ method: 'POST', url: '/api/v1/tokens', payload: { scopes, label: 'viewer' } })).json().token.token
      const headers = { authorization: 'Bearer ' + token }
      const frames: string[] = []
      const socket = Object.defineProperty(new Socket(), 'remoteAddress', { value: remoteAddress })
      const ws = await server.injectWS('/ws/events?sessionId=' + id, { socket, headers }, {
        onInit(client) { client.on('message', (data: unknown) => frames.push(String(data))) },
      })
      sockets.push(ws)
      return { frames, get: () => server.inject({ method: 'GET', url, headers, remoteAddress }) }
    }
    const run = await server.inject({ method: 'POST', url: url + '/run', payload: { content: '检查测试' } })
    expect(run.statusCode).toBe(202)
    report({ type: 'activity', activity: { action: 'test', id: 'cmd', state: 'running', command: 'pnpm test' } })
    const viewer = await connect(['read'])
    const operator = await connect(['read', 'terminal'])
    expect((await viewer.get()).json().turn.activities[0]).toMatchObject({ action: 'test', state: 'running' })
    expect((await viewer.get()).body).not.toContain('pnpm test')
    expect((await operator.get()).body).toContain('pnpm test')
    report({ type: 'activity', activity: { action: 'test', id: 'cmd', state: 'done', output: 'cli-output', exitCode: 0 } })
    finish()
    await expect.poll(() => viewer.frames.length).toBe(3)
    expect(viewer.frames.join('')).toContain('检查完成')
    expect(viewer.frames.join('')).not.toMatch(/pnpm test|cli-output/)
    expect(operator.frames.every(frame => frame.includes('pnpm test'))).toBe(true)
    expect(operator.frames.at(-1)).toContain('cli-output')
    expect((await viewer.get()).body).not.toMatch(/pnpm test|cli-output/)
    expect((await operator.get()).body).toContain('cli-output')
  } finally {
    finish()
    for (const ws of sockets) ws.terminate()
    await server.close()
  }
})

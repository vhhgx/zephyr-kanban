import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { HarnessAgentAdapter, summarizeHarnessEvents, type HarnessSessionGateway } from '../src/index.js'
import { HARNESS_BRIDGE_PREFIX, makeHarnessBridgeRoutes, registerWithStandalone } from '../src/bridge.js'
import { resolveServerUrl } from '../src/client.js'

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
})

async function serve(routes: ReturnType<typeof makeHarnessBridgeRoutes>): Promise<string> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    const route = routes.find(candidate => candidate.path === path)
    if (route === undefined) {
      response.writeHead(404).end()
      return
    }
    void Promise.resolve(route.handler(request, response)).catch(error => {
      response.writeHead(500).end(String(error))
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}${HARNESS_BRIDGE_PREFIX}`
}

describe('HarnessAgentAdapter', () => {
  it('forwards run, resume and stop through the Harness session gateway', async () => {
    const calls: string[] = []
    const gateway: HarnessSessionGateway = {
      async create(request) { calls.push(`create:${request.cwd}`); return { sessionId: request.sessionId } },
      async prompt(request) { calls.push(`prompt:${request.sessionId}:${request.text}`) },
      async cancel(request) { calls.push(`cancel:${request.sessionId}`) },
      async completion() { return { summary: 'Harness complete', exitCode: 0, inputTokens: 12, outputTokens: 4, tokenEstimated: true } },
    }
    const adapter = new HarnessAgentAdapter(gateway)
    const task = { cardId: 'card-1', type: 'task' as const, title: 'Task', instruction: 'Run', acceptanceCriteria: '' }
    const context = { prompt: 'Prompt body', frozenContext: 'Context' }
    const events: string[] = []
    const handle = await adapter.run(task, '/workspace', context, event => events.push(event.type))
    expect(await handle.completed).toMatchObject({ summary: 'Harness complete', exitCode: 0, outputTokens: 4 })
    const resumed = await adapter.resume(handle.sessionId, task, '/workspace', context, () => {})
    await resumed.completed
    await adapter.stop(handle.sessionId)

    expect(calls.filter(call => call.startsWith('prompt:'))).toHaveLength(2)
    expect(calls).toContain(`cancel:${handle.sessionId}`)
    expect(events).toEqual(['session', 'status', 'stdout', 'status'])
  })

  it('rejects prompts beyond the configured byte limit before admission', async () => {
    let prompts = 0
    const gateway: HarnessSessionGateway = {
      async create(request) { return { sessionId: request.sessionId } },
      async prompt() { prompts += 1 },
      async cancel() {},
      async completion() { return { summary: '', exitCode: 0, inputTokens: 0, outputTokens: 0, tokenEstimated: true } },
    }
    const adapter = new HarnessAgentAdapter(gateway, 4)
    const task = { cardId: 'card-1', type: 'task' as const, title: 'Task', instruction: 'Run', acceptanceCriteria: '' }

    await expect(adapter.run(task, '/workspace', { prompt: '12345', frozenContext: '' }, () => {}))
      .rejects.toThrow('exceeds 4 bytes')
    expect(prompts).toBe(0)
  })

  it('prefers the final assistant message over duplicated streaming chunks', () => {
    expect(summarizeHarnessEvents([
      { type: 'assistant/chunk', data: { chunk: { type: 'text-delta', text: 'Harness ' } } },
      { type: 'assistant/chunk', data: { chunk: { type: 'text-delta', text: 'complete' } } },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Harness complete' }] } } },
    ])).toBe('Harness complete')
    expect(summarizeHarnessEvents([
      { type: 'assistant/chunk', data: { chunk: { type: 'text-delta', text: 'chunk only' } } },
    ])).toBe('chunk only')
  })

  it('serves an authenticated loopback execution bridge with real completion evidence', async () => {
    const calls: string[] = []
    const gateway: HarnessSessionGateway = {
      async create(request) { calls.push('create'); return { sessionId: request.sessionId } },
      async prompt() { calls.push('prompt') },
      async cancel() { calls.push('cancel') },
      async completion() {
        calls.push('completion')
        return { summary: 'DSH result', exitCode: 0, inputTokens: 8, outputTokens: 3, tokenEstimated: true }
      },
    }
    const adapter = new HarnessAgentAdapter(gateway, 1_024)
    const base = await serve(makeHarnessBridgeRoutes(adapter, {
      maxTitleBytes: 128,
      maxPromptBytes: 1_024,
      maxCommentBytes: 256,
    }, 'bridge-secret'))

    expect((await fetch(`${base}/health`)).status).toBe(403)
    const health = await fetch(`${base}/health`, { headers: { authorization: 'Bearer bridge-secret' } })
    expect(await health.json()).toEqual({ service: 'zephyr-kanban-harness-bridge', adapterType: 'harness' })
    const response = await fetch(`${base}/execute`, {
      method: 'POST',
      headers: { authorization: 'Bearer bridge-secret', 'content-type': 'application/json' },
      body: JSON.stringify({
        operation: 'run',
        task: { cardId: 'card-1', type: 'task', title: 'Task', instruction: 'Run', acceptanceCriteria: '' },
        cwd: '/workspace',
        context: { prompt: 'Prompt body', frozenContext: 'Context' },
      }),
    })
    expect(response.status).toBe(200)
    const messages = (await response.text()).trim().split('\n').map(line => JSON.parse(line) as { kind: string })
    expect(messages.map(message => message.kind)).toEqual(['event', 'event', 'event', 'event', 'result'])
    for (const body of [{}, { sessionId: '' }, { all: false }, { all: true, sessionId: 'dsh-session' }]) {
      const invalid = await fetch(`${base}/stop`, {
        method: 'POST',
        headers: { authorization: 'Bearer bridge-secret', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(invalid.status).toBe(400)
    }
    const stop = await fetch(`${base}/stop`, {
      method: 'POST',
      headers: { authorization: 'Bearer bridge-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'dsh-session' }),
    })
    expect(stop.status).toBe(200)
    expect(calls).toEqual(['create', 'prompt', 'completion', 'cancel'])
  })

  it('never sends bridge registration secrets to non-loopback standalone URLs', async () => {
    await expect(registerWithStandalone('https://example.com', {
      registrationId: 'registration-1', bridgeUrl: 'http://127.0.0.1:1234/bridge', token: 'secret',
    }, new AbortController().signal)).resolves.toBe(false)
  })

  it('accepts Windows absolute paths and all supported card types on the execution bridge', async () => {
    const gateway: HarnessSessionGateway = {
      async create(request) { return { sessionId: request.sessionId } },
      async prompt() {},
      async cancel() {},
      async completion() {
        return { summary: 'ok', exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: true }
      },
    }
    const adapter = new HarnessAgentAdapter(gateway, 1_024)
    const base = await serve(makeHarnessBridgeRoutes(adapter, {
      maxTitleBytes: 128,
      maxPromptBytes: 1_024,
      maxCommentBytes: 256,
    }, 'bridge-secret'))

    for (const [cwd, type] of [
      ['C:\\workspace\\repo', 'memo'],
      ['D:/workspace/repo', 'feature'],
      ['\\\\server\\share\\repo', 'document'],
      ['/workspace/repo', 'version'],
    ] as const) {
      const response = await fetch(`${base}/execute`, {
        method: 'POST',
        headers: { authorization: 'Bearer bridge-secret', 'content-type': 'application/json' },
        body: JSON.stringify({
          operation: 'run',
          task: { cardId: 'card-1', type, title: 'Task', instruction: 'Run', acceptanceCriteria: '' },
          cwd,
          context: { prompt: 'Prompt body', frozenContext: '' },
        }),
      })
      expect(response.status).toBe(200)
      await response.text()
    }

    const relativeResponse = await fetch(`${base}/execute`, {
      method: 'POST',
      headers: { authorization: 'Bearer bridge-secret', 'content-type': 'application/json' },
      body: JSON.stringify({
        operation: 'run',
        task: { cardId: 'card-1', type: 'task', title: 'Task', instruction: 'Run', acceptanceCriteria: '' },
        cwd: 'relative/path',
        context: { prompt: 'Prompt body', frozenContext: '' },
      }),
    })
    expect(relativeResponse.status).toBe(400)
  })

  it('cancels all active sessions in stop() even if one cancel call rejects', async () => {
    const cancelled: string[] = []
    const gateway: HarnessSessionGateway = {
      async create(request) { return { sessionId: request.sessionId } },
      async prompt() {},
      async cancel(request) {
        cancelled.push(request.sessionId)
        if (cancelled.length === 1) throw new Error('cancel failed')
      },
      async completion({ signal }) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      },
    }
    const adapter = new HarnessAgentAdapter(gateway, 1_024)
    const task = { cardId: 'card-1', type: 'feature' as const, title: 'Task', instruction: 'Run', acceptanceCriteria: '' }
    const h1 = await adapter.run(task, 'C:\\repo', { prompt: 'p1', frozenContext: '' }, () => {})
    const h2 = await adapter.run(task, 'C:\\repo', { prompt: 'p2', frozenContext: '' }, () => {})

    await expect(adapter.stopAll()).resolves.toBeUndefined()
    expect(cancelled).toEqual([h1.sessionId, h2.sessionId])
    await expect(h1.completed).rejects.toThrow('aborted')
    await expect(h2.completed).rejects.toThrow('aborted')
  })

  it('validates client iframe serverUrl and falls back to default loopback URL', () => {
    expect(resolveServerUrl('http://127.0.0.1:4178/board')).toBe('http://127.0.0.1:4178/board')
    expect(resolveServerUrl('https://localhost:4178')).toBe('https://localhost:4178/')
    expect(resolveServerUrl('javascript:alert(1)')).toBe('http://127.0.0.1:4178')
    expect(resolveServerUrl('https://evil.example.com')).toBe('http://127.0.0.1:4178')
    expect(resolveServerUrl('not-a-url')).toBe('http://127.0.0.1:4178')
    expect(resolveServerUrl(undefined)).toBe('http://127.0.0.1:4178')
  })
})

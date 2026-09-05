import { describe, expect, it } from 'vitest'
import { HarnessAgentAdapter, type HarnessSessionGateway } from '../src/index.js'

describe('HarnessAgentAdapter', () => {
  it('forwards run, resume and stop through the Harness session gateway', async () => {
    const calls: string[] = []
    const gateway: HarnessSessionGateway = {
      async create(request) { calls.push(`create:${request.cwd}`); return { sessionId: request.sessionId } },
      async prompt(request) { calls.push(`prompt:${request.sessionId}:${request.text}`) },
      async cancel(request) { calls.push(`cancel:${request.sessionId}`) },
    }
    const adapter = new HarnessAgentAdapter(gateway)
    const task = { cardId: 'card-1', type: 'task' as const, title: 'Task', instruction: 'Run', acceptanceCriteria: '' }
    const context = { prompt: 'Prompt body', frozenContext: 'Context' }
    const events: string[] = []
    const handle = await adapter.run(task, '/workspace', context, event => events.push(event.type))
    expect(await handle.completed).toMatchObject({ exitCode: null, outputTokens: 0 })
    await adapter.resume(handle.sessionId, task, '/workspace', context, () => {})
    await adapter.stop(handle.sessionId)

    expect(calls.filter(call => call.startsWith('prompt:'))).toHaveLength(2)
    expect(calls).toContain(`cancel:${handle.sessionId}`)
    expect(events).toEqual(['session', 'status', 'status'])
  })

  it('rejects prompts beyond the configured byte limit before admission', async () => {
    let prompts = 0
    const gateway: HarnessSessionGateway = {
      async create(request) { return { sessionId: request.sessionId } },
      async prompt() { prompts += 1 },
      async cancel() {},
    }
    const adapter = new HarnessAgentAdapter(gateway, 4)
    const task = { cardId: 'card-1', type: 'task' as const, title: 'Task', instruction: 'Run', acceptanceCriteria: '' }

    await expect(adapter.run(task, '/workspace', { prompt: '12345', frozenContext: '' }, () => {}))
      .rejects.toThrow('exceeds 4 bytes')
    expect(prompts).toBe(0)
  })
})

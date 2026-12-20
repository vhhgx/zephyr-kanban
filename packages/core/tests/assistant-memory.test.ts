import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createKanbanCore } from '../src/index.js'

describe('AI 助手内存保护', () => {
  it('checks card conversations at dispatch too, without imposing a chat limit on an orchestration worker', async () => {
    const path = mkdtempSync(join(tmpdir(), 'zk-memory-'))
    const core = createKanbanCore(':memory:', { defaultAdapter: 'local' })
    const limits: Array<number | undefined> = []
    let availableMB = 3000
    try {
      core.workflow.registerAdapter({
        type: 'local',
        permissionModes: ['read-only', 'workspace-write'],
        defaultPermissionMode: 'workspace-write',
        silentModes: { review: 'read-only', write: 'workspace-write' },
        assistantMemory: () => ({ availableMB, reservedMB: 0 }),
        async run(_task, _cwd, ctx) {
          limits.push(ctx.assistantMemoryLimitMB)
          if (ctx.assistantMemoryLimitMB) expect(ctx.prompt).toContain('--no-daemon')
          else expect(ctx.prompt).not.toContain('--no-daemon')
          return { sessionId: 'memory-lab', completed: Promise.resolve({
            summary: 'ok', exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: false,
          }) }
        },
        async resume(_id, task, cwd, ctx, emit) { return this.run(task, cwd, ctx, emit) },
        async stop() {},
      })
      core.settings.update({ assistantMemory: { enabled: true, reserveMB: 3072, maxMB: 6144 } })
      const projectId = core.projects.create({ name: 'guard', path }).id
      const card = core.cards.create({ projectId, type: 'requirement', title: 'draft', columnKey: 'backlog' })
      for (const conversationOnly of [true, false]) {
        const t = core.workflow.continue(card.id, 'denied-' + conversationOnly, { conversationOnly })
        await core.workflow.waitForIdle()
        expect(core.repository.getTrigger(t.id)).toMatchObject({ status: 'failed', lastError: expect.stringContaining('内存不足') })
        expect(core.repository.listExecutions(card.id)[0]?.status).toBe('failed')
      }
      expect(limits).toEqual([])
      availableMB = 4608
      const sent = core.workflow.continue(card.id, 'send', { conversationOnly: true })
      await core.workflow.waitForIdle()
      expect(core.repository.getTrigger(sent.id)?.status).toBe('succeeded')
      await core.workflow.launchWorker(card.id, 'Review', { adapterType: 'local' }, { id: 'worker-1', role: 'worker' })
      expect(limits).toEqual([1536, undefined])
    } finally {
      core.close()
      rmSync(path, { recursive: true, force: true })
    }
  })

  it('checks headroom before storing a turn, accounts for concurrent promises, and recalculates on resume', async () => {
    const core = createKanbanCore(':memory:')
    const calls: Array<[string, number | undefined]> = []
    let availableMB = 2979
    let reservedMB = 0
    function execute(kind: string, limit: number | undefined) {
      calls.push([kind, limit])
      return {
        sessionId: 'test-cli-memory',
        completed: Promise.resolve({ summary: 'done', exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: false }),
      }
    }
    try {
      core.workflow.registerAdapter({
        type: 'local',
        assistantMemory: () => ({ availableMB, reservedMB }),
        async run(_task, _cwd, ctx) { return execute('run', ctx.assistantMemoryLimitMB) },
        async resume(_id, _task, _cwd, ctx) { return execute('resume', ctx.assistantMemoryLimitMB) },
        async stop() {},
      })
      const session = core.requirementSessions.create(null, '')
      const send = () => core.workflow.runSessionTurn(session.id, { adapterType: 'local', content: '帮我验证项目' })
      const assistantMemory = { enabled: true, reserveMB: 3072, maxMB: 6144 }
      core.settings.update({ assistantMemory })
      await expect(send()).rejects.toThrow(/2979.*3072/)
      expect(calls).toEqual([])
      expect(core.requirementSessions.get(session.id).messages).toEqual([])
      expect(core.workflow.sessionSnapshot(session.id)).toBeNull()
      availableMB = 8192
      reservedMB = 1024
      await send()
      await core.workflow.waitForIdle()
      reservedMB = 4900
      await expect(send()).rejects.toThrow(/内存/)
      expect(core.requirementSessions.get(session.id).messages).toHaveLength(2)
      availableMB = 16384
      reservedMB = 0
      await send()
      await core.workflow.waitForIdle()
      core.settings.update({ assistantMemory: { ...assistantMemory, enabled: false } })
      availableMB = 128
      await send()
      await core.workflow.waitForIdle()
      expect(calls).toEqual([['run', 4096], ['resume', 6144], ['resume', undefined]])
    } finally { core.close() }
  })

  it('persists bounded integer settings and rejects malformed changes atomically', () => {
    const core = createKanbanCore(':memory:')
    try {
      expect(core.settings.get().assistantMemory.enabled).toBe(true)
      const assistantMemory = { enabled: true, reserveMB: 2048, maxMB: 4096 }
      core.settings.update({ assistantMemory })
      for (const patch of [{ enabled: 1 }, { reserveMB: -1 }, { maxMB: 0 }, { maxMB: 513.5 }, { maxMB: '4096' }]) {
        expect(() => core.settings.update({ assistantMemory: { ...assistantMemory, ...patch } as never })).toThrow(/内存/)
      }
      expect(core.settings.get().assistantMemory).toEqual(assistantMemory)
    } finally { core.close() }
  })
})

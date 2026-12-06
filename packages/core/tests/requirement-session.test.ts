import { describe, expect, it } from 'vitest'
import { createKanbanCore, type KanbanCore } from '../src/index.js'

function ids(): () => string {
  let value = 0
  return () => `id-${++value}`
}

describe('RequirementSessionService', () => {
  let core: KanbanCore

  it('creates sessions, persists and updates messages', () => {
    core = createKanbanCore(':memory:', { id: ids(), now: () => 2_000 })
    const session = core.requirementSessions.create(null, '调试会话')
    const message = core.requirementSessions.addMessage(session.id, 'user', '你是哪位？')
    core.requirementSessions.addMessage(session.id, 'assistant', '我是项目协作代理')

    const updated = core.requirementSessions.updateMessage(session.id, message.id, '你是哪位？（补充）')
    expect(updated.content).toBe('你是哪位？（补充）')
    expect(core.requirementSessions.get(session.id).messages.map(item => item.content)).toEqual([
      '你是哪位？（补充）',
      '我是项目协作代理',
    ])

    expect(() => core.requirementSessions.updateMessage(session.id, message.id, '   ')).toThrow('Message content is required')
    expect(() => core.requirementSessions.updateMessage('missing-session', message.id, '内容')).toThrow('Requirement session not found')
    expect(() => core.requirementSessions.updateMessage(session.id, 'missing-message', '内容')).toThrow('Requirement session message not found')
    core.close()
  })

  it('validates session status and project before writing to the database', () => {
    core = createKanbanCore(':memory:', { id: ids(), now: () => 2_000 })
    const session = core.requirementSessions.create(null, '校验会话')

    // 越界状态与不存在的会话都必须是可读的领域错误，不能撞上 SQLite CHECK 变成 500
    expect(() => core.requirementSessions.update(session.id, 'bogus' as never, '草稿')).toThrow('Requirement session status is invalid')
    expect(() => core.requirementSessions.update('missing-session', 'formed', '草稿')).toThrow('Requirement session not found')
    expect(() => core.requirementSessions.get('missing-session')).toThrow('Requirement session not found')
    expect(() => core.requirementSessions.create('missing-project', '悬空项目')).toThrow('Project not found')

    expect(core.requirementSessions.update(session.id, 'formed', '草稿正文').status).toBe('formed')
    core.close()
  })

  it('runs a cardless global session turn, streams deltas, resumes on second turn, and deletes cleanly', async () => {
    core = createKanbanCore(':memory:', { id: ids(), now: () => 2_000 })
    const runs: Array<{ mode: 'run' | 'resume'; cliSessionId?: string; prompt: string }> = []
    core.workflow.registerAdapter({
      type: 'fake',
      permissionModes: ['read-only', 'write'],
      defaultPermissionMode: 'write',
      silentModes: { review: 'read-only', write: 'write' },
      async run(_task, _cwd, context, onEvent) {
        runs.push({ mode: 'run', prompt: context.prompt })
        onEvent({ type: 'session', sessionId: 'cli-sess-1' })
        onEvent({ type: 'stdout', text: '先思考一下', stream: 'reasoning' })
        onEvent({ type: 'stdout', text: '这是全局回答' })
        return {
          sessionId: 'cli-sess-1',
          completed: Promise.resolve({ summary: '这是全局回答', exitCode: 0, inputTokens: 10, outputTokens: 20, tokenEstimated: true }),
        }
      },
      async resume(sessionId, _task, _cwd, context, onEvent) {
        runs.push({ mode: 'resume', cliSessionId: sessionId, prompt: context.prompt })
        onEvent({ type: 'stdout', text: '第二轮续跑回答' })
        return {
          sessionId,
          completed: Promise.resolve({ summary: '第二轮续跑回答', exitCode: 0, inputTokens: 5, outputTokens: 10, tokenEstimated: true }),
        }
      },
      async stop() {},
    })

    const session = core.requirementSessions.create(null, '')
    const events: unknown[] = []
    const unsub = core.workflow.subscribe(event => {
      if (event.type === 'session' && event.sessionId === session.id) events.push(event.payload)
    })

    const turn1 = await core.workflow.runSessionTurn(session.id, { content: '看板现在有什么卡？', adapterType: 'fake' })
    expect(turn1.session.title).toBe('看板现在有什么卡？')
    expect(turn1.permissionMode).toBe('read-only')
    await core.workflow.waitForIdle()

    // 不创建任何卡片
    expect(core.repository.listGlobalCards()).toHaveLength(0)
    const after1 = core.requirementSessions.get(session.id)
    expect(after1.session.cliSessionId).toBe('cli-sess-1')
    expect(after1.messages.map(m => `${m.role}:${m.channel}:${m.content}`)).toEqual([
      'user:answer:看板现在有什么卡？',
      'assistant:reasoning:先思考一下',
      'assistant:answer:这是全局回答',
    ])

    await core.workflow.runSessionTurn(session.id, { content: '继续细化一下', adapterType: 'fake' })
    await core.workflow.waitForIdle()
    expect(runs).toHaveLength(2)
    expect(runs[1]?.mode).toBe('resume')
    expect(runs[1]?.cliSessionId).toBe('cli-sess-1')
    expect(events.some((e: any) => e?.kind === 'completed')).toBe(true)

    unsub()
    core.requirementSessions.delete(session.id)
    expect(() => core.requirementSessions.get(session.id)).toThrow('Requirement session not found')
    core.close()
  })

  it('ignores synthetic local session ids and falls back to run with history when resume fails', async () => {
    core = createKanbanCore(':memory:', { id: ids(), now: () => 2_000 })
    const calls: Array<{ kind: 'run' | 'resume'; prompt: string }> = []
    let turn = 0
    core.workflow.registerAdapter({
      type: 'codex',
      permissionModes: ['read-only'],
      defaultPermissionMode: 'read-only',
      silentModes: { review: 'read-only', write: 'read-only' },
      async run(_task, _cwd, context, onEvent) {
        turn += 1
        calls.push({ kind: 'run', prompt: context.prompt })
        if (turn === 1) {
          // 模拟未捕获到真实 sessionId，仅收到临时占位 codex-local-*
          onEvent({ type: 'session', sessionId: 'codex-local-temp-1' })
          onEvent({ type: 'stdout', text: '第一轮答复' })
          return {
            sessionId: 'codex-local-temp-1',
            completed: Promise.resolve({ summary: '第一轮答复', exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: true }),
          }
        }
        onEvent({ type: 'session', sessionId: 'real-sess-2' })
        onEvent({ type: 'stdout', text: '降级新会话答复' })
        return {
          sessionId: 'real-sess-2',
          completed: Promise.resolve({ summary: '降级新会话答复', exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: true }),
        }
      },
      async resume(_sessionId, _task, _cwd, context) {
        calls.push({ kind: 'resume', prompt: context.prompt })
        return {
          sessionId: _sessionId,
          completed: Promise.resolve({ summary: 'No conversation found with session ID', exitCode: 1, inputTokens: 0, outputTokens: 0, tokenEstimated: true }),
        }
      },
      async stop() {},
    })

    const session = core.requirementSessions.create(null, '容错测试')
    await core.workflow.runSessionTurn(session.id, { content: '第一句', adapterType: 'codex' })
    await core.workflow.waitForIdle()
    // 假 *-local-* ID 绝不落库
    expect(core.requirementSessions.get(session.id).session.cliSessionId).toBeNull()

    // 手动写入一个已过期的真实 ID，验证 resume 失败后自动降级为带历史上下文的 run
    core.requirementSessions.updateMeta(session.id, { cliSessionId: 'expired-real-id' })
    await core.workflow.runSessionTurn(session.id, { content: '第二句', adapterType: 'codex' })
    await core.workflow.waitForIdle()

    expect(calls.map(c => c.kind)).toEqual(['run', 'resume', 'run'])
    expect(calls[2]?.prompt).toContain('第一轮答复')
    expect(core.requirementSessions.get(session.id).session.cliSessionId).toBe('real-sess-2')
    core.close()
  })
})

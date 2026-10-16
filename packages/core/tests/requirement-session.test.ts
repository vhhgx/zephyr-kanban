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
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKanbanCore, type AgentAdapter, type AgentResult, type AgentTask } from '../src/index.js'
import { parseSessionFindings, prepareSessionReview, requestsSessionReview } from '../src/application/session-review.js'
import { canRecheckFinding } from '../src/domain/state-machine.js'

const cleanup: Array<() => void> = []
afterEach(() => { for (const fn of cleanup.splice(0)) fn() })
const instruction = 'ok  你先把你的这次审计生成一个待开发的审查修复卡'
const audit = '已修复 1 项。未解决：SEC-01 图标请求无限速。SYNC-01 日志与写入缺少统一事务。BUG-05 存储驱动未实现。'
const issue = { title: '图标请求无限速', quote: '图标请求无限速', body: '图标服务仍缺少基础限流。', acceptanceCriteria: '验证超限、未超限两种请求。', priority: 'high' }
const other = { title: '存储驱动未实现', quote: '存储驱动未实现', body: '已公开的驱动缺少实现。', acceptanceCriteria: '验证声明与实现一致。', priority: 'low' }
const ok = (summary: string): AgentResult => ({ summary, exitCode: 0, inputTokens: 1, outputTokens: 2, tokenEstimated: true })
function setup(respond: (task: AgentTask) => AgentResult | Promise<AgentResult>, expectedAudit = audit) {
  const path = mkdtempSync(join(tmpdir(), 'zk-session-review-'))
  let time = 1000
  const core = createKanbanCore(':memory:', { now: () => ++time, defaultAdapter: 'test' })
  cleanup.push(() => { core.close(); rmSync(path, { recursive: true, force: true }) })
  const project = core.projects.create({ path, name: 'Orbit' })
  const { repository, workflow, requirementSessions: chats } = core
  const source = repository.getBoard(project.id)!.cards.find(c => c.type === 'project')!
  const session = chats.create(project.id, 'API')
  const calls: AgentTask[] = []
  const resume = vi.fn<AgentAdapter['resume']>(async () => ({ sessionId: 'original', completed: Promise.resolve(ok('继续对话')) }))
  workflow.registerAdapter({
    type: 'test', permissionModes: ['read-only', 'workspace-write'], defaultPermissionMode: 'workspace-write',
    silentModes: { review: 'read-only', write: 'workspace-write' },
    async run(task, _cwd, context, publish) {
      calls.push(task)
      if (task.boardAnalysis === 'session-review') {
        expect(context.streamActivity).toBeFalsy()
        expect(context.prompt).toContain(JSON.stringify(expectedAudit).slice(1, -1))
        publish({ type: 'stdout', text: '{"bugs":[', stream: 'answer' })
        publish({ type: 'stdout', text: 'extractor trace', stream: 'reasoning' })
      }
      const sessionId = task.boardAnalysis ? 'extractor' : 'original'
      publish({ type: 'session', sessionId })
      return { sessionId, completed: Promise.resolve(respond(task)) }
    },
    resume, async stop() {},
  })
  const events: unknown[] = []
  workflow.subscribe(event => { if (event.type === 'session') events.push(event.payload) })
  const run = async (content: string, reviewMessageId?: string) => {
    const result = await workflow.runSessionTurn(session.id, { content, ...(reviewMessageId ? { reviewMessageId } : {}) })
    await workflow.waitForIdle()
    return result
  }
  const findings = () => repository.listCardsBySourceIncludingArchived(source.id, 'bug')
  return { core, workflow, session, project, source, repository, chats, calls, resume, run, events, findings }
}

describe('global session review findings', () => {
  it('recognizes a direct request but leaves questions, negations and normal conversation alone', () => {
    for (const text of [instruction, '请把这份审计报告拆成多张缺陷卡', '把审查问题转成待开发卡', '帮我创建一批审查问题卡片。', '把审计中未修复的问题分别生成审查卡']) {
      expect(requestsSessionReview(text), text).toBe(true)
    }
    for (const text of ['如何生成审查卡', '现在不要生成审查卡', '请先别建审查卡', '如果生成审查卡，会做什么', '生成审查卡是否要先选项目', '生成审查卡的按钮太小了', '能不能生成审查卡？', '请把这个做成需求卡', '帮我审计项目，列出问题', '我想问：`生成审查卡`']) {
      expect(requestsSessionReview(text), text).toBe(false)
    }
  })

  it('routes a reply to a chosen project without switching the conversation or losing its CLI thread', async () => {
    const { core, project, session, chats, workflow, run, resume, findings } =
      setup(task => task.boardAnalysis ? ok(JSON.stringify({ bugs: [issue] })) : ok(audit))
    const path = mkdtempSync(join(tmpdir(), 'zk-reply-target-'))
    cleanup.push(() => rmSync(path, { recursive: true, force: true }))
    const otherProject = core.projects.create({ path, name: 'Destination' })
    await run('请审计该项目')
    const original = chats.get(session.id)
    const result = await workflow.runSessionTurn(session.id, {
      content: instruction, reviewMessageId: original.messages.at(-1)!.id, projectId: otherProject.id,
    })
    await workflow.waitForIdle()
    expect(result.session.projectId).toBe(project.id)
    expect(chats.get(session.id).session).toMatchObject({ projectId: project.id, cliSessionId: 'original' })
    expect(findings()).toHaveLength(0)
    expect(core.repository.getBoard(otherProject.id)?.cards.some(c => c.title === issue.title)).toBe(true)
    await run('继续原来的对话')
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('converts a previous audit into batch-ready findings, skips testing items and preserves the coding session', async () => {
    const { core, project, source, session, run, calls, chats, resume, repository, findings, events } =
      setup(task => task.boardAnalysis ? ok(JSON.stringify({ bugs: [issue, other, {
        ...issue, quote: '日志与写入缺少统一事务', title: '写入与同步日志事务不一致', existing: 2,
      }] })) : ok(audit))
    const testing = core.cards.create({ projectId: project.id, sourceCardId: source.id, title: '同步写入缺少原子性', type: 'bug', columnKey: 'test' })
    expect(testing.cardNumber).toBe(2)
    await run('请审计该项目')
    const message = chats.get(session.id).messages.at(-1)!
    expect(message.content).toBe(audit)
    const result = await run(instruction)
    expect(result.permissionMode).toBe('read-only')
    expect(calls[1]).toMatchObject({ selfCheck: 'none', boardAnalysis: 'session-review', permissionMode: 'read-only' })
    expect(calls[1]?.instruction).toContain(testing.title)
    expect(resume).not.toHaveBeenCalled()
    expect(chats.get(session.id).session.cliSessionId).toBe('original')
    expect(repository.getCard(testing.id)).toEqual(testing)
    const added = findings().filter(c => c.columnKey === 'ready')
    expect(added).toHaveLength(2)
    for (const card of added) {
      expect(canRecheckFinding(card, source)).toBe(true)
      expect(card).toMatchObject({ sourceCardId: source.id, parentCardId: null, gitBranch: null, projectId: project.id })
      expect(repository.reviewFixCheck(card)).toEqual({ subtaskCount: 0, review: { branch: null, head: null, dirty: true } })
      expect(repository.hasCardBindings(card.id)).toBe(false)
    }
    expect(repository.getCard(source.id)?.body).toBe(source.body)
    expect(repository.listGlobalCards().filter(c => ['feature', 'decision', 'requirement'].includes(c.type) || c.reviewKind)).toHaveLength(0)
    const receipt = chats.get(session.id).messages.at(-1)!
    expect(receipt.channel).toBe('review_receipt')
    expect(receipt.content).toMatch(/待开发.*新增 2 项[\s\S]*已跳过 1 项/)
    for (const card of added) expect(receipt.content).toContain('[BUG-0' + card.cardNumber + '](?card=' + card.id + ')')
    expect(JSON.stringify(events)).not.toMatch(/"bugs"|extractor trace|\\?"quote\\?"/)
    await expect(run('按回执建卡', receipt.id)).rejects.toThrow('原审计回复')
    await run(instruction)
    await run('从原结果建卡', message.id)
    expect(calls).toHaveLength(2)
    expect(findings()).toHaveLength(3)
    expect(chats.get(session.id).messages.at(-1)?.content).toContain('未重复建卡')
    await run('继续刚才的讨论')
    expect(resume.mock.calls[0]?.[0]).toBe('original')
  })

  it('reports missing audit numbers separately from skipped cards and split findings on replay', async () => {
    const table = [
      '## 已修复', '| 编号 | 问题 |', '|---|---|', '| AUD-02 | 名称 |',
      '## 仍然存在', '| 编号 | 问题 |', '|---|---|', '| AUD-28 | 图标请求无限速 |',
      '| AUD-38 | 存储驱动未实现、未提供驱动说明 |',
      '## 工程质量', '| 编号 | 待修复问题 |', '|---|---|', '| **AUD-44** | 接口文档 |',
      '| AUD-45 | 已修复 |', '', '```', '| 编号 | 待修复问题 |', '| AUD-33 | 示例 |', '```',
    ].join('\n')
    const { chats, core, source, project, session, run, findings, calls } = setup(() => ok(JSON.stringify({ bugs: [
      { ...issue, existing: existing.cardNumber },
      { ...other, title: 'AUD-38 存储驱动未实现' },
      { ...other, title: 'AUD-38 文档缺失', quote: '未提供驱动说明' },
    ] })), table)
    const existing = core.cards.create({ projectId: project.id, sourceCardId: source.id, type: 'bug',
      title: '旧图标请求问题', columnKey: 'test' })
    const message = chats.addMessage(session.id, 'assistant', table)
    for (let i = 0; i < 2; i++) {
      await run(instruction, message.id)
      const summary = chats.get(session.id).messages.at(-1)!.content
      expect(summary).toContain('已跳过 1 项')
      expect(summary).toContain('AUD-28 · 旧图标请求问题')
      expect(summary).toContain('原文待处理编号 3 个，已对应 2 个')
      expect(summary).toContain('已有卡片。\n\nAUD-44')
      expect(summary).not.toMatch(/AUD-02|AUD-33|AUD-45/)
    }
    expect(findings()).toHaveLength(3)
    expect(core.repository.getCard(existing.id)).toEqual(existing)
    expect(calls).toHaveLength(1)
  })

  it('never turns a row count or a missing extraction into a new card', async () => {
    const table = '## 部分修复（13 项）\n| 编号 | 已修复 | 遗留问题 |\n|---|---|---|\n| AUD-44 | A | B |'
    const { chats, session, run, findings } = setup(() => ok('{"bugs":[]}'), table)
    chats.addMessage(session.id, 'assistant', table)
    await run(instruction)
    const summary = chats.get(session.id).messages.at(-1)!.content
    expect(summary).toContain('原文待处理编号 1 个，已对应 0 个')
    expect(summary).toContain('AUD-44')
    expect(summary).not.toContain('没有可确认的未解决问题')
    expect(findings()).toHaveLength(0)
  })

  it('checks older receipts against the selected table without running the extractor again', async () => {
    const { chats, core, workflow, repository, project, source, session, run, findings, calls } = setup(() => ok(''))
    const existing = core.cards.create({ projectId: project.id, sourceCardId: source.id, type: 'bug', title: 'AUD-07：草稿隔离' })
    const message = chats.addMessage(session.id, 'assistant',
      '| 编号 | 待修复问题 |\n|---|---|\n| AUD-07 | 草稿隔离 |\n| AUD-11 | 并发更新 |\n| AUD-28 | E2E |')
    const { key } = prepareSessionReview(repository, project, [message], message.id)
    workflow.collaboration.store.record(source.id, 'session_review', { created: [existing.id], matched: [] }, key)
    await run(instruction, message.id)
    expect(calls).toHaveLength(0)
    const summary = chats.get(session.id).messages.at(-1)!.content
    expect(summary).toContain('原文待处理编号 3 个，已对应 1 个')
    expect(summary).toContain('AUD-11、AUD-28')
    expect(findings()).toEqual([existing])
  })

  it('does not recreate an issue in testing if the audit added its own ID', async () => {
    const { core, project, source, run, chats, session, findings } =
      setup(() => ok(JSON.stringify({ bugs: [{ ...issue, title: '[SEC-01] 图标请求无限速！' }] })))
    const old = core.cards.create({ projectId: project.id, sourceCardId: source.id, type: 'bug', title: issue.title, columnKey: 'test' })
    chats.addMessage(session.id, 'assistant', audit)
    await run(instruction)
    expect(findings()).toEqual([old])
    expect(chats.get(session.id).messages.at(-1)?.content).toContain('已跳过 1 项')
  })

  it('uses only the selected stored reply, skips identical titles and rolls back the whole import on a stale reference', async () => {
    const { core, chats, session, project, source, run, events, findings, calls } = setup(() =>
      ok(JSON.stringify({ bugs: [issue, other, { ...other, title: '日志未写入', quote: '日志与写入', existing: 999 }] })))
    const old = core.cards.create({ projectId: project.id, sourceCardId: source.id, title: '图标请求，无限速！', type: 'bug' })
    const answer = chats.addMessage(session.id, 'assistant', audit, 'answer')
    chats.addMessage(session.id, 'assistant', '后续无关的另一条回复', 'answer')
    await run('按本条回复建卡', answer.id)
    expect(calls[0]!.instruction).not.toContain('后续无关')
    expect(events.at(-1)).toMatchObject({ kind: 'error', message: expect.stringContaining('既有缺陷') })
    expect(findings()).toEqual([old])
  })

  it('does not interpret JSON in a normal assistant message or an unsuccessful extraction as authorization', async () => {
    const { session, run, events, findings, chats } = setup(task => {
      const summary = JSON.stringify({ bugs: [issue] })
      return task.boardAnalysis ? { ...ok(summary), exitCode: 1 } : ok(summary)
    })
    await run('给我一个 JSON 示例')
    expect(findings()).toHaveLength(0)
    chats.addMessage(session.id, 'assistant', audit, 'answer')
    await run(instruction)
    expect(events.at(-1)).toMatchObject({ kind: 'error' })
    expect(findings()).toHaveLength(0)
  })

  it('refuses unbound, foreign, user, reasoning and work-mode sources before calling the CLI', async () => {
    const { session, run, calls, chats, workflow } = setup(() => ok(''))
    const other = chats.create(null, '')
    const foreign = chats.addMessage(other.id, 'assistant', audit)
    const user = chats.addMessage(session.id, 'user', audit)
    const reasoning = chats.addMessage(session.id, 'assistant', audit, 'reasoning')
    for (const candidate of [user, reasoning, foreign]) await expect(run('建卡', candidate.id)).rejects.toThrow(/审计回复/)
    await expect(workflow.runSessionTurn(other.id, { content: instruction })).rejects.toThrow('选择审计所属的项目')
    await expect(workflow.runSessionTurn(session.id, { content: instruction, boardMode: 'work' })).rejects.toThrow('开发看板')
    expect(calls).toHaveLength(0)
  })

  it.each(['stop', 'edit'] as const)('does not create findings after %s during extraction', async action => {
    const wait = Promise.withResolvers<AgentResult>()
    const { chats, session, workflow, findings } = setup(() => wait.promise)
    const source = chats.addMessage(session.id, 'assistant', audit)
    await workflow.runSessionTurn(session.id, { content: instruction })
    expect(workflow.sessionSnapshot(session.id)).toMatchObject({ reviewing: true, answer: '', reasoning: '' })
    if (action === 'stop') await workflow.stopSessionTurn(session.id)
    else chats.updateMessage(session.id, source.id, '已更新原文')
    wait.resolve(ok(JSON.stringify({ bugs: [issue] })))
    await workflow.waitForIdle()
    expect(findings()).toHaveLength(0)
  })

  it('rejects invalid or bundled results and accepts isolated fenced JSON', () => {
    const valid = JSON.stringify({ bugs: [issue, other] })
    expect(parseSessionFindings('```json\n' + valid + '\n```', audit)).toHaveLength(2)
    for (const bugs of [
      [issue, { ...other, acceptanceCriteria: ' ' }], [issue, issue], [{ ...issue, priority: 'critical' }],
      [{ ...issue, quote: '无关问题' }], [{ ...issue, body: '- [ ] A\n- [ ] B' }], [{ ...issue, title: '审查修复（10 项）' }],
      Array(101).fill(issue),
    ]) expect(() => parseSessionFindings(JSON.stringify({ bugs }), audit)).toThrow()
    expect(() => parseSessionFindings('not JSON', audit)).toThrow()
  })
})

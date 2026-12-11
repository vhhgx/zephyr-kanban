import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, type KanbanCore } from '../src/index.js'
import type { AgentAdapter } from '../src/domain/agent.js'

/**
 * 停止必须指定目标（H6）。
 *
 * 组内执行刚插入时 sessionId 还是 null，旧实现会把它当成 undefined 传给
 * adapter.stop()，而「未指定 ID」在进程层意味着停掉该 CLI 的全部进程 ——
 * 用户停一张卡会顺手杀掉其他卡片正在跑的执行。
 */

const cores: KanbanCore[] = []

afterEach(() => {
  for (const core of cores.splice(0)) core.close()
})

function newCore(): KanbanCore {
  let index = 0
  const core = createKanbanCore(':memory:', { id: () => `id-${++index}`, now: () => Date.now() })
  cores.push(core)
  return core
}

function recordingAdapter(type: string, stopped: string[]): AgentAdapter {
  return {
    type,
    permissionModes: ['default'],
    defaultPermissionMode: 'default',
    async run() { throw new Error('run is not used in this test') },
    async resume() { throw new Error('resume is not used in this test') },
    async stop(sessionId: string) { stopped.push(sessionId) },
  } as AgentAdapter
}

function seedExecution(
  core: KanbanCore,
  input: { id: string; cardId: string; groupId: string; sessionId: string | null },
): void {
  core.repository.insertExecution({
    id: input.id,
    cardId: input.cardId,
    sessionId: input.sessionId,
    adapterType: 'rec-cli',
    status: 'running',
    runGroupId: input.groupId,
    runRole: 'worker',
    promptSnapshot: '',
    resultSummary: null,
    exitCode: null,
    inputTokens: null,
    outputTokens: null,
    tokenEstimated: true,
    startedAt: Date.now(),
    endedAt: null,
  })
}

function newCard(core: KanbanCore, title: string) {
  const project = core.projects.create({ name: `P-${title}`, path: `/tmp/stop-targeting-${title}` })
  return core.cards.create({ projectId: project.id, type: 'task', title, columnKey: 'dev' })
}

describe('停止只作用于指定会话', () => {
  it('stopRunGroup 跳过 sessionId 为 null 的执行，只停有目标的那条', async () => {
    const core = newCore()
    const stopped: string[] = []
    core.workflow.registerAdapter(recordingAdapter('rec-cli', stopped))
    const card = newCard(core, 'group')

    seedExecution(core, { id: 'exec-null', cardId: card.id, groupId: 'grp-1', sessionId: null })
    seedExecution(core, { id: 'exec-known', cardId: card.id, groupId: 'grp-1', sessionId: 'sess-known' })

    const result = await core.workflow.stopRunGroup('grp-1')

    expect(stopped).toEqual(['sess-known'])
    expect(result.stopped).toBe(2)
    const executions = core.repository.listExecutionsByRunGroup('grp-1')
    expect(executions.every(item => item.status === 'cancelled')).toBe(true)
  }, 20_000)

  it('stop(cardId) 在拿不到 sessionId 时不调用 adapter.stop', async () => {
    const core = newCore()
    const stopped: string[] = []
    core.workflow.registerAdapter(recordingAdapter('rec-cli', stopped))
    const card = newCard(core, 'single')

    seedExecution(core, { id: 'exec-single', cardId: card.id, groupId: 'grp-2', sessionId: null })

    await core.workflow.stop(card.id)

    expect(stopped).toEqual([])
    expect(core.repository.listExecutions(card.id)[0]?.status).toBe('cancelled')
  }, 20_000)

  it('stop(cardId) 把执行记录里的 sessionId 原样传给 adapter', async () => {
    const core = newCore()
    const stopped: string[] = []
    core.workflow.registerAdapter(recordingAdapter('rec-cli', stopped))
    const card = newCard(core, 'targeted')

    seedExecution(core, { id: 'exec-targeted', cardId: card.id, groupId: 'grp-3', sessionId: 'sess-42' })

    await core.workflow.stop(card.id)

    expect(stopped).toEqual(['sess-42'])
  }, 20_000)
})
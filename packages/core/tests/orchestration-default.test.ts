import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKanbanCore, type KanbanCore } from '../src/index.js'
import type { AgentAdapter, AgentSessionHandle } from '../src/domain/agent.js'

/**
 * 编排默认行为：**不依赖任何用途配置**。
 *
 * 需求原话：「没有配置的话，也应该快速判断后分发给子 agent」。
 * 因此这里验证：
 * 1. purposeRoutings 为空时，拖卡照样产生 master + worker
 * 2. master 能在计划里给不同 worker 指定不同 CLI
 * 3. 单 worker 时不额外调用 synth
 */

const cores: KanbanCore[] = []
afterEach(() => {
  for (const core of cores.splice(0)) core.close()
})

/** 记录每次调用的 CLI 与指令，便于断言「谁被派去做什么」。 */
interface Call { readonly adapter: string; readonly instruction: string }

function fakeAdapter(type: string, calls: Call[], output: (instruction: string) => string): AgentAdapter {
  const make = (instruction: string): AgentSessionHandle => ({
    sessionId: `${type}-${calls.length}`,
    completed: Promise.resolve({
      summary: output(instruction),
      exitCode: 0,
      inputTokens: 10,
      outputTokens: 20,
      tokenEstimated: false,
    }),
  })
  return {
    type,
    permissionModes: ['default', 'read-only'],
    defaultPermissionMode: 'default',
    silentModes: { review: 'default', write: 'default' },
    async run(task) {
      calls.push({ adapter: type, instruction: task.instruction })
      return make(task.instruction)
    },
    async resume(_sessionId, task) {
      calls.push({ adapter: type, instruction: task.instruction })
      return make(task.instruction)
    },
    async stop() {},
  } as AgentAdapter
}

/** master 产出一个含两个 worker（各指定不同 CLI）的计划。 */
const TWO_WORKER_PLAN = [
  '<<<RUN_PLAN>>>',
  JSON.stringify({
    goal: '分两件事做',
    workers: [
      { key: 'w1', title: 'A', instruction: 'do A', adapter: 'alpha-cli', dependsOn: [], acceptanceCriteria: 'a ok' },
      { key: 'w2', title: 'B', instruction: 'do B', adapter: 'beta-cli', dependsOn: [], acceptanceCriteria: 'b ok' },
    ],
    synthesis: '汇总 A 与 B',
  }),
  '<<<END_RUN_PLAN>>>',
].join('\n')

function newCore(): KanbanCore {
  let index = 0
  const core = createKanbanCore(':memory:', { id: () => `id-${++index}`, now: () => Date.now() })
  cores.push(core)
  return core
}

describe('orchestration without purpose config', () => {
  it('still dispatches master and workers when no purpose routing is configured', async () => {
    const core = newCore()
    const calls: Call[] = []
    core.workflow.registerAdapter(fakeAdapter('alpha-cli', calls, () => TWO_WORKER_PLAN))
    core.workflow.registerAdapter(fakeAdapter('beta-cli', calls, instruction => `done: ${instruction}`))
    core.settings.update({ orchestrationEnabled: true, orchestrationMaxWorkers: 3 })

    // 关键：purposeRoutings 保持为空。
    expect(core.settings.get().purposeRoutings).toEqual({})

    const project = core.projects.create({ name: 'P', path: '/tmp/orch-default' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't', columnKey: 'ready' })

    const outcome = await core.workflow.orchestrate(card.id, {})
    expect(outcome.plan.workers).toHaveLength(2)
    expect(outcome.planOnly).toBe(false)

    // 至少要有一个 master 调用 + 两个 worker 调用（+ synth）。
    const masterCalls = calls.filter(call => call.instruction.includes('编排调遣任务'))
    expect(masterCalls.length).toBeGreaterThanOrEqual(1)
    // worker 用计划里各自指定的 CLI，而不是 master 的 CLI。
    const dispatched = calls.filter(call => call.instruction.startsWith('do A') || call.instruction.startsWith('do B'))
    expect(dispatched.map(call => call.adapter).sort()).toEqual(['alpha-cli', 'beta-cli'])
    // 两个 worker 都成功 → 有 synth。
    expect(outcome.workers.every(item => item.status === 'succeeded')).toBe(true)
    expect(outcome.synthesis).not.toBeNull()
  }, 30_000)

  it('skips synth when the plan only has a single worker', async () => {
    const core = newCore()
    const calls: Call[] = []
    const singlePlan = [
      '<<<RUN_PLAN>>>',
      JSON.stringify({
        goal: '只做一件事',
        workers: [{ key: 'w1', title: 'A', instruction: 'the only task', adapter: 'alpha-cli', dependsOn: [], acceptanceCriteria: 'ok' }],
        synthesis: '不必要',
      }),
      '<<<END_RUN_PLAN>>>',
    ].join('\n')
    core.workflow.registerAdapter(fakeAdapter('alpha-cli', calls, instruction => instruction.includes('编排调遣任务') ? singlePlan : 'result'))
    core.settings.update({ orchestrationEnabled: true })

    const project = core.projects.create({ name: 'P', path: '/tmp/orch-single' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't', columnKey: 'ready' })

    const outcome = await core.workflow.orchestrate(card.id, {})
    expect(outcome.workers).toHaveLength(1)
    // 单 worker：直接返回它的结论，不额外调 synth。
    expect(outcome.synthesis).toBe('result')
    const synthCalls = calls.filter(call => call.instruction.includes('汇总任务'))
    expect(synthCalls).toHaveLength(0)
  }, 30_000)

  it('falls back to a single worker when master output is unparseable', async () => {
    const core = newCore()
    const calls: Call[] = []
    core.workflow.registerAdapter(fakeAdapter('alpha-cli', calls, instruction => instruction.includes('编排调遣任务') ? 'no plan here' : 'executed'))
    core.settings.update({ orchestrationEnabled: true })

    const project = core.projects.create({ name: 'P', path: '/tmp/orch-fallback' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'need fallback', columnKey: 'ready' })

    const outcome = await core.workflow.orchestrate(card.id, {})
    // 兜底计划：1 个 worker，instruction 就是原目标。
    expect(outcome.plan.workers).toHaveLength(1)
    expect(outcome.plan.workers[0]?.instruction).toContain('need fallback')
    expect(outcome.workers[0]?.status).toBe('succeeded')
  }, 30_000)
})

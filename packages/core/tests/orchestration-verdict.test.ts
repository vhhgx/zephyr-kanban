import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, type KanbanCore } from '../src/index.js'
import type { AgentAdapter, AgentSessionHandle } from '../src/domain/agent.js'

/** 编排评判（只产出建议、不自动返工）+ 运行组计划/评判回读 + 锁定 CLI 的行为测试（不启动真实 CLI）。 */

const cores: KanbanCore[] = []
const directories: string[] = []
afterEach(() => {
  for (const core of cores.splice(0)) core.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

interface Call { readonly adapter: string; readonly instruction: string; readonly model?: string }

function fakeAdapter(type: string, calls: Call[], output: (instruction: string) => string): AgentAdapter {
  const make = (instruction: string): AgentSessionHandle => ({
    sessionId: `${type}-${calls.length}`,
    completed: Promise.resolve({ summary: output(instruction), exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: false }),
  })
  return {
    type,
    permissionModes: ['default', 'read-only'],
    defaultPermissionMode: 'default',
    silentModes: { review: 'default', write: 'default' },
    async run(task) { calls.push({ adapter: type, instruction: task.instruction, ...(task.model === undefined ? {} : { model: task.model }) }); return make(task.instruction) },
    async resume(_sessionId, task) { calls.push({ adapter: type, instruction: task.instruction, ...(task.model === undefined ? {} : { model: task.model }) }); return make(task.instruction) },
    async stop() {},
  } as AgentAdapter
}

function newCore(): KanbanCore {
  let index = 0
  const core = createKanbanCore(':memory:', { id: () => `id-${++index}`, now: () => Date.now() })
  cores.push(core)
  return core
}

function newProject(core: KanbanCore, name: string) {
  const directory = mkdtempSync(join(tmpdir(), 'orch-verdict-'))
  directories.push(directory)
  return core.projects.create({ name, path: directory })
}

const TWO_WORKER_PLAN = [
  '<<<RUN_PLAN>>>',
  JSON.stringify({
    goal: '分两件事做',
    workers: [
      { key: 'w1', title: 'A', instruction: 'do A', adapter: 'beta-cli', dependsOn: [], acceptanceCriteria: 'a ok' },
      { key: 'w2', title: 'B', instruction: 'do B', adapter: 'beta-cli', dependsOn: [], acceptanceCriteria: 'b ok' },
    ],
    synthesis: '汇总 A 与 B',
  }),
  '<<<END_RUN_PLAN>>>',
].join('\n')

function verdict(decision: 'pass' | 'rework', feedback: string): string {
  return [
    '汇总结论',
    '<<<VERDICT>>>',
    JSON.stringify({
      decision,
      summary: decision === 'pass' ? '全部达标' : 'A 没做完',
      issues: decision === 'pass' ? [] : ['A 缺少验证'],
      reworkWorkers: decision === 'pass' ? [] : [{ key: 'w1', feedback }],
    }),
    '<<<END_VERDICT>>>',
  ].join('\n')
}

describe('runGroup 返回真实拆解计划', () => {
  it('从 master 执行输出解析出 plan', async () => {
    const core = newCore()
    const calls: Call[] = []
    core.workflow.registerAdapter(fakeAdapter('alpha-cli', calls, instruction => instruction.includes('编排调遣任务') ? TWO_WORKER_PLAN : 'done'))
    core.workflow.registerAdapter(fakeAdapter('beta-cli', calls, () => 'done'))
    core.settings.update({ orchestrationEnabled: true })
    const project = newProject(core, 'P')
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't' })
    const outcome = await core.workflow.orchestrate(card.id, {})
    const group = core.workflow.runGroup(outcome.groupId)
    expect(group.plan).not.toBeNull()
    expect(group.plan?.workers).toHaveLength(2)
    expect(group.plan?.goal).toBe('分两件事做')
  }, 30_000)
})

describe('主 Agent 评判只产出建议、不自动返工', () => {
  it('rework 时不重跑任何 worker，只落一条建议评论', async () => {
    const core = newCore()
    const calls: Call[] = []
    core.workflow.registerAdapter(fakeAdapter('alpha-cli', calls, instruction => {
      if (instruction.includes('编排调遣任务')) return TWO_WORKER_PLAN
      if (instruction.includes('汇总任务')) return verdict('rework', '请补上验证步骤')
      return 'done'
    }))
    core.workflow.registerAdapter(fakeAdapter('beta-cli', calls, () => 'done'))
    core.settings.update({ orchestrationEnabled: true })
    const project = newProject(core, 'P')
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't' })
    const outcome = await core.workflow.orchestrate(card.id, {})
    // 每个 worker 与 synth 都只跑一次：评判不触发任何重跑。
    expect(calls.filter(call => call.instruction.startsWith('do A'))).toHaveLength(1)
    expect(calls.filter(call => call.instruction.startsWith('do B'))).toHaveLength(1)
    expect(calls.filter(call => call.instruction.includes('汇总任务'))).toHaveLength(1)
    expect(outcome.verdict?.decision).toBe('rework')
    expect(outcome.verdict?.reworkWorkers).toEqual([{ key: 'w1', feedback: '请补上验证步骤' }])
    const bodies = core.comments.list(card.id).map(comment => comment.body)
    const suggestion = bodies.find(body => body.startsWith('[主 Agent 评判：未通过'))
    expect(suggestion).toBeDefined()
    expect(suggestion).toContain('请补上验证步骤')
    // 必须写清「不会自动返工」，否则人会以为引擎已经在重跑。
    expect(suggestion).toContain('引擎不会自动返工')
    expect(bodies.some(body => body.includes('[主 Agent 评判：通过]'))).toBe(false)
    // 运行组详情带回同一份评判，前端不再自己解析原文。
    expect(core.workflow.runGroup(outcome.groupId).verdict?.decision).toBe('rework')
  }, 30_000)

  it('模型未输出评判块时不写通过评论，改为未取得结论', async () => {
    const core = newCore()
    const calls: Call[] = []
    core.workflow.registerAdapter(fakeAdapter('alpha-cli', calls, instruction => instruction.includes('编排调遣任务') ? TWO_WORKER_PLAN : 'plain summary'))
    core.workflow.registerAdapter(fakeAdapter('beta-cli', calls, () => 'done'))
    core.settings.update({ orchestrationEnabled: true })
    const project = newProject(core, 'P')
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't' })
    const outcome = await core.workflow.orchestrate(card.id, {})
    expect(outcome.verdict).toBeNull()
    expect(calls.filter(call => call.instruction.startsWith('do A'))).toHaveLength(1)
    const bodies = core.comments.list(card.id).map(comment => comment.body)
    expect(bodies.some(body => body.includes('[主 Agent 评判：通过]'))).toBe(false)
    expect(bodies.some(body => body.includes('[主 Agent 评判：未取得结论]'))).toBe(true)
  }, 30_000)

  it('decision 是未知值时按未取得结论处理，绝不降级成 pass', async () => {
    const core = newCore()
    const calls: Call[] = []
    const unknownDecision = [
      '汇总结论',
      '<<<VERDICT>>>',
      JSON.stringify({ decision: 'looks-fine', summary: '我觉得没问题', issues: [], reworkWorkers: [] }),
      '<<<END_VERDICT>>>',
    ].join('\n')
    core.workflow.registerAdapter(fakeAdapter('alpha-cli', calls, instruction => {
      if (instruction.includes('编排调遣任务')) return TWO_WORKER_PLAN
      if (instruction.includes('汇总任务')) return unknownDecision
      return 'done'
    }))
    core.workflow.registerAdapter(fakeAdapter('beta-cli', calls, () => 'done'))
    core.settings.update({ orchestrationEnabled: true })
    const project = newProject(core, 'P')
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't' })
    const outcome = await core.workflow.orchestrate(card.id, {})

    expect(outcome.verdict).toBeNull()
    expect(core.workflow.runGroup(outcome.groupId).verdict).toBeNull()
    const bodies = core.comments.list(card.id).map(comment => comment.body)
    expect(bodies.some(body => body.includes('[主 Agent 评判：通过]'))).toBe(false)
    expect(bodies.some(body => body.includes('[主 Agent 评判：未取得结论]'))).toBe(true)
  }, 30_000)

  it('幻觉 key 与空 reworkWorkers 只影响建议清单，不触发重跑', async () => {
    const core = newCore()
    const calls: Call[] = []
    const bogus = [
      '汇总结论',
      '<<<VERDICT>>>',
      JSON.stringify({ decision: 'rework', summary: 'A 没做完', issues: ['A 缺少验证'], reworkWorkers: [{ key: 'w99', feedback: '改' }] }),
      '<<<END_VERDICT>>>',
    ].join('\n')
    core.workflow.registerAdapter(fakeAdapter('alpha-cli', calls, instruction => {
      if (instruction.includes('编排调遣任务')) return TWO_WORKER_PLAN
      if (instruction.includes('汇总任务')) return bogus
      return 'done'
    }))
    core.workflow.registerAdapter(fakeAdapter('beta-cli', calls, () => 'done'))
    core.settings.update({ orchestrationEnabled: true })
    const project = newProject(core, 'P')
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't' })
    const outcome = await core.workflow.orchestrate(card.id, {})
    expect(calls.filter(call => call.instruction.startsWith('do A'))).toHaveLength(1)
    expect(calls.filter(call => call.instruction.includes('汇总任务'))).toHaveLength(1)
    expect(outcome.verdict?.decision).toBe('rework')
    // 计划里不存在的 w99 不得出现在建议清单里。
    expect(outcome.verdict?.reworkWorkers).toEqual([])
    const bodies = core.comments.list(card.id).map(comment => comment.body)
    expect(bodies.some(body => body.includes('[主 Agent 评判：通过]'))).toBe(false)
    const suggestion = bodies.find(body => body.startsWith('[主 Agent 评判：未通过'))
    expect(suggestion).toBeDefined()
    // 建议清单里不得出现计划外的 key（汇总原文评论仍会带原始输出，故只检查建议评论）。
    expect(suggestion).not.toContain('w99')
  }, 30_000)
})

describe('lockedAdapter 锁定 worker 的 CLI', () => {
  it('计划里写别的 CLI 也强制用锁定值', async () => {
    const core = newCore()
    const calls: Call[] = []
    core.workflow.registerAdapter(fakeAdapter('alpha-cli', calls, instruction => instruction.includes('编排调遣任务') ? TWO_WORKER_PLAN : 'done'))
    core.workflow.registerAdapter(fakeAdapter('beta-cli', calls, () => 'done'))
    core.settings.update({ orchestrationEnabled: true })
    const project = newProject(core, 'P')
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't' })
    // 计划为 beta-cli 挑了专属模型名；被锁到 alpha-cli 后该模型名必须被丢弃。
    const lockedPlan = [
      '<<<RUN_PLAN>>>',
      JSON.stringify({
        goal: '分两件事做',
        workers: [
          { key: 'w1', title: 'A', instruction: 'do A', adapter: 'beta-cli', model: 'beta-only-model', dependsOn: [], acceptanceCriteria: 'a ok' },
          { key: 'w2', title: 'B', instruction: 'do B', adapter: 'beta-cli', model: 'beta-only-model', dependsOn: [], acceptanceCriteria: 'b ok' },
        ],
        synthesis: '汇总 A 与 B',
      }),
      '<<<END_RUN_PLAN>>>',
    ].join('\n')
    const plan = core.orchestration.parsePlan(lockedPlan)!
    const config = {
      ...core.orchestration.readConfig(new Set(['alpha-cli', 'beta-cli'])),
      readOnlyMode: null,
      workerDefaultMode: { 'alpha-cli': 'default', 'beta-cli': 'default' },
      lockedAdapter: 'alpha-cli',
    }
    const result = await core.orchestration.execute(card, 'group-locked', plan, config, 'read-only')
    expect(result.workers.every(item => item.status === 'succeeded')).toBe(true)
    // 计划指定 beta-cli，但锁定后 worker 全部跑在 alpha-cli 上。
    const workerCalls = calls.filter(call => call.instruction.startsWith('do A') || call.instruction.startsWith('do B'))
    expect(workerCalls.map(call => call.adapter)).toEqual(['alpha-cli', 'alpha-cli'])
    // 锁定改派后不得把原 CLI 的模型名带给新 CLI。
    expect(workerCalls.every(call => call.model === undefined)).toBe(true)
  }, 30_000)
})

import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, type KanbanCore } from '../src/index.js'
import type { AgentAdapter } from '../src/domain/agent.js'

/**
 * 「有产出但非零退出」的容错。
 *
 * 真实场景：codex 在宿主配了不可用的 MCP server（vercel）时，任务已经做完、
 * 输出完整，但进程因 403 以 exit=1 结束。若按失败处理，整组白跑。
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

const PLAN = '<<<RUN_PLAN>>>' + JSON.stringify({
  goal: '统计并总结',
  workers: [{ key: 'w1', title: '统计', instruction: 'count things', adapter: 'exit1-cli', dependsOn: [], acceptanceCriteria: 'ok' }],
  synthesis: '汇总',
}) + '<<<END_RUN_PLAN>>>'

/** master 返回计划（exit 0）；worker 返回指定摘要与退出码。 */
function adapterWith(workerSummary: string, workerExit: number): AgentAdapter {
  const handle = (summary: string, exitCode: number) => ({
    sessionId: 'session-1',
    completed: Promise.resolve({
      summary,
      exitCode,
      inputTokens: 10,
      outputTokens: 20,
      tokenEstimated: false,
    }),
  })
  const pick = (instruction: string) => instruction.includes('编排调遣任务')
    ? handle(PLAN, 0)
    : handle(workerSummary, workerExit)
  return {
    type: 'exit1-cli',
    permissionModes: ['default', 'read-only'],
    defaultPermissionMode: 'default',
    silentModes: { review: 'default', write: 'default' },
    async run(task) { return pick(task.instruction) },
    async resume(_sessionId, task) { return pick(task.instruction) },
    async stop() {},
  } as AgentAdapter
}

describe('substantive output tolerance', () => {
  it('still fails a non-MCP failure even when output is long', async () => {
    const core = newCore()
    // 长但含失败自述的输出 → 必须保持 failed（不能被容错吞掉）。
    const plainFailure = [
      '项目审查失败：',
      'TypeScript 编译报错 12 处，主要集中在 src/views/Join 目录。',
      '测试未通过：3 个用例断言失败，截图见 artifacts 目录。',
      '构建中断，未产出可交付产物。',
    ].join('\n')
    core.workflow.registerAdapter(adapterWith(plainFailure, 2))
    core.settings.update({ orchestrationEnabled: true })

    const project = core.projects.create({ name: 'P', path: '/tmp/plain-failure' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't', columnKey: 'ready' })

    const outcome = await core.workflow.orchestrate(card.id, {})
    expect(outcome.workers[0]?.status).toBe('failed')
  }, 30_000)

  it('treats a non-zero exit with a clean complete report as success', async () => {
    const core = newCore()
    // 真实场景：codex 因宿主 MCP 授权失败而 exit=1，但 summary 里没有任何错误痕迹。
    const cleanReport = [
      '顶层目录数量：15',
      '顶层文件数量：34',
      '计数口径：非递归统计全部顶层条目，包含隐藏项（如 .git）；全程未修改任何文件。',
    ].join('\n')
    core.workflow.registerAdapter(adapterWith(cleanReport, 1))
    core.settings.update({ orchestrationEnabled: true })

    const project = core.projects.create({ name: 'P', path: '/tmp/clean-report' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't', columnKey: 'ready' })

    const outcome = await core.workflow.orchestrate(card.id, {})
    expect(outcome.workers[0]?.status).toBe('succeeded')
    // 执行记录本身也应是 succeeded，否则前端和组状态会不一致。
    const executions = core.repository.listExecutionsByRunGroup(outcome.groupId)
    const workerExecution = executions.find(item => item.runRole === 'worker')
    expect(workerExecution?.status).toBe('succeeded')
  }, 30_000)

  it('still fails when the output is only an error', async () => {
    const core = newCore()
    const onlyError = 'error: MCP server "vercel" returned 403 authorization required'
    core.workflow.registerAdapter(adapterWith(onlyError, 1))
    core.settings.update({ orchestrationEnabled: true })

    const project = core.projects.create({ name: 'P', path: '/tmp/only-error' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 't', columnKey: 'ready' })

    const outcome = await core.workflow.orchestrate(card.id, {})
    expect(outcome.workers[0]?.status).toBe('failed')
    // 全部失败 → 不调用 synth
    expect(outcome.synthesis).toBeNull()
  }, 30_000)
})

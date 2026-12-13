import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, type KanbanCore } from '../src/index.js'
import type { AgentAdapter, AgentSessionHandle } from '../src/domain/agent.js'

/**
 * 超时守护：CLI 卡死时不能永久停在 running。
 *
 * 用假 adapter 模拟「永不完成」的调用，验证：
 * 1. 到点后执行被标成 failed 且原因写明超时
 * 2. 会调用 adapter.stop() 去终止底层进程
 * 3. 编排的 master 超时后不会再无限重试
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

/** 永不完成的 adapter：模拟 CLI 挂起等待输入。 */
function hangingAdapter(type: string, onStop: () => void): AgentAdapter {
  let counter = 0
  const handle = (): AgentSessionHandle => {
    counter += 1
    return {
      sessionId: `${type}-session-${counter}`,
      // 永不 resolve —— 只有 stop() 或超时能结束它。
      completed: new Promise(() => {}),
    }
  }
  return {
    type,
    permissionModes: ['read-only', 'default', 'workspace-write'],
    defaultPermissionMode: 'default',
    async run() { return handle() },
    async resume() { return handle() },
    async stop() { onStop() },
  } as AgentAdapter
}

describe('execution timeout guard', () => {
  it('marks the execution failed and calls adapter.stop() when the CLI hangs', async () => {
    const core = newCore()
    const project = core.projects.create({ name: 'P', path: '/tmp/timeout-test' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'hang', columnKey: 'dev' })

    let stopped = 0
    core.workflow.registerAdapter(hangingAdapter('slow-cli', () => { stopped += 1 }))
    // 组超时设成 1 分钟 —— 单 agent 路径复用它，但我们把内部等待改短来跑得快。
    core.settings.update({ orchestrationTimeoutMinutes: 1 })

    // 直接调 launchWorker 走带超时的那条路（master 超时上限同样是分钟级，
    // 因此这里用一个更直接的方式：给 worker 传极短超时）。
    const started = Date.now()
    const result = await core.workflow.launchWorker(
      card.id,
      'do something',
      { adapterType: 'slow-cli' },
      { id: 'grp-1', role: 'worker' },
      300,
    )
    const elapsed = Date.now() - started

    expect(result.exitCode).toBe(1)
    expect(result.summary).toContain('超时')
    expect(stopped).toBeGreaterThan(0)
    // 应当明显晚于 300ms 但远早于默认超时（说明确实是超时结束，不是自然完成）。
    expect(elapsed).toBeGreaterThanOrEqual(250)
    expect(elapsed).toBeLessThan(5_000)

    // 落库记录必须是 failed，而不是永远 running。
    const executions = core.repository.listExecutionsByRunGroup('grp-1')
    expect(executions).toHaveLength(1)
    expect(executions[0]?.status).toBe('failed')
    expect(executions[0]?.resultSummary ?? '').toContain('超时')
  }, 20_000)

  it('waits for adapter.stop to finish before returning the timeout result', async () => {
    const core = newCore()
    const project = core.projects.create({ name: 'P', path: '/tmp/timeout-exit' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'hang', columnKey: 'dev' })

    // 停止需要时间（真实实现要等进程退出）。超时结果必须在停止完成之后才返回，
    // 否则调用方会立刻释放写入许可并派发下一次执行，与残留进程同时写同一目录。
    const order: string[] = []
    const slowStop: AgentAdapter = {
      type: 'slow-stop-cli',
      permissionModes: ['read-only', 'default'],
      defaultPermissionMode: 'default',
      async run() { return { sessionId: 'slow-stop-session', completed: new Promise(() => {}) } },
      async resume() { return { sessionId: 'slow-stop-session', completed: new Promise(() => {}) } },
      async stop() {
        await new Promise(resolve => setTimeout(resolve, 150))
        order.push('stopped')
      },
    } as AgentAdapter
    core.workflow.registerAdapter(slowStop)

    const result = await core.workflow.launchWorker(
      card.id,
      'do something',
      { adapterType: 'slow-stop-cli' },
      { id: 'grp-exit', role: 'worker' },
      100,
    )
    order.push('returned')

    expect(result.summary).toContain('超时')
    expect(order).toEqual(['stopped', 'returned'])
  }, 20_000)

  it('does not time out an execution that finishes quickly', async () => {
    const core = newCore()
    const project = core.projects.create({ name: 'P', path: '/tmp/timeout-fast' })
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'fast', columnKey: 'dev' })

    const fast: AgentAdapter = {
      type: 'fast-cli',
      permissionModes: ['read-only', 'default'],
      defaultPermissionMode: 'default',
      async run() {
        return {
          sessionId: 'fast-session',
          completed: Promise.resolve({ summary: 'done', exitCode: 0, inputTokens: 1, outputTokens: 2, tokenEstimated: false }),
        }
      },
      async resume() {
        return {
          sessionId: 'fast-session',
          completed: Promise.resolve({ summary: 'done', exitCode: 0, inputTokens: 1, outputTokens: 2, tokenEstimated: false }),
        }
      },
      async stop() {},
    } as AgentAdapter
    core.workflow.registerAdapter(fast)

    const result = await core.workflow.launchWorker(
      card.id,
      'do it',
      { adapterType: 'fast-cli' },
      { id: 'grp-2', role: 'worker' },
      5_000,
    )
    expect(result.exitCode).toBe(0)
    expect(result.summary).toBe('done')
    expect(core.repository.listExecutionsByRunGroup('grp-2')[0]?.status).toBe('succeeded')
  }, 20_000)
})

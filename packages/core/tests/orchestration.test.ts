import { describe, expect, it } from 'vitest'
import { createKanbanCore, type KanbanCore } from '../src/index.js'

/**
 * 编排计划解析与路由解析的纯规则测试：
 * 不启动任何真实 CLI —— master/worker 的调用都由 fake executor 承担。
 */

function core(): KanbanCore {
  return createKanbanCore(':memory:', { id: idFactory(), now: () => 1_000 })
}

function idFactory(): () => string {
  let index = 0
  return () => `id-${++index}`
}

describe('OrchestrationService.parsePlan', () => {
  it('parses a valid run plan with DAG', () => {
    const kanban = core()
    const output = [
      'before',
      '<<<RUN_PLAN>>>',
      JSON.stringify({
        goal: '实现登录',
        workers: [
          { key: 'w1', title: 'A', instruction: 'do a', adapter: 'codex', dependsOn: [], acceptanceCriteria: 'ok' },
          { key: 'w2', title: 'B', instruction: 'do b', adapter: 'codex', dependsOn: ['w1'], acceptanceCriteria: 'ok' },
        ],
        synthesis: '总结',
      }),
      '<<<END_RUN_PLAN>>>',
      'after',
    ].join('\n')
    const plan = kanban.orchestration.parsePlan(output)
    expect(plan).not.toBeNull()
    expect(plan?.workers).toHaveLength(2)
    // 计划里不写死权限档：各 CLI 的只读档名字不通用，执行时按 CLI 解析。
    expect(plan?.workers[0]?.permissionMode).toBeUndefined()
    kanban.close()
  })

  it('rejects a plan without the marker block', () => {
    const kanban = core()
    expect(kanban.orchestration.parsePlan('no plan here')).toBeNull()
    kanban.close()
  })

  it('rejects a DAG whose dependsOn points forward or is unknown', () => {
    const kanban = core()
    const forward = '<<<RUN_PLAN>>>' + JSON.stringify({
      goal: 'g',
      workers: [
        { key: 'w1', title: 'A', instruction: 'a', adapter: 'codex', dependsOn: ['w2'], acceptanceCriteria: 'x' },
        { key: 'w2', title: 'B', instruction: 'b', adapter: 'codex', dependsOn: [], acceptanceCriteria: 'x' },
      ],
      synthesis: 's',
    }) + '<<<END_RUN_PLAN>>>'
    expect(kanban.orchestration.parsePlan(forward)).toBeNull()

    const unknown = '<<<RUN_PLAN>>>' + JSON.stringify({
      goal: 'g',
      workers: [
        { key: 'w1', title: 'A', instruction: 'a', adapter: 'codex', dependsOn: ['nope'], acceptanceCriteria: 'x' },
      ],
      synthesis: 's',
    }) + '<<<END_RUN_PLAN>>>'
    expect(kanban.orchestration.parsePlan(unknown)).toBeNull()
    kanban.close()
  })

  it('rejects duplicate keys and missing required fields', () => {
    const kanban = core()
    const dup = '<<<RUN_PLAN>>>' + JSON.stringify({
      goal: 'g',
      workers: [
        { key: 'w1', title: 'A', instruction: 'a', adapter: 'codex', dependsOn: [], acceptanceCriteria: 'x' },
        { key: 'w1', title: 'B', instruction: 'b', adapter: 'codex', dependsOn: [], acceptanceCriteria: 'x' },
      ],
      synthesis: 's',
    }) + '<<<END_RUN_PLAN>>>'
    expect(kanban.orchestration.parsePlan(dup)).toBeNull()

    const noSynthesis = '<<<RUN_PLAN>>>' + JSON.stringify({
      goal: 'g',
      workers: [{ key: 'w1', title: 'A', instruction: 'a', adapter: 'codex', dependsOn: [], acceptanceCriteria: 'x' }],
    }) + '<<<END_RUN_PLAN>>>'
    expect(kanban.orchestration.parsePlan(noSynthesis)).toBeNull()
    kanban.close()
  })
})

describe('RoutingService.resolveRoute', () => {
  it('uses the purpose mapping when the adapter is registered', () => {
    const kanban = core()
    const project = kanban.projects.create({ name: 'P', path: '/tmp/resolve-purpose' })
    const card = kanban.cards.create({ projectId: project.id, type: 'task', title: 't' })
    kanban.settings.update({
      purposeRoutings: { development: { adapter: 'claude', model: 'sonnet' } },
    })
    const route = kanban.routing.resolveRoute({
      card,
      action: 'run_development',
      triggerId: null,
      registeredAdapters: new Set(['claude', 'codex']),
    })
    expect(route.source).toBe('purpose')
    expect(route.adapter).toBe('claude')
    expect(route.model).toBe('sonnet')
    expect(route.purpose).toBe('development')
    // 决策必须落库，供日志页查询与恢复复用。
    const decisions = kanban.routing.listDecisions({ projectId: project.id })
    expect(decisions).toHaveLength(1)
    expect(decisions[0]?.id).toBe(route.decisionId)
    kanban.close()
  })

  it('prefers the card session over the purpose mapping', () => {
    const kanban = core()
    const project = kanban.projects.create({ name: 'P', path: '/tmp/resolve-session' })
    const created = kanban.cards.create({ projectId: project.id, type: 'task', title: 't' })
    kanban.settings.update({ purposeRoutings: { rework: { adapter: 'claude' } } })
    // 用仓储直接写入会话字段，模拟已有执行。
    kanban.repository.updateCardExecution(created.id, 'sess-1', 'ctx', 2_000, 'codex')
    const card = kanban.repository.getCard(created.id)!
    const route = kanban.routing.resolveRoute({
      card,
      action: 'conversation',
      triggerId: null,
      sessionAdapterType: card.sessionAdapterType,
      registeredAdapters: new Set(['claude', 'codex']),
    })
    expect(route.source).toBe('session')
    expect(route.adapter).toBe('codex')
    kanban.close()
  })

  it('falls back to difficulty then default, skipping unregistered adapters', () => {
    const kanban = core()
    const project = kanban.projects.create({ name: 'P', path: '/tmp/resolve-fallback' })
    const card = kanban.cards.create({ projectId: project.id, type: 'task', title: 't' })
    kanban.settings.update({ difficultyConfigs: { light: { adapter: 'ghost-cli' } } })
    const route = kanban.routing.resolveRoute({
      card,
      action: 'run_development',
      triggerId: null,
      registeredAdapters: new Set(['codex']),
    })
    // ghost-cli 未注册 → 跳到全局默认 codex。
    expect(route.source).toBe('default')
    expect(route.adapter).toBe('codex')
    kanban.close()
  })

  it('never throws even when nothing is registered', () => {
    const kanban = core()
    const project = kanban.projects.create({ name: 'P', path: '/tmp/resolve-empty' })
    const card = kanban.cards.create({ projectId: project.id, type: 'task', title: 't' })
    const route = kanban.routing.resolveRoute({
      card,
      action: 'run_development',
      triggerId: null,
      registeredAdapters: new Set(),
    })
    expect(route.adapter).toBe('')
    kanban.close()
  })
})

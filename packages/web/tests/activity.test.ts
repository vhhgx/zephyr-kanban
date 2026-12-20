import { describe, expect, it } from 'vitest'
import type { CardChange, Execution, Transition } from '@zephyr-kanban/core'
import {
  ACTIVITY_PREVIEW_LIMIT,
  ACTOR_LABELS,
  activityPreview,
  activityGroups,
  buildActivityItems,
  CHANGE_ACTION_LABELS,
  EXECUTION_STATUS_LABELS,
  TRIGGER_LABELS,
} from '../src/components/detail/activity.ts'

function execution(overrides: Partial<Execution> = {}): Execution {
  return {
    id: 'exec-1',
    cardId: 'card-1',
    triggerId: null,
    sessionId: null,
    adapterType: 'codex',
    reviewBatchId: null,
    reviewRole: null,
    runGroupId: null,
    runRole: null,
    model: null,
    status: 'succeeded',
    promptSnapshot: '',
    resultSummary: null,
    exitCode: 0,
    inputTokens: null,
    outputTokens: null,
    tokenEstimated: false,
    startedAt: 0,
    endedAt: null,
    ...overrides,
  }
}

function change(overrides: Partial<CardChange> = {}): CardChange {
  return {
    id: 'change-1',
    projectId: 'project-1',
    cardId: 'card-1',
    actor: 'human',
    action: 'card.created',
    before: null,
    after: null,
    createdAt: 0,
    ...overrides,
  }
}

function transition(overrides: Partial<Transition> = {}): Transition {
  return {
    id: 'transition-1',
    cardId: 'card-1',
    fromColumnKey: 'ready',
    toColumnKey: 'dev',
    triggeredBy: 'drag',
    requestId: 'request-1',
    createdAt: 0,
    ...overrides,
  }
}

const columnName = (key: string): string => ({ ready: '待开发', dev: '开发中' })[key] ?? key

function build(sources: {
  executions?: readonly Execution[]
  changes?: readonly CardChange[]
  transitions?: readonly Transition[]
  liveOutput?: string
}) {
  return buildActivityItems({
    executions: sources.executions ?? [],
    changes: sources.changes ?? [],
    transitions: sources.transitions ?? [],
  }, { liveOutput: sources.liveOutput ?? '', columnName })
}

describe('buildActivityItems', () => {
  it('explains board analyses without rendering internal protocol markers as card content', () => {
    const [review] = build({ executions: [execution({ id: 'board-1', resultSummary: '<<<BUG_RECHECK>>>{}' })] })
    expect(review?.action).toBe('只读分析')
    expect(review?.detailText).toContain('单项复查')
    expect(review?.detailText).not.toContain('<<<')
    expect(build({ changes: [change({ action: 'card.assigned' })] })[0]?.action).toContain('所属项目')
  })

  it('returns nothing without events', () => {
    expect(build({})).toEqual([])
  })

  it('maps each kind to its own key, actor/action and status', () => {
    const items = build({
      executions: [execution({ status: 'running', adapterType: 'claude', startedAt: 300 })],
      changes: [change({ actor: 'agent', action: 'checklist.added', createdAt: 200 })],
      transitions: [transition({ triggeredBy: 'automatic', createdAt: 100 })],
    })
    expect(items.map(item => item.key)).toEqual(['execution:exec-1', 'change:change-1', 'transition:transition-1'])
    expect(items.map(item => item.kind)).toEqual(['agent', 'change', 'transition'])
    expect(items[0]).toMatchObject({ actor: 'claude', action: '执行', status: 'running' })
    expect(items[1]).toMatchObject({ actor: ACTOR_LABELS.agent, action: CHANGE_ACTION_LABELS['checklist.added'], status: null })
    expect(items[2]).toMatchObject({ actor: TRIGGER_LABELS.automatic, action: '移动卡片', detailText: '待开发 → 开发中', status: null })
  })

  it('merges the three kinds newest first', () => {
    const items = build({
      executions: [execution({ id: 'a', startedAt: 10 })],
      changes: [change({ id: 'b', createdAt: 30 })],
      transitions: [transition({ id: 'c', createdAt: 20 })],
    })
    expect(items.map(item => item.key)).toEqual(['change:b', 'transition:c', 'execution:a'])
  })

  it('sorts within one kind as well', () => {
    const items = build({
      executions: [execution({ id: 'old', startedAt: 10 }), execution({ id: 'new', startedAt: 40 })],
    })
    expect(items.map(item => item.key)).toEqual(['execution:new', 'execution:old'])
  })

  it('uses the live output for a pending or running execution', () => {
    const items = build({
      executions: [execution({ status: 'running', resultSummary: '历史摘要' })],
      liveOutput: '实时输出',
    })
    expect(items[0]!.detailText).toBe('实时输出')
  })

  it('falls back to the placeholder while an execution streams without output', () => {
    expect(build({ executions: [execution({ status: 'pending' })] })[0]!.detailText)
      .toBe('Agent 正在执行，等待结果。')
  })

  it('uses the result summary for a finished execution', () => {
    const items = build({
      executions: [execution({ status: 'succeeded', resultSummary: '完成' })],
      liveOutput: '残留输出',
    })
    expect(items[0]!.detailText).toBe('完成')
  })

  it('keeps unknown actor / action / trigger codes readable', () => {
    const items = build({
      changes: [change({ actor: 'robot' as CardChange['actor'], action: 'card.exploded' })],
      transitions: [transition({ triggeredBy: 'unknown' as Transition['triggeredBy'] })],
    })
    expect(items[0]!.actor).toBe('robot')
    expect(items[0]!.action).toBe('card.exploded')
    // 未知列名回退为列 key 本身
    expect(build({ transitions: [transition()] })[0]!.detailText).toBe('待开发 → 开发中')
  })

  it('exposes the execution status labels used by the feed', () => {
    expect(EXECUTION_STATUS_LABELS.running).toBe('执行中')
  })
})

describe('activityPreview', () => {
  const items = build({
    executions: [
      execution({ id: 'e1', startedAt: 5 }),
      execution({ id: 'e2', startedAt: 4 }),
    ],
    changes: [
      change({ id: 'c1', createdAt: 3 }),
      change({ id: 'c2', createdAt: 2 }),
    ],
    transitions: [transition({ id: 't1', createdAt: 1 })],
  })

  it('shows only the newest three by default', () => {
    expect(ACTIVITY_PREVIEW_LIMIT).toBe(3)
    expect(activityPreview(items).map(item => item.key))
      .toEqual(['execution:e1', 'execution:e2', 'change:c1'])
  })

  it('shows everything when fewer than the limit is available', () => {
    expect(activityPreview(items.slice(0, 2))).toHaveLength(2)
    expect(activityPreview([])).toEqual([])
  })

  it('accepts an explicit limit', () => {
    expect(activityPreview(items, 1).map(item => item.key)).toEqual(['execution:e1'])
  })
})

it('groups only adjacent changes by the same actor and second and keeps the original entries', () => {
  const items = buildActivityItems({
    executions: [], transitions: [],
    changes: [3002, 3001, 2999].map(t => change({ id: String(t), action: 'checklist.deleted', createdAt: t })),
  }, { liveOutput: '', columnName: value => value })
  expect(activityGroups(items).map(group => group.entries.length)).toEqual([2, 1])
  expect(activityGroups(items).flatMap(group => group.entries)).toEqual(items)
})

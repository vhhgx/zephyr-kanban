import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, DomainError } from '../src/index.js'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function ids(): () => string {
  let value = 0
  return () => `id-${++value}`
}

describe('SQLite storage', () => {
  it('creates every authoritative MVP table', () => {
    const core = createKanbanCore(':memory:')
    const rows = core.database.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
    `).all() as Array<{ name: string }>
    expect(rows.map(row => row.name)).toEqual(expect.arrayContaining([
      'auth_credentials',
      'cards',
      'columns',
      'comments',
      'executions',
      'knowledge_entries',
      'projects',
      'schema_migrations',
      'settings',
      'tokens',
      'transitions',
      'triggers',
    ]))
    // 增量迁移也会补记版本号，因此最大版本反映完整迁移历史（含 016 卡片 Git、018 审查批次等）。
    expect(core.database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()).toEqual({ version: 23 })
    core.close()
  })

  it('uses project revisions for the global board revision', () => {
    const core = createKanbanCore(':memory:', { id: ids(), now: () => 1_000 })
    const first = core.projects.create({ name: 'First', path: '/workspace/first' })
    const second = core.projects.create({ name: 'Second', path: '/workspace/second' })
    expect(core.projects.globalBoard().revision).toBe(0)

    core.cards.create({ projectId: first.id, type: 'task', title: 'One' })
    core.cards.create({ projectId: second.id, type: 'bug', title: 'Two' })

    expect(core.projects.globalBoard().revision).toBe(2)
    core.close()
  })

  it('persists a complete project board across restart', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-kanban-'))
    temporaryDirectories.push(directory)
    const databaseFile = join(directory, 'kanban.db')
    const first = createKanbanCore(databaseFile, { id: ids(), now: () => 1_000 })
    const project = first.projects.create({ name: 'Atlas', path: join(directory, 'atlas') })
    first.cards.create({ projectId: project.id, type: 'bug', title: 'Repair cache invalidation' })
    first.close()

    const second = createKanbanCore(databaseFile)
    const board = second.projects.board(project.id)
    expect(board.columns).toHaveLength(9)
    expect(board.cards).toHaveLength(2)
    expect(board.cards.find(card => card.type === 'project')).toMatchObject({
      title: 'Atlas',
      columnKey: 'project',
    })
    expect(board.cards.find(card => card.type === 'bug')).toMatchObject({
      title: 'Repair cache invalidation',
      columnKey: 'ready',
    })
    second.close()
  })

  it('enforces one project per normalized path', () => {
    const core = createKanbanCore(':memory:', { id: ids(), now: () => 1_000 })
    core.projects.create({ name: 'First', path: '/workspace/atlas' })
    expect(() => core.projects.create({ name: 'Second', path: '/workspace/atlas' }))
      .toThrowError(DomainError)
    try {
      core.projects.create({ name: 'Second', path: '/workspace/atlas' })
    } catch (error) {
      expect(error).toMatchObject({ code: 'conflict' })
    }
    core.close()
  })

  it('lists pending triggers for a project filtered and ordered by creation', () => {
    const core = createKanbanCore(':memory:', { id: ids(), now: () => 1_000 })
    const first = core.projects.create({ name: 'First', path: '/workspace/queue-first' })
    const second = core.projects.create({ name: 'Second', path: '/workspace/queue-second' })
    const cardA = core.cards.create({ projectId: first.id, type: 'task', title: 'A' })
    const cardB = core.cards.create({ projectId: first.id, type: 'task', title: 'B' })
    const cardC = core.cards.create({ projectId: second.id, type: 'task', title: 'C' })
    const insertPending = (id: string, cardId: string, createdAt: number) => core.repository.insertTrigger({
      id,
      cardId,
      transitionId: null,
      action: 'run_development',
      idempotencyKey: `key:${id}`,
      actionFingerprint: `fingerprint:${id}`,
      adapterType: null,
      permissionMode: null,
      reviewScope: [],
      status: 'pending',
      attemptCount: 0,
      leaseUntil: null,
      lastError: null,
      createdAt,
      updatedAt: createdAt,
    })
    insertPending('trigger-b', cardB.id, 100)
    insertPending('trigger-a', cardA.id, 100)
    insertPending('trigger-c', cardA.id, 50)
    insertPending('trigger-other-project', cardC.id, 10)
    core.repository.insertTrigger({
      id: 'trigger-claimed',
      cardId: cardB.id,
      transitionId: null,
      action: 'run_development',
      idempotencyKey: 'key:trigger-claimed',
      actionFingerprint: 'fingerprint:trigger-claimed',
      adapterType: null,
      permissionMode: null,
      reviewScope: [],
      status: 'claimed',
      attemptCount: 1,
      leaseUntil: 9_999,
      lastError: null,
      createdAt: 5,
      updatedAt: 5,
    })

    expect(core.repository.listPendingTriggersForProject(first.id).map(trigger => trigger.id))
      .toEqual(['trigger-c', 'trigger-a', 'trigger-b'])
    expect(core.repository.listPendingTriggersForProject(second.id).map(trigger => trigger.id))
      .toEqual(['trigger-other-project'])
    core.close()
  })

  it('returns only the latest execution per card', () => {
    const core = createKanbanCore(':memory:', { id: ids(), now: () => 1_000 })
    const project = core.projects.create({ name: 'Latest', path: '/workspace/latest' })
    const firstCard = core.cards.create({ projectId: project.id, type: 'task', title: 'One' })
    const secondCard = core.cards.create({ projectId: project.id, type: 'task', title: 'Two' })
    const insertExecution = (id: string, cardId: string, startedAt: number, status: 'succeeded' | 'failed') =>
      core.repository.insertExecution({
        id,
        cardId,
        triggerId: null,
        sessionId: null,
        adapterType: 'fake',
        status,
        promptSnapshot: 'prompt',
        resultSummary: null,
        exitCode: status === 'succeeded' ? 0 : 1,
        inputTokens: null,
        outputTokens: null,
        tokenEstimated: true,
        startedAt,
        endedAt: startedAt + 1,
      })
    insertExecution('exec-old', firstCard.id, 100, 'succeeded')
    insertExecution('exec-new', firstCard.id, 200, 'failed')
    insertExecution('exec-tie-a', secondCard.id, 300, 'succeeded')
    insertExecution('exec-tie-b', secondCard.id, 300, 'failed')

    const latest = new Map(core.repository.listLatestExecutions().map(execution => [execution.cardId, execution]))
    expect(latest.size).toBe(2)
    expect(latest.get(firstCard.id)?.id).toBe('exec-new')
    expect(latest.get(secondCard.id)?.id).toBe('exec-tie-b')
    core.close()
  })

  it('exposes per-card execution activity on the global board snapshot', () => {
    const core = createKanbanCore(':memory:', { id: ids(), now: () => 1_000 })
    const project = core.projects.create({ name: 'Activity', path: '/workspace/activity' })
    const running = core.cards.create({ projectId: project.id, type: 'task', title: 'Running' })
    const failed = core.cards.create({ projectId: project.id, type: 'task', title: 'Failed' })
    const queued = core.cards.create({ projectId: project.id, type: 'task', title: 'Queued' })
    const idle = core.cards.create({ projectId: project.id, type: 'task', title: 'Idle' })
    core.repository.insertExecution({
      id: 'exec-running',
      cardId: running.id,
      triggerId: null,
      sessionId: null,
      adapterType: 'fake',
      status: 'running',
      promptSnapshot: 'prompt',
      resultSummary: null,
      exitCode: null,
      inputTokens: null,
      outputTokens: null,
      tokenEstimated: true,
      startedAt: 100,
      endedAt: null,
    })
    core.repository.insertExecution({
      id: 'exec-failed',
      cardId: failed.id,
      triggerId: null,
      sessionId: null,
      adapterType: 'fake',
      status: 'failed',
      promptSnapshot: 'prompt',
      resultSummary: 'boom',
      exitCode: 1,
      inputTokens: null,
      outputTokens: null,
      tokenEstimated: true,
      startedAt: 100,
      endedAt: 101,
    })
    core.repository.insertTrigger({
      id: 'trigger-queued',
      cardId: queued.id,
      transitionId: null,
      action: 'run_development',
      idempotencyKey: 'key:trigger-queued',
      actionFingerprint: 'fingerprint:trigger-queued',
      adapterType: null,
      permissionMode: null,
      reviewScope: [],
      status: 'pending',
      attemptCount: 0,
      leaseUntil: null,
      lastError: null,
      createdAt: 100,
      updatedAt: 100,
    })

    const snapshot = core.projects.globalBoard()
    expect(snapshot.cardActivity[running.id]).toEqual({ running: true, queued: false, queuePosition: null, failed: false })
    expect(snapshot.cardActivity[failed.id]).toEqual({ running: false, queued: false, queuePosition: null, failed: true })
    expect(snapshot.cardActivity[queued.id]).toEqual({ running: false, queued: true, queuePosition: 1, failed: false })
    expect(snapshot.cardActivity[idle.id]).toBeUndefined()
    core.close()
  })

  it('persists global settings with validation', () => {
    const core = createKanbanCore(':memory:')
    expect(core.settings.get()).toEqual({ documentMode: 'project', defaultDocumentRoot: null, codexSandbox: null, defaultAdapter: null, gitSplitGranularity: 'task', gitGuideDismissed: false, worktreeRetention: 'keep', defaultPermissionModes: {} })

    core.settings.update({ defaultDocumentRoot: '/workspace/docs-shared', documentMode: 'central', codexSandbox: 'danger-full-access', defaultAdapter: 'kimi', gitSplitGranularity: 'document', gitGuideDismissed: true, worktreeRetention: 'merge-and-delete', defaultPermissionModes: {} })
    expect(core.settings.get()).toEqual({ documentMode: 'central', defaultDocumentRoot: '/workspace/docs-shared', codexSandbox: 'danger-full-access', defaultAdapter: 'kimi', gitSplitGranularity: 'document', gitGuideDismissed: true, worktreeRetention: 'merge-and-delete', defaultPermissionModes: {} })

    core.settings.update({ defaultDocumentRoot: null, codexSandbox: null, defaultAdapter: null })
    expect(core.settings.get()).toEqual({ documentMode: 'central', defaultDocumentRoot: null, codexSandbox: null, defaultAdapter: null, gitSplitGranularity: 'document', gitGuideDismissed: true, worktreeRetention: 'merge-and-delete', defaultPermissionModes: {} })

    expect(() => core.settings.update({ defaultDocumentRoot: 'relative/path' })).toThrow('文档库路径必须是绝对路径')
    expect(() => core.settings.update({ documentMode: 'unknown' as never })).toThrow('文档管理模式必须是 central 或 project')
    expect(() => core.settings.update({ codexSandbox: 'bogus' as never })).toThrow('Codex 沙箱模式必须是')
    expect(() => core.settings.update({ gitSplitGranularity: 'bogus' as never })).toThrow('工作树拆分维度必须是')
    expect(() => core.settings.update({ worktreeRetention: 'bogus' as never })).toThrow('工作树留存策略必须是')
    core.close()
  })
})

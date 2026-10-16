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
    // 增量迁移也会补记版本号，因此最大版本反映完整迁移历史（含 016 卡片 Git、018 审查批次、025 版本容器卡、026 触发器 Git 基线等）。
    expect(core.database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()).toEqual({ version: 26 })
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
    expect(core.settings.get()).toEqual({ codexSandbox: null, defaultAdapter: null, gitSplitGranularity: 'task', gitGuideDismissed: false, worktreeRetention: 'keep', defaultPermissionModes: {}, preferredFont: null, gitAutoCommitNonWorktree: false, gitCommitTemplate: '{type}({scope}): {title}', terminalFontFamily: null, terminalFontSize: null, terminalLineHeight: null, terminalCursorStyle: null, terminalCursorBlink: null })

    // 危险档（无沙箱/全放行）只有回环或 admin 令牌可写：默认拒绝，显式 privileged 才放行。
    expect(() => core.settings.update({ codexSandbox: 'danger-full-access' })).toThrow('仅限本机或管理员令牌使用')
    expect(() => core.settings.update({ defaultPermissionModes: { codex: 'danger-full-access' } })).toThrow('仅限本机或管理员令牌使用')

    core.settings.update({ codexSandbox: 'danger-full-access', defaultAdapter: 'kimi', gitSplitGranularity: 'document', gitGuideDismissed: true, worktreeRetention: 'merge-and-delete', defaultPermissionModes: {} }, { allowDangerousPermissionModes: true })
    expect(core.settings.get()).toEqual({ codexSandbox: 'danger-full-access', defaultAdapter: 'kimi', gitSplitGranularity: 'document', gitGuideDismissed: true, worktreeRetention: 'merge-and-delete', defaultPermissionModes: {}, preferredFont: null, gitAutoCommitNonWorktree: false, gitCommitTemplate: '{type}({scope}): {title}', terminalFontFamily: null, terminalFontSize: null, terminalLineHeight: null, terminalCursorStyle: null, terminalCursorBlink: null })

    core.settings.update({ codexSandbox: null, defaultAdapter: null })
    expect(core.settings.get()).toEqual({ codexSandbox: null, defaultAdapter: null, gitSplitGranularity: 'document', gitGuideDismissed: true, worktreeRetention: 'merge-and-delete', defaultPermissionModes: {}, preferredFont: null, gitAutoCommitNonWorktree: false, gitCommitTemplate: '{type}({scope}): {title}', terminalFontFamily: null, terminalFontSize: null, terminalLineHeight: null, terminalCursorStyle: null, terminalCursorBlink: null })

    // 非危险档不受特权限制。
    core.settings.update({ defaultPermissionModes: { codex: 'workspace-write' } })
    expect(core.settings.get().defaultPermissionModes).toEqual({ codex: 'workspace-write' })

    expect(() => core.settings.update({ codexSandbox: 'bogus' as never })).toThrow('Codex 沙箱模式必须是')
    expect(() => core.settings.update({ gitSplitGranularity: 'bogus' as never })).toThrow('工作树拆分维度必须是')
    expect(() => core.settings.update({ worktreeRetention: 'bogus' as never })).toThrow('工作树留存策略必须是')
    core.close()
  })

  it('validates the remaining settings fields and normalizes empty values', () => {
    const core = createKanbanCore(':memory:')

    expect(() => core.settings.update({ defaultAdapter: 'Bad Name' })).toThrow('默认 CLI Agent 必须是合法的 adapter 类型名')
    expect(() => core.settings.update({ gitGuideDismissed: 'yes' as never })).toThrow('gitGuideDismissed 必须是布尔值')
    expect(() => core.settings.update({ defaultPermissionModes: [] as never })).toThrow('默认权限模式必须是对象')
    expect(() => core.settings.update({ defaultPermissionModes: { codex: '' } })).toThrow('默认权限模式的键或值不合法')
    expect(() => core.settings.update({ preferredFont: 'Bad;Font' })).toThrow('字体名称不合法')
    expect(() => core.settings.update({ gitAutoCommitNonWorktree: 'yes' as never })).toThrow('gitAutoCommitNonWorktree 必须是布尔值')
    // 模板必须是单行且不超长：换行会让 commit message 结构被破坏
    expect(() => core.settings.update({ gitCommitTemplate: 'a\nb' })).toThrow('提交模板必须是 200 字符以内的单行文本')
    // 终端设置：字体名同样走 CSS 注入防线，字号限 6..40，光标样式限枚举。
    expect(() => core.settings.update({ terminalFontFamily: 'Bad;Font' })).toThrow('终端字体名称不合法')
    expect(() => core.settings.update({ terminalFontSize: 3 })).toThrow('终端字号必须是 6..40 之间的整数')
    expect(() => core.settings.update({ terminalFontSize: 12.5 })).toThrow('终端字号必须是 6..40 之间的整数')
    expect(() => core.settings.update({ terminalLineHeight: 50 })).toThrow('终端行高必须是 80..200 之间的整数')
    expect(() => core.settings.update({ terminalLineHeight: 120.5 })).toThrow('终端行高必须是 80..200 之间的整数')
    expect(() => core.settings.update({ terminalCursorStyle: 'bogus' as never })).toThrow('终端光标样式必须是')

    // 空值表示「回落到默认」：字体为 null，提交模板回到内置约定式提交头
    expect(core.settings.update({ preferredFont: '   ' }).preferredFont).toBeNull()
    expect(core.settings.update({ gitCommitTemplate: '   ' }).gitCommitTemplate).toBe('{type}({scope}): {title}')
    expect(core.settings.update({ gitCommitTemplate: 'fix({scope}): {title}' }).gitCommitTemplate).toBe('fix({scope}): {title}')
    expect(core.settings.update({ preferredFont: 'Fira Code' }).preferredFont).toBe('Fira Code')
    expect(core.settings.update({ gitAutoCommitNonWorktree: true }).gitAutoCommitNonWorktree).toBe(true)
    expect(core.settings.update({ defaultAdapter: '' }).defaultAdapter).toBeNull()

    // 终端设置读写与回落。
    expect(core.settings.update({ terminalFontFamily: 'JetBrains Mono', terminalFontSize: 14, terminalLineHeight: 130, terminalCursorStyle: 'bar', terminalCursorBlink: false }).terminalFontFamily).toBe('JetBrains Mono')
    expect(core.settings.get()).toMatchObject({ terminalFontFamily: 'JetBrains Mono', terminalFontSize: 14, terminalLineHeight: 130, terminalCursorStyle: 'bar', terminalCursorBlink: false })
    expect(core.settings.update({ terminalFontFamily: '   ', terminalFontSize: null, terminalLineHeight: null, terminalCursorStyle: null, terminalCursorBlink: null })).toMatchObject({ terminalFontFamily: null, terminalFontSize: null, terminalLineHeight: null, terminalCursorStyle: null, terminalCursorBlink: null })
    core.close()
  })

  it('upgrades a pre-025 database to the version-card schema without losing cards', () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-kanban-'))
    temporaryDirectories.push(directory)
    const databaseFile = join(directory, 'kanban.db')
    const before = createKanbanCore(databaseFile, { id: ids(), now: () => 1_000 })
    const project = before.projects.create({ name: 'Atlas', path: '/workspace/atlas' })
    const task = before.cards.create({ projectId: project.id, type: 'task', title: 'Legacy task' })
    before.close()

    // 把库改回 025 之前的状态：cards 表的 type 白名单不含 version、没有 version_card_id 列，
    // schema_migrations 里删掉 25——模拟老库第一次跑新代码。
    const raw = createKanbanCore(databaseFile)
    raw.database.pragma('foreign_keys = OFF')
    raw.database.exec(`
      CREATE TABLE cards_legacy (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('project', 'requirement', 'feature', 'bug', 'task', 'acceptance', 'memo')),
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        acceptance_criteria TEXT NOT NULL DEFAULT '',
        column_key TEXT NOT NULL,
        position REAL NOT NULL,
        session_id TEXT,
        session_adapter_type TEXT,
        context_snapshot TEXT,
        review_kind TEXT CHECK (review_kind IS NULL OR review_kind IN ('knowledge_change')),
        review_type TEXT,
        source_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
        parent_card_id TEXT REFERENCES cards(id) ON DELETE CASCADE,
        priority TEXT NOT NULL DEFAULT 'none' CHECK (priority IN ('none', 'low', 'medium', 'high')),
        tags_json TEXT NOT NULL DEFAULT '[]',
        card_number INTEGER,
        memo_analysis TEXT,
        memo_format TEXT,
        due_at INTEGER,
        archived_at INTEGER,
        git_branch TEXT,
        worktree_path TEXT,
        review_batch_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (project_id, column_key) REFERENCES columns(project_id, key),
        CHECK ((type = 'project' AND column_key = 'project') OR type <> 'project')
      );
      INSERT INTO cards_legacy SELECT id, project_id, type, title, body, acceptance_criteria, column_key, position,
        session_id, session_adapter_type, context_snapshot, review_kind, review_type, source_card_id, parent_card_id,
        priority, tags_json, card_number, memo_analysis, memo_format, due_at, archived_at,
        git_branch, worktree_path, review_batch_id, created_at, updated_at FROM cards;
      DROP TABLE cards;
      ALTER TABLE cards_legacy RENAME TO cards;
      DELETE FROM schema_migrations WHERE version = 25;
    `)
    raw.database.pragma('foreign_keys = ON')
    raw.close()

    const after = createKanbanCore(databaseFile, { id: ids(), now: () => 2_000 })
    const columns = after.database.pragma('table_info(cards)') as readonly { name: string }[]
    expect(columns.some(column => column.name === 'version_card_id')).toBe(true)
    const definition = after.database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cards'").get() as { sql: string }
    expect(definition.sql).toContain("'version'")
    expect(after.repository.getCard(task.id)).toMatchObject({ title: 'Legacy task', columnKey: 'ready', versionCardId: null })
    const version = after.cards.create({ projectId: project.id, type: 'version', title: 'v2.0' })
    expect(version).toMatchObject({ title: '2.0.0', columnKey: 'release' })
    expect(after.database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()).toEqual({ version: 26 })
    after.close()
  })
})

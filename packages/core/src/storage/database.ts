import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import { manualAcceptanceMigration } from './migrations/036-manual-acceptance.js'
import { REVIEW_FIXES_MIGRATION } from './migrations/038-review-fixes.js'
import { MEMOS_MIGRATION } from './migrations/039-memos.js'
import { TRIGGER_GIT_ISOLATION_MIGRATION } from './migrations/037-trigger-git-isolation.js'
import { SYSTEM_CARDS_MIGRATION, SYSTEM_MIGRATION } from './migrations/034-system.js'
import { INITIAL_MIGRATION } from './migrations/001-initial.js'
import { PROJECT_REVISION_MIGRATION } from './migrations/002-project-revision.js'
import { TRIGGER_AGENT_OPTIONS_MIGRATION } from './migrations/003-trigger-agent-options.js'
import { CARD_DETAILS_MIGRATION } from './migrations/004-card-details.js'
import { GLOBAL_BOARD_COLUMNS_MIGRATION } from './migrations/005-global-board-columns.js'
import { REVIEWS_AND_HISTORY_MIGRATION } from './migrations/006-reviews-and-history.js'
import { DOCUMENT_REVIEW_KIND_MIGRATION } from './migrations/007-document-review-kind.js'
import { TRIGGER_REVIEW_SCOPE_MIGRATION } from './migrations/008-trigger-review-scope.js'
import { EXECUTION_RECOVERY_MIGRATION } from './migrations/009-execution-recovery.js'
import { CARD_ARCHIVE_MIGRATION } from './migrations/010-card-archive.js'
import { SETTINGS_MIGRATION } from './migrations/011-settings.js'
import { FEATURE_CARD_MIGRATION } from './migrations/012-feature-card.js'
import { CARD_NUMBER_MIGRATION } from './migrations/013-card-number.js'
import { MEMO_FIELDS_MIGRATION, CARDS_TYPE_CHECK_REBUILD_MIGRATION } from './migrations/014-memo.js'
import { KNOWLEDGE_INJECTED_MIGRATION } from './migrations/015-knowledge-injected.js'
import { CARD_GIT_MIGRATION } from './migrations/016-card-git.js'
import { REVIEW_BATCH_MIGRATION } from './migrations/018-review-batch.js'
import { REVIEW_TRIGGER_ADAPTERS_MIGRATION } from './migrations/019-review-trigger-adapters.js'
import { PROJECT_DEV_BRANCH_MIGRATION } from './migrations/020-project-dev-branch.js'
import { CARD_REVIEW_BATCH_MIGRATION } from './migrations/021-card-review-batch.js'
import { ANNOTATION_CONTEXT_MIGRATION } from './migrations/022-annotation-context.js'
import { REVIEW_SOURCE_URL_MIGRATION } from './migrations/023-review-source-url.js'
import { REQUIREMENT_MESSAGE_CHANNEL_MIGRATION } from './migrations/024-requirement-message-channel.js'
import { VERSION_CARD_MIGRATION } from './migrations/025-version-card.js'
import { TRIGGER_GIT_BASE_MIGRATION } from './migrations/026-trigger-git-base.js'
import { RUN_GROUPS_AND_MODEL_MIGRATION } from './migrations/027-run-groups-and-model.js'
import { ROUTING_DECISIONS_MIGRATION } from './migrations/028-routing-decisions.js'
import { TRIGGER_WRITE_CLASS_MIGRATION } from './migrations/029-trigger-write-class.js'
import { SESSION_AGENT_MIGRATION } from './migrations/030-session-agent.js'
import { EXECUTION_TOKEN_METRICS_MIGRATION } from './migrations/031-execution-token-metrics.js'
import { EXECUTION_CHANGED_FILES_MIGRATION } from './migrations/032-execution-changed-files.js'

import { COLLABORATION_MIGRATION } from './migrations/033-collaboration.js'

interface Migration {
  readonly version: number
  readonly name: string
  readonly sql: string
}

const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial', sql: INITIAL_MIGRATION },
  { version: 2, name: 'project-revision', sql: PROJECT_REVISION_MIGRATION },
  { version: 3, name: 'trigger-agent-options', sql: TRIGGER_AGENT_OPTIONS_MIGRATION },
  { version: 4, name: 'card-details', sql: CARD_DETAILS_MIGRATION },
  { version: 5, name: 'global-board-columns', sql: GLOBAL_BOARD_COLUMNS_MIGRATION },
  { version: 6, name: 'reviews-and-history', sql: REVIEWS_AND_HISTORY_MIGRATION },
  { version: 7, name: 'document-review-kind', sql: DOCUMENT_REVIEW_KIND_MIGRATION },
  { version: 8, name: 'trigger-review-scope', sql: TRIGGER_REVIEW_SCOPE_MIGRATION },
  { version: 9, name: 'execution-recovery', sql: EXECUTION_RECOVERY_MIGRATION },
  { version: 10, name: 'card-archive', sql: CARD_ARCHIVE_MIGRATION },
  { version: 11, name: 'settings', sql: SETTINGS_MIGRATION },
]

export type KanbanDatabase = Database.Database

export function migrateDatabase(database: KanbanDatabase): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `)

  // 按「该版本是否已登记」判断，而不是 `version <= MAX(version)`：增量迁移会在下面补记
  // 12–25 号，用 MAX 比较会让未来新增的小于等于 25 的版本号被静默跳过（17 号还是空号）。
  const applied = new Set(
    (database.prepare('SELECT version FROM schema_migrations').all() as readonly { version: number }[])
      .map(row => row.version),
  )
  const apply = database.transaction((migration: Migration) => {
    database.exec(migration.sql)
    database.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
      .run(migration.version, migration.name, Date.now())
  })

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue
    apply(migration)
  }

  /**
   * 增量迁移的通用执行器：单条语句失败不影响其余，但「列已存在」以外的错误必须抛出。
   * 整段包在事务里 —— 历史实现是裸 `exec`，中途失败会留下半应用状态，而补列的守卫
   * 只看第一列，于是「memo_analysis 加了、memo_format 没加」这类状态永远不再重试。
   */
  const runMigration = (sql: string): void => {
    database.transaction(() => {
      for (const statement of sql.split(';').map(item => item.trim()).filter(item => item !== '')) {
        try {
          database.exec(statement)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (!/duplicate column name/i.test(message)) throw error
        }
      }
    })()
  }
  const hasColumn = (table: string, column: string): boolean =>
    (database.pragma(`table_info(${table})`) as readonly { name: string }[]).some(item => item.name === column)
  /** 目标列里有任意一列缺失就跑一次（脚本本身容忍已存在的列），从而自愈半应用的旧库。 */
  const ensureColumns = (table: string, columns: readonly string[], sql: string): void => {
    if (columns.every(column => hasColumn(table, column))) return
    runMigration(sql)
  }

  // Session tables are additive and kept outside the versioned list so older
  // databases receive them without changing the established schema version.
  database.exec(FEATURE_CARD_MIGRATION)
  // 卡片编号同样为增量迁移：ALTER 语句按列存在性幂等，回填与索引语句自身幂等。
  ensureColumns('cards', ['card_number'], CARD_NUMBER_MIGRATION)
  // 011 曾被原地修改加入 checklist status 列而版本号未变，老库不会重放该语句；
  // 这里按列存在性补齐，历史已完成项回填为 passed（该回填不可重复执行，故必须带守卫）。
  if (!hasColumn('checklist_items', 'status')) {
    runMigration(`
      ALTER TABLE checklist_items ADD COLUMN status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','passed','failed','na'));
      UPDATE checklist_items SET status = 'passed' WHERE completed = 1;
    `)
  }
  // 备忘分析字段同样是增量迁移：新库由 001+ 建出，老库按列存在性补齐。
  ensureColumns('cards', ['memo_analysis', 'memo_format'], MEMO_FIELDS_MIGRATION)
  // 知识条目的注入开关：INDEX.md 默认不注入。
  ensureColumns('knowledge_entries', ['injected'], KNOWLEDGE_INJECTED_MIGRATION)
  // cards 的 type CHECK 白名单不含 memo 时整体重建表（SQLite 无法修改 CHECK）。
  // 重建须在 memo 列补齐之后执行，并临时关闭 foreign_keys（DROP 被引用表所必需）。
  const cardsDefinition = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cards'").get() as { sql: string }
  if (!cardsDefinition.sql.includes("'memo'")) {
    database.pragma('foreign_keys = OFF')
    try {
      database.transaction(() => database.exec(CARDS_TYPE_CHECK_REBUILD_MIGRATION))()
    } finally {
      database.pragma('foreign_keys = ON')
    }
  }
  // 卡片 Git 隔离列：增量迁移，按列存在性幂等（须在表重建之后检查）。
  ensureColumns('cards', ['git_branch', 'worktree_path'], CARD_GIT_MIGRATION)
  // 多模型审查批次列：同样按列存在性幂等补齐。
  ensureColumns('executions', ['review_batch_id', 'review_role'], REVIEW_BATCH_MIGRATION)
  ensureColumns('triggers', ['review_adapters_json'], REVIEW_TRIGGER_ADAPTERS_MIGRATION)
  ensureColumns('projects', ['dev_branch'], PROJECT_DEV_BRANCH_MIGRATION)
  ensureColumns('cards', ['review_batch_id'], CARD_REVIEW_BATCH_MIGRATION)
  ensureColumns('document_reviews', ['source_url'], REVIEW_SOURCE_URL_MIGRATION)
  ensureColumns('document_annotations', ['context_before', 'context_after'], ANNOTATION_CONTEXT_MIGRATION)
  ensureColumns('requirement_session_messages', ['channel'], REQUIREMENT_MESSAGE_CHANNEL_MIGRATION)
  ensureColumns('requirement_session_messages', ['images_json'], 'ALTER TABLE requirement_session_messages ADD COLUMN images_json TEXT')
  // 触发器 Git 基线列：per-trigger 持久化，排队/恢复执行不再丢失显式基线。
  ensureColumns('triggers', ['git_base'], TRIGGER_GIT_BASE_MIGRATION)
  ensureColumns('triggers', ['git_isolation'], TRIGGER_GIT_ISOLATION_MIGRATION)
  // 执行组与模型：补齐 run_group_id/run_role/model 以及 triggers 的路由字段。
  ensureColumns('executions', ['run_group_id', 'run_role', 'model'], RUN_GROUPS_AND_MODEL_MIGRATION)
  ensureColumns('triggers', ['resolved_adapter', 'resolved_model', 'routing_state', 'decision_id', 'run_plan_json'], RUN_GROUPS_AND_MODEL_MIGRATION)
  // 路由决策日志表与索引：全部使用 IF NOT EXISTS，在事务中幂等执行，避免建表成功但索引漏建。
  database.transaction(() => database.exec(ROUTING_DECISIONS_MIGRATION))()
  // 触发器写入类别：路由阶段算出，执行期据此决定串行/并行调度。
  ensureColumns('triggers', ['write_class'], TRIGGER_WRITE_CLASS_MIGRATION)
  // 全局/需求会话的 CLI 绑定列：支持无卡多轮续跑。
  ensureColumns('requirement_sessions', ['adapter_type', 'cli_session_id'], SESSION_AGENT_MIGRATION)
  // 执行记录补充缓存 Token 与首字/API 耗时指标。
  ensureColumns('executions', ['cache_read_tokens', 'cache_write_tokens', 'first_token_at', 'duration_api_ms'], EXECUTION_TOKEN_METRICS_MIGRATION)
  // 执行记录补充本次改动文件清单，供 Diff 抽屉按次过滤。
  ensureColumns('executions', ['changed_files_json'], EXECUTION_CHANGED_FILES_MIGRATION)
  // 版本容器卡：cards.type 白名单不含 version 时整体重建表并追加 version_card_id
  // （须在 016/021 的增量列补齐之后执行，INSERT ... SELECT 直接引用它们）。
  const cardsDefinitionForVersion = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cards'").get() as { sql: string }
  if (!cardsDefinitionForVersion.sql.includes("'version'")) {
    database.pragma('foreign_keys = OFF')
    try {
      database.transaction(() => database.exec(VERSION_CARD_MIGRATION))()
    } finally {
      database.pragma('foreign_keys = ON')
    }
  }
  database.transaction(() => database.exec(COLLABORATION_MIGRATION))()
  if (!database.prepare("SELECT 1 FROM pragma_table_info('cards') WHERE name='repo_scope'").get()) {
    database.pragma('foreign_keys = OFF')
    try {
      database.transaction(() => database.exec(SYSTEM_CARDS_MIGRATION))()
    } finally { database.pragma('foreign_keys = ON') }
  }
  ensureColumns('executions', ['repo_id','module_id'], 'ALTER TABLE executions ADD COLUMN repo_id TEXT; ALTER TABLE executions ADD COLUMN module_id TEXT;')
  database.transaction(() => database.exec(SYSTEM_MIGRATION))()
  const hasBoardMode = hasColumn('cards', 'board_mode')
  if (!hasBoardMode || !applied.has(36)) {
    database.pragma('foreign_keys = OFF')
    try {
      database.transaction(() => {
        database.exec(manualAcceptanceMigration(hasBoardMode))
        database.prepare("INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (36, 'manual-acceptance', ?)").run(Date.now())
        if (database.prepare('PRAGMA foreign_key_check').get()) throw new Error('看板迁移发现失效的外键，已回滚')
      })()
    } finally {
      database.pragma('foreign_keys = ON')
    }
  }
  database.exec(REVIEW_FIXES_MIGRATION)
  if (!applied.has(39)) apply({ version: 39, name: 'memos', sql: MEMOS_MIGRATION })
  // 增量迁移按列存在性执行，版本号未进 MIGRATIONS 数组；这里补记 schema_migrations，
  // 让表里能还原完整迁移历史（审计 AUD-08）。
  const record = database.prepare('INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
  for (const [version, name] of ADDITIVE_MIGRATIONS) record.run(version, name, Date.now())
}

/** 增量（列存在性）迁移的版本登记：仅用于补全历史，不参与执行。 */
const ADDITIVE_MIGRATIONS: readonly (readonly [number, string])[] = [
  [12, 'feature-card'],
  [13, 'card-number'],
  [14, 'memo'],
  [15, 'knowledge-injected'],
  [16, 'card-git'],
  [18, 'review-batch'],
  [19, 'review-trigger-adapters'],
  [20, 'project-dev-branch'],
  [21, 'card-review-batch'],
  [22, 'annotation-context'],
  [23, 'review-source-url'],
  [24, 'requirement-message-channel'],
  [25, 'version-card'],
  [26, 'trigger-git-base'],
  [27, 'run-groups-and-model'],
  [28, 'routing-decisions'],
  [29, 'trigger-write-class'],
  [30, 'session-agent'],
  [31, 'execution-token-metrics'],
  [32, 'execution-changed-files'],
  [33, 'collaboration'],
  [34, 'system'],
  [35, 'board-cards'],
  [37, 'trigger-git-isolation'],
  [38, 'review-fixes'],
]

export function openDatabase(filename: string): KanbanDatabase {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true })
  const database = new Database(filename)
  database.pragma('foreign_keys = ON')
  database.pragma('journal_mode = WAL')
  database.pragma('busy_timeout = 5000')
  migrateDatabase(database)
  return database
}

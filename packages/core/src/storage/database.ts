import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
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

  const current = database.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get() as {
    version: number
  }
  const apply = database.transaction((migration: Migration) => {
    database.exec(migration.sql)
    database.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
      .run(migration.version, migration.name, Date.now())
  })

  let appliedVersion = current.version
  for (const migration of MIGRATIONS) {
    if (migration.version <= appliedVersion) continue
    apply(migration)
    appliedVersion = migration.version
  }
  // Session tables are additive and kept outside the versioned list so older
  // databases receive them without changing the established schema version.
  database.exec(FEATURE_CARD_MIGRATION)
  // 卡片编号同样为增量迁移：ALTER 语句按列存在性幂等，回填与索引语句自身幂等。
  const cardColumns = database.pragma('table_info(cards)') as readonly { name: string }[]
  if (!cardColumns.some(column => column.name === 'card_number')) {
    database.exec(CARD_NUMBER_MIGRATION)
  } else {
    database.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_cards_project_number ON cards(project_id, card_number)')
  }
  // 011 曾被原地修改加入 checklist status 列而版本号未变，老库不会重放该语句；
  // 这里按列存在性补齐，历史已完成项回填为 passed。
  const checklistColumns = database.pragma('table_info(checklist_items)') as readonly { name: string }[]
  if (!checklistColumns.some(column => column.name === 'status')) {
    database.exec(`
      ALTER TABLE checklist_items ADD COLUMN status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','passed','failed','na'));
      UPDATE checklist_items SET status = 'passed' WHERE completed = 1;
    `)
  }
  // 备忘分析字段同样是增量迁移：新库由 001+ 建出，老库按列存在性补齐。
  if (!cardColumns.some(column => column.name === 'memo_analysis')) {
    database.exec(MEMO_FIELDS_MIGRATION)
  }
  // 知识条目的注入开关：INDEX.md 默认不注入。
  const knowledgeColumns = database.pragma('table_info(knowledge_entries)') as readonly { name: string }[]
  if (!knowledgeColumns.some(column => column.name === 'injected')) {
    database.exec(KNOWLEDGE_INJECTED_MIGRATION)
  }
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
  const cardColumnsAfterRebuild = database.pragma('table_info(cards)') as readonly { name: string }[]
  if (!cardColumnsAfterRebuild.some(column => column.name === 'git_branch')) {
    database.exec(CARD_GIT_MIGRATION)
  }
  // 多模型审查批次列：同样按列存在性幂等补齐。
  const executionColumns = database.pragma('table_info(executions)') as readonly { name: string }[]
  if (!executionColumns.some(column => column.name === 'review_batch_id')) {
    database.exec(REVIEW_BATCH_MIGRATION)
  }
  const triggerColumns = database.pragma('table_info(triggers)') as readonly { name: string }[]
  if (!triggerColumns.some(column => column.name === 'review_adapters_json')) {
    database.exec(REVIEW_TRIGGER_ADAPTERS_MIGRATION)
  }
  const projectColumns = database.pragma('table_info(projects)') as readonly { name: string }[]
  if (!projectColumns.some(column => column.name === 'dev_branch')) {
    database.exec(PROJECT_DEV_BRANCH_MIGRATION)
  }
  if (!cardColumnsAfterRebuild.some(column => column.name === 'review_batch_id')) {
    database.exec(CARD_REVIEW_BATCH_MIGRATION)
  }
  const reviewColumns = database.pragma('table_info(document_reviews)') as readonly { name: string }[]
  if (!reviewColumns.some(column => column.name === 'source_url')) {
    database.exec(REVIEW_SOURCE_URL_MIGRATION)
  }
  const annotationColumns = database.pragma('table_info(document_annotations)') as readonly { name: string }[]
  if (!annotationColumns.some(column => column.name === 'context_before')) {
    database.exec(ANNOTATION_CONTEXT_MIGRATION)
  }
  const requirementMessageColumns = database.pragma('table_info(requirement_session_messages)') as readonly { name: string }[]
  if (!requirementMessageColumns.some(column => column.name === 'channel')) {
    database.exec(REQUIREMENT_MESSAGE_CHANNEL_MIGRATION)
  }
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

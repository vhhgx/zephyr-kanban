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

  for (const migration of MIGRATIONS) {
    if (migration.version > current.version) apply(migration)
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
}

export function openDatabase(filename: string): KanbanDatabase {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true })
  const database = new Database(filename)
  database.pragma('foreign_keys = ON')
  database.pragma('journal_mode = WAL')
  database.pragma('busy_timeout = 5000')
  migrateDatabase(database)
  return database
}

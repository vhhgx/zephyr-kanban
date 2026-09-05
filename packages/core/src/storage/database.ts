import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import { INITIAL_MIGRATION } from './migrations/001-initial.js'
import { PROJECT_REVISION_MIGRATION } from './migrations/002-project-revision.js'

interface Migration {
  readonly version: number
  readonly name: string
  readonly sql: string
}

const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'initial', sql: INITIAL_MIGRATION },
  { version: 2, name: 'project-revision', sql: PROJECT_REVISION_MIGRATION },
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

// Direct SQLite access used for two things only:
//   1. writing deterministic timestamps into the *isolated* harness database
//   2. inserting the fixture execution row that the API cannot create without
//      spawning a real coding agent.
// It resolves better-sqlite3 through @zephyr-kanban/core so the harness needs no
// package.json of its own.
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../../packages/core/package.json', import.meta.url))
const Database = require('better-sqlite3')

/**
 * Fixed reference instant for every normalized timestamp: 2026-01-01T00:00:00Z.
 * It is deliberately in the past so that any `now`-relative rendering (overdue
 * markers, "24h 内" windows, `toLocaleString`) stays on the same side of the
 * comparison for years instead of flipping between two capture runs.
 */
export const EPOCH = Date.UTC(2026, 0, 1, 0, 0, 0)
const MINUTE = 60_000
const HOUR = 3_600_000

const SKIP_TABLES = new Set(['schema_migrations', 'authenticated_sessions'])

export function openDatabase(file, options = {}) {
  const db = new Database(file, options)
  if (options.readonly !== true) db.pragma('busy_timeout = 10000')
  return db
}

function timestampColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all()
    .map(column => column.name)
    .filter(name => name.endsWith('_at') || name === 'lease_until')
}

/**
 * Rewrite every timestamp column of every table to a fixed, table-local epoch
 * with stable per-row offsets. NULL stays NULL. Re-running this on the same
 * database is idempotent.
 *
 * @returns a per-table report of how many values were rewritten.
 */
export function normalizeTimestamps(db, { memoCreatedAt } = {}) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
    .map(row => row.name)
    .filter(name => !SKIP_TABLES.has(name))

  const report = {}
  const run = db.transaction(() => {
    tables.forEach((table, tableIndex) => {
      const columns = timestampColumns(db, table)
      if (columns.length === 0) return
      // NULL must stay NULL (e.g. cards.due_at / archived_at), so the current
      // value of every timestamp column is read back before rewriting.
      const rows = db.prepare(`SELECT rowid AS __rowid, ${columns.join(', ')} FROM ${table} ORDER BY rowid ASC`).all()
      if (rows.length === 0) return
      const base = EPOCH + tableIndex * HOUR
      const statements = columns.map(column => db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`))
      let written = 0
      rows.forEach((row, rowIndex) => {
        columns.forEach((column, columnIndex) => {
          if (row[column] === null) return
          const value = base + rowIndex * MINUTE + columnIndex * 1_000
          written += statements[columnIndex].run(value, row.__rowid).changes
        })
      })
      report[table] = written
    })
  })
  run()

  if (memoCreatedAt !== undefined) {
    // The memo notification badge ("created within 24h") must stay visible and
    // its rendered timestamp must not move between two capture runs, so it gets
    // one fixed instant derived from seed time instead of the EPOCH grid.
    const update = db.prepare("UPDATE cards SET created_at = ?, updated_at = ? WHERE type = 'memo'")
    const changes = update.run(memoCreatedAt, memoCreatedAt + 30_000).changes
    report['cards.memo'] = changes
  }
  return report
}

export function listTables(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name)
}

/**
 * Insert a terminal failed execution so the card detail panel exposes
 * "重新执行 / 换 CLI 重试" without ever starting an agent process.
 */
export function insertFailedExecution(db, { id, cardId, adapterType = 'codex', startedAt = EPOCH, resultSummary }) {
  db.prepare(`
    INSERT INTO executions (
      id, card_id, session_id, adapter_type, status, prompt_snapshot, result_summary,
      exit_code, input_tokens, output_tokens, token_estimated, started_at, ended_at,
      trigger_id, review_batch_id, review_role
    ) VALUES (
      @id, @cardId, NULL, @adapterType, 'failed', @prompt, @summary,
      1, NULL, NULL, 1, @startedAt, @endedAt,
      NULL, NULL, NULL
    )
  `).run({
    id,
    cardId,
    adapterType,
    prompt: '视觉回归基线夹具：不调用任何真实 Agent。',
    summary: resultSummary ?? '基线夹具：进程异常退出，未产出结果。',
    startedAt,
    endedAt: startedAt + 90_000,
  })
}

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createKanbanCore, TOKEN_SCOPES, type TokenScope } from '@zephyr-kanban/core'
import { databasePath } from '../config/paths.js'

export function migrate(database?: string): string {
  const filename = database ?? databasePath()
  const core = createKanbanCore(filename)
  core.close()
  return filename
}

export function issueToken(options: { database?: string; scopes: string; label: string }) {
  const core = createKanbanCore(options.database ?? databasePath())
  try {
    const scopes = [...new Set(options.scopes.split(',').map(item => item.trim()).filter(Boolean))]
    if (scopes.length === 0 || !scopes.every(scope => TOKEN_SCOPES.includes(scope as TokenScope))) {
      throw new Error(`Scopes must be a comma-separated subset of: ${TOKEN_SCOPES.join(', ')}`)
    }
    return core.auth.issue(scopes as TokenScope[], options.label)
  } finally {
    core.close()
  }
}

export function listTokens(database?: string) {
  const core = createKanbanCore(database ?? databasePath())
  try {
    return core.auth.list()
  } finally {
    core.close()
  }
}

export function revokeToken(tokenId: string, database?: string): void {
  const core = createKanbanCore(database ?? databasePath())
  try {
    core.auth.revoke(tokenId)
  } finally {
    core.close()
  }
}

export function rotateToken(tokenId: string, database?: string) {
  const core = createKanbanCore(database ?? databasePath())
  try {
    return core.auth.rotate(tokenId)
  } finally {
    core.close()
  }
}

export function compactKnowledge(projectId: string, database?: string): void {
  const core = createKanbanCore(database ?? databasePath())
  try {
    core.knowledge.compact(projectId)
  } finally {
    core.close()
  }
}

export function exportSnapshot(output: string, database?: string): string {
  const core = createKanbanCore(database ?? databasePath())
  try {
    const snapshot = {
      schemaVersion: 1,
      projects: core.projects.list().map(project => core.projects.board(project.id)),
      exportedBy: 'zephyr-kanban',
    }
    const filename = resolve(output)
    writeFileSync(filename, JSON.stringify(snapshot, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    return filename
  } finally {
    core.close()
  }
}

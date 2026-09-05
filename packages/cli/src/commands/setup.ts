import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createKanbanCore } from '@zephyr-kanban/core'
import { databasePath } from '../config/paths.js'

export interface SetupOptions {
  readonly database?: string
}

export interface SetupResult {
  readonly database: string
  readonly setupToken: string | null
}

export function setup(options: SetupOptions = {}): SetupResult {
  const filename = options.database ?? databasePath()
  mkdirSync(dirname(filename), { recursive: true })
  const core = createKanbanCore(filename)
  const setupToken = core.auth.isConfigured() ? null : core.auth.createSetupToken().token
  core.close()
  return { database: filename, setupToken }
}

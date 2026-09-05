import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createKanbanCore } from '@zephyr-kanban/core'
import { databasePath } from '../config/paths.js'

export interface SetupOptions {
  readonly database?: string
}

export function setup(options: SetupOptions = {}): string {
  const filename = options.database ?? databasePath()
  mkdirSync(dirname(filename), { recursive: true })
  const core = createKanbanCore(filename)
  core.close()
  return filename
}

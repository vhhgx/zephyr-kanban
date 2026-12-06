import { homedir } from 'node:os'
import { join } from 'node:path'

export function dataDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  if (environment.ZEPHYR_KANBAN_DATA_DIR?.trim()) return environment.ZEPHYR_KANBAN_DATA_DIR
  if (process.platform === 'win32') {
    return join(environment.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'zephyr-kanban')
  }
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'zephyr-kanban')
  return join(environment.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'zephyr-kanban')
}

export function databasePath(environment: NodeJS.ProcessEnv = process.env): string {
  return join(dataDirectory(environment), 'zephyr-kanban.db')
}

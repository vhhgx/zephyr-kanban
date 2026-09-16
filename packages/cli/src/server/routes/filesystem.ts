import { homedir } from 'node:os'
import { isAbsolute, dirname, resolve } from 'node:path'
import { readdirSync, statSync } from 'node:fs'
import { DomainError } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

export function registerFilesystemRoutes(server: FastifyInstance): void {
  server.get<{ Querystring: { path?: string } }>('/api/v1/admin/directories', async request => {
    const requested = request.query.path?.trim() || homedir()
    if (!isAbsolute(requested)) throw new DomainError('validation', 'Directory path must be absolute')
    const path = resolve(requested)
    try {
      if (!statSync(path).isDirectory()) throw new Error('not-directory')
      const directories = readdirSync(path, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
        .map(entry => ({ name: entry.name, path: resolve(path, entry.name) }))
        .sort((left, right) => left.name.localeCompare(right.name))
      return {
        path,
        parent: dirname(path) === path ? null : dirname(path),
        directories,
        shortcuts: [
          { name: 'Home', path: homedir() },
          { name: '当前目录', path: process.cwd() },
        ],
      }
    } catch (error) {
      if (error instanceof DomainError) throw error
      throw new DomainError('not_found', 'Directory cannot be read', { path })
    }
  })
}

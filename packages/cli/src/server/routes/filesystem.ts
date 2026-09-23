import { homedir } from 'node:os'
import { isAbsolute, dirname, resolve, parse as parsePath } from 'node:path'
import { readdirSync, statSync } from 'node:fs'
import { DomainError } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

/**
 * 可用根列表：Windows 列出全部盘符（分盘符是硬约束，用户选 D 盘不该先爬到根），
 * 其它平台给文件系统根与主目录。探测失败时退到当前进程所在盘符/根。
 */
function listRoots(): readonly { name: string; path: string }[] {
  if (process.platform === 'win32') {
    const drives = new Set<string>()
    try {
      // Windows 上 readdirSync('/') 返回盘符项（如 'C:\\'）。
      for (const entry of readdirSync('/', { withFileTypes: true })) {
        if (entry.isDirectory() && /^[a-z]:\\?$/i.test(entry.name)) drives.add(`${entry.name[0]!.toUpperCase()}:\\`)
      }
    } catch { /* 权限异常时靠回退 */ }
    for (const candidate of [process.env.SystemDrive, parsePath(process.cwd()).root]) {
      if (candidate !== undefined && /^[a-z]:\\?$/i.test(candidate)) drives.add(`${candidate[0]!.toUpperCase()}:\\`)
    }
    return [...drives].sort().map(path => ({ name: path.replace('\\', ''), path }))
  }
  return [{ name: '/', path: '/' }]
}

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
        roots: listRoots(),
      }
    } catch (error) {
      if (error instanceof DomainError) throw error
      throw new DomainError('not_found', 'Directory cannot be read', { path })
    }
  })
}

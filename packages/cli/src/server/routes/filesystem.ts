import { homedir } from 'node:os'
import { isAbsolute, dirname, resolve, parse as parsePath } from 'node:path'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { DomainError } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

const ROOTS_CACHE_TTL_MS = 30_000
const MAX_DIRECTORIES = 500
const WINDOWS_SYSTEM_DIRECTORIES = new Set([
  '$recycle.bin',
  'system volume information',
  'recovery',
  'config.msi',
])

let cachedWindowsRoots: { readonly expiresAt: number; readonly roots: readonly { name: string; path: string }[] } | null = null

function isHiddenDirectory(name: string): boolean {
  if (name.startsWith('.')) return true
  return process.platform === 'win32' && WINDOWS_SYSTEM_DIRECTORIES.has(name.toLowerCase())
}

/**
 * 可用根列表：Windows 列出全部盘符（分盘符是硬约束，用户选 D 盘不该先爬到根），
 * 其它平台给文件系统根与主目录。探测失败时退到当前进程所在盘符/根。
 */
function listRoots(): readonly { name: string; path: string }[] {
  if (process.platform === 'win32') {
    const now = Date.now()
    if (cachedWindowsRoots !== null && now < cachedWindowsRoots.expiresAt) {
      return cachedWindowsRoots.roots
    }
    // readdirSync('/') 在不同 Node 版本/权限下返回的盘符集合不稳定（可能为空或不全），
    // 这里直接对 A-Z 逐个 existsSync 探测：只依赖文件系统本身，结果稳定。
    const drives: string[] = []
    for (let code = 65; code <= 90; code += 1) {
      const root = `${String.fromCharCode(code)}:\\`
      if (existsSync(root)) drives.push(root)
    }
    if (drives.length === 0) drives.push(parsePath(process.cwd()).root)
    const roots = drives.map(path => ({ name: path.replace('\\', ''), path }))
    cachedWindowsRoots = { expiresAt: now + ROOTS_CACHE_TTL_MS, roots }
    return roots
  }
  return [{ name: '/', path: '/' }]
}

export function registerFilesystemRoutes(server: FastifyInstance): void {
  server.get<{ Querystring: { path?: string } }>('/api/v1/admin/directories', async request => {
    const requested = request.query.path?.trim() || homedir()
    if (requested.startsWith('\\\\') || requested.startsWith('//')) {
      throw new DomainError('validation', 'UNC network paths are not allowed')
    }
    if (!isAbsolute(requested)) throw new DomainError('validation', 'Directory path must be absolute')
    const path = resolve(requested)
    try {
      if (!statSync(path).isDirectory()) {
        throw new DomainError('validation', 'Path is not a directory', { path })
      }
      const directories = readdirSync(path, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !isHiddenDirectory(entry.name))
        .map(entry => ({ name: entry.name, path: resolve(path, entry.name) }))
        .sort((left, right) => left.name.localeCompare(right.name))
        .slice(0, MAX_DIRECTORIES)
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
      const code = error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : ''
      if (code === 'EACCES' || code === 'EPERM') {
        throw new DomainError('forbidden', 'Permission denied', { path })
      }
      if (code === 'ENOENT') {
        throw new DomainError('not_found', 'Directory not found', { path })
      }
      if (code === 'ENOTDIR') {
        throw new DomainError('validation', 'Path is not a directory', { path })
      }
      throw new DomainError('not_found', 'Directory cannot be read', { path })
    }
  })
}

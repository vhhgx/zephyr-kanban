import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { invariant } from '../domain/errors.js'
import type { SystemModule } from '../domain/system.js'
import type { KanbanCore } from '../index.js'

export type Input = Record<string, unknown>
export const pretty = (x: unknown) => JSON.stringify(x, null, 2) + '\n'
export function load<T>(core: KanbanCore, key: string, fallback: T): T {
  const raw = core.repository.getSetting(key)
  return raw ? (JSON.parse(raw) as T) : fallback
}
export function save(core: KanbanCore, key: string, value: unknown) {
  core.repository.setSetting(key, JSON.stringify(value))
}
export function label(value: unknown, max = 200) {
  invariant(typeof value === 'string' && value.trim() && value.length <= max, 'validation', '请填写完整内容并检查长度')
  return value.trim()
}
export function integer(value: unknown, max: number, min = 0) {
  invariant(
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max,
    'validation',
    '数字超出范围',
  )
  return value
}
export function entries(value: unknown, max = 1000): Input[] {
  invariant(
    Array.isArray(value) && value.length <= max && value.every((x) => x && typeof x === 'object' && !Array.isArray(x)),
    'validation',
    '列表数据不完整或过长',
  )
  return value as Input[]
}
export function moduleById(core: KanbanCore, project: string, id: unknown) {
  const mod = core.system.modules(project).find((m) => m.id === id)
  invariant(mod, 'validation', '模块不属于当前项目或已经移除')
  return mod
}
export function repoRoot(mod: SystemModule) {
  return !mod.subPath || mod.subPath === '.' ? mod.path : resolve(mod.path, ...mod.subPath.split('/').map(() => '..'))
}
export function relativeFile(path: unknown) {
  const name = label(path, 1024)
  invariant(
    !/[\\:\x00-\x1f]/.test(name) && name.split('/').every((p) => p && !['..', '.', '.git'].includes(p.toLowerCase())),
    'validation',
    '需要仓库内相对路径',
  )
  return name
}
export function checkedFile(base: string, name: string) {
  let path = base
  for (const part of relativeFile(name).split('/')) {
    path = join(path, part)
    invariant(!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink(), 'validation', '路径不能包含软链接 ' + name)
  }
  return path
}
export function readText(base: string, name: string) {
  const file = checkedFile(base, name)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  invariant(stat.isFile() && stat.size <= 8_000_000, 'validation', '只支持 8 MB 以内的普通文件 ' + name)
  return readFileSync(file, 'utf8')
}
// 同目录独占创建，再替换。先预检全部文件，失败时按相反顺序恢复本次改动。
export function replaceFiles(root: string, files: Record<string, string>) {
  const before = new Map(Object.keys(files).map((path) => [path, readText(root, path)]))
  const changed: string[] = []
  const write = (name: string, content: string) => {
    const target = checkedFile(root, name)
    mkdirSync(dirname(target), { recursive: true })
    const temp = target + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temp, content, { flag: 'wx', mode: lstatSync(target, { throwIfNoEntry: false })?.mode ?? 0o644 })
      renameSync(temp, target)
    } finally {
      rmSync(temp, { force: true })
    }
  }
  try {
    for (const [name, content] of Object.entries(files)) {
      if (before.get(name) === content) continue
      invariant(readText(root, name) === before.get(name), 'conflict', '文件有并发修改 ' + name)
      write(name, content)
      changed.push(name)
    }
  } catch (e) {
    for (const name of changed.reverse()) {
      const content = before.get(name)
      if (content == null) rmSync(checkedFile(root, name), { force: true })
      else write(name, content)
    }
    throw e
  }
}

const excluded = new Set([
  '.git',
  '.zephyr',
  '.next',
  '.cache',
  'node_modules',
  'vendor',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  '.gradle',
  '.venv',
])
export function* sources(root: string, dir = ''): Generator<[string, string]> {
  for (const item of readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (excluded.has(item.name) || item.isSymbolicLink()) continue
    const name = dir + item.name
    if (item.isDirectory()) yield* sources(root, name + '/')
    else if (
      item.isFile() &&
      /\.(?:[cm]?[jt]sx?|vue|svelte|java|kt|py|go|rs|php|rb|cs|dart|swift|sql|html|css|scss)$/i.test(name) &&
      !/\.min\./.test(name)
    ) {
      const data = readText(root, name)
      if (data !== null) yield [name, data]
    }
  }
}

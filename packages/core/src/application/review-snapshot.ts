import { createHash } from 'node:crypto'
import { cp, copyFile, lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { runGit } from './git/runner.js'
import { parseStatus, statusArgs } from './git/snapshot.js'
import { invariant } from '../domain/errors.js'
import type { GitService } from './git-service.js'
import { git } from './verification.js'
import { readText } from './refactor-files.js'

/** 在本次复核的副本内核实引用，不信任 Agent 返回的绝对路径或符号链接。 */
export function hasReviewEvidence(cwd: string, evidence: string[]) {
  const reference = /(?:^|[^\p{L}\p{N}_.\/\\-])(?:\.\/)?([\p{L}\p{N}_@.\/-]{1,512})(?::|#L)([1-9]\d{0,7})(?:-(?:L)?([1-9]\d{0,7}))?(?!\d)/gu
  for (const text of evidence.slice(0, 32)) {
    for (const [, path, start, end] of text.slice(0, 4096).matchAll(reference)) {
      if (!path || /(?:^|\/)(?:\.git|\.zephyr|node_modules|\.env(?:\.[^/]*)?)(?:\/|$)/.test(path)) continue
      try {
        const file = readText(cwd, path)
        if (!file || file.includes('\0')) continue
        const last = Number(end ?? start)
        const lines = file.replace(/\n$/, '').split('\n')
        if (last >= Number(start) && last <= lines.length && lines.slice(Number(start) - 1, last).some(line => line.trim())) return true
      } catch { /* 无法定位的引用不能作为通过依据。 */ }
    }
  }
  return false
}

async function ensureParents(root: string, path: string, create: boolean) {
  let dir = root
  for (const name of relative(root, dirname(path)).split(sep).filter(Boolean)) {
    dir = join(dir, name)
    const entry = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
    if (!entry) {
      if (!create) return false
      await mkdir(dir)
    } else invariant(entry.isDirectory() && !entry.isSymbolicLink(), 'conflict', '只读快照目录包含链接')
  }
  return true
}

// A separate index, refs and working directory keep even a misbehaving reviewer
// from committing the worker's edits. No real worktree is reset or cleaned.
export async function withReviewSnapshot<T>(service: GitService, source: string, signal: AbortSignal,
  run: (cwd: string, verify: () => void) => Promise<T>): Promise<T> {
  const root = await realpath(source)
  const temp = await mkdtemp(join(tmpdir(), 'zephyr-review-'))
  const read = async (cwd: string, args: string[]) => (await runGit(cwd, args, { signal })).out
  function fingerprint(cwd: string) {
    const hash = createHash('sha256')
    hash.update(service.currentBranch(cwd) ?? '')
    if (service.isRepo(cwd)) {
      hash.update(git(cwd, 'status', '--porcelain=v2', '--branch', '--untracked-files=no', '--', '.', ':(exclude).zephyr'))
      hash.update(git(cwd, 'diff', '--cached', '--no-ext-diff', '--no-textconv', '--raw', '--no-abbrev', '--', '.', ':(exclude).zephyr'))
    }
    for (const [path, value] of service.snapshotDirtyFingerprints(cwd)) {
      if (path === '.zephyr' || path.startsWith('.zephyr/')) continue
      hash.update(JSON.stringify([path, value]))
    }
    return hash.digest('hex')
  }
  try {
    const repo = service.isRepo(root)
    const start = fingerprint(root)
    const state = repo ? parseStatus(await read(root, statusArgs)) : null
    if (state?.head) {
      await read(temp, ['clone', '--quiet', '--local', '--shared', '--no-tags', '--no-checkout', '--', root, '.'])
      await read(temp, ['checkout', '--quiet', '--detach', state.head])
      await read(temp, ['remote', 'remove', 'origin'])
    } else await read(temp, ['init', '-q'])
    if (state) {
      for (const { path } of state.files) {
        if (path === '.zephyr' || path.startsWith('.zephyr/')) continue
        signal.throwIfAborted()
        const input = resolve(root, path)
        const output = resolve(temp, path)
        invariant(input.startsWith(root + sep) && output.startsWith(temp + sep), 'validation', '只读快照路径超出仓库')
        const info = await lstat(input).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        if (info?.isDirectory()) continue
        if (!(await ensureParents(temp, output, !!info))) continue
        if (!info) { await rm(output, { force: true }); continue }
        invariant(info.isFile() && await realpath(input) === input, 'conflict', '只读快照不跟随外部链接 ' + path)
        invariant(await realpath(dirname(output)) === dirname(output), 'conflict', '只读快照路径已改变')
        await rm(output, { force: true })
        await copyFile(input, output)
      }
    } else {
      await cp(root, temp, { recursive: true, filter: async path =>
        !relative(root, path) || (!['.git', '.zephyr', 'node_modules', 'build', 'coverage', 'dist', 'target'].includes(basename(path)) &&
          !basename(path).startsWith('.env') && !(await lstat(path)).isSymbolicLink()) })
    }
    const original = fingerprint(temp)
    const verify = () => {
      invariant(fingerprint(temp) === original && fingerprint(root) === start, 'conflict', '只读复核期间文件发生变化，需重新验证')
    }
    const result = await run(temp, verify).finally(verify)
    const after = parseStatus(await read(temp, statusArgs))
    invariant(after.head === (state?.head ?? null) && (!state || parseStatus(await read(root, statusArgs)).head === state.head),
      'conflict', '只读复核期间提交发生变化，未采用复核结果')
    return result
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}

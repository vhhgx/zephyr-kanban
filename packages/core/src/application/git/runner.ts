import { spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DomainError, invariant } from '../../domain/errors.js'

// 工作树的 .git 是指向其管理目录的文件，所有工作树通过 commondir 共享同一把锁。
// 旧的 GitService 写操作是同步的，只需在入口检查是否有管理面板的异步操作。
const writing = new Set<string>()
const services = new Map<string, number>()

/** Keep an acceptance timeout or a manual cleanup from recycling a running checkout. */
export function pinLaunchDirectory(path: string) {
  assertGitIdle(path)
  const key = realpathSync(path)
  services.set(key, (services.get(key) ?? 0) + 1)
  return () => {
    const count = services.get(key) ?? 0
    if (count > 1) services.set(key, count - 1)
    else services.delete(key)
  }
}

export function assertNoLaunch(path: string) {
  invariant(!services.has(existsSync(path) ? realpathSync(path) : resolve(path)), 'conflict', '请先停止该工作树的服务')
}

function commonDir(cwd: string): string {
  const dot = join(cwd, '.git')
  try {
    if (statSync(dot).isDirectory()) return realpathSync(dot)
    const dir = resolve(cwd, readFileSync(dot, 'utf8').trim().replace(/^gitdir: /, ''))
    try { return realpathSync(resolve(dir, readFileSync(join(dir, 'commondir'), 'utf8').trim())) }
    catch { return realpathSync(dir) }
  } catch { return resolve(cwd) }
}

export function assertGitIdle(cwd: string): void {
  if (writing.size > 0) invariant(!writing.has(commonDir(cwd)), 'conflict', '该仓库正在执行 Git 操作，请稍后重试')
}

export function hasPendingOperation(gitDir: string): boolean {
  return ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'BISECT_START', 'sequencer', 'index.lock']
    .some(name => existsSync(join(gitDir, name)))
}

export async function withGitLock<T>(cwd: string, run: () => Promise<T>): Promise<T> {
  const key = commonDir(cwd)
  assertGitIdle(cwd)
  writing.add(key)
  try { return await run() } finally { writing.delete(key) }
}

export function redact(value: string): string {
  return value.replace(/(https?:\/\/|ssh:\/\/)[^\s/]+@/gi, '$1***@')
    .replace(/([?&](?:token|access_token|auth|key|password)=)[^&\s]+/gi, '$1***')
}

interface Options {
  /** Internal Git plumbing only. Never forward environment fields from an API request. */
  env?: NodeJS.ProcessEnv
  accept?: number[]
  network?: boolean
  signal?: AbortSignal | undefined
  limit?: number
  /** Byte position in an immutable diff, with one lookahead byte for UTF-8. */
  pageOffset?: number
  input?: string
}

export interface Result { code: number; out: string; truncated: boolean; nextOffset?: number }

/** 所有 argv 都由服务端构建。网络操作可取消，补丁只保留上限内的输出。 */
export function runGit(cwd: string, args: string[], options: Options = {}): Promise<Result> {
  const max = options.limit ?? 16 * 1024 * 1024
  const offset = options.pageOffset ?? 0
  const end = offset + max
  const captureEnd = options.pageOffset === undefined ? end : end + 1
  const limit = options.network ? 120_000 : 30_000
  const signal = options.signal
  return new Promise((resolveResult, reject) => {
    if (signal?.aborted) return reject(new DomainError('unavailable', '操作已取消'))
    const child = spawn('git', [
      '--no-pager', ...(['add', 'restore', 'rm', 'diff', 'show'].includes(args[0]!) ? ['--literal-pathspecs'] : []), '-c', 'core.quotepath=false', '-c', 'color.ui=false',
      '-c', 'protocol.ext.allow=never', '-c', 'credential.interactive=false', ...args,
    ], {
      cwd, windowsHide: true, detached: process.platform !== 'win32',
      env: { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no',
        GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GCM_INTERACTIVE: 'never' },
    })
    const chunks: Buffer[] = []
    let bytes = 0
    let error = ''
    let stopped = ''
    let forceStop: NodeJS.Timeout | undefined
    function kill(signal: NodeJS.Signals) {
      if (process.platform !== 'win32' && child.pid) {
        try { process.kill(-child.pid, signal) } catch { child.kill(signal) }
      } else child.kill(signal)
    }
    function stop(reason: string) {
      if (stopped) return
      stopped = reason
      kill('SIGTERM')
      forceStop = setTimeout(() => kill('SIGKILL'), 2000)
    }
    const cancel = () => stop('操作已取消，请刷新确认仓库状态')
    signal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => stop('Git 操作超时，请检查网络、认证和仓库状态'), limit)
    child.stdin.on('error', () => { /* Git 提前退出时以下面的退出码为准。 */ })
    child.stdin.end(options.input)
    child.stdout.on('data', (chunk: Buffer) => {
      if (bytes < captureEnd && bytes + chunk.length > offset) {
        chunks.push(chunk.subarray(Math.max(0, offset - bytes), captureEnd - bytes))
      }
      bytes += chunk.length
      if (bytes > max && !options.limit) stop('Git 输出过大，请缩小操作范围')
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { error = (error + chunk).slice(-8192) })
    child.on('error', cause => { stopped = '无法运行 Git，请检查项目目录和 Git 安装。' + cause.message })
    child.on('close', code => {
      clearTimeout(timer)
      clearTimeout(forceStop)
      signal?.removeEventListener('abort', cancel)
      if (stopped) return reject(new DomainError('unavailable', stopped))
      const buffer = Buffer.concat(chunks)
      let length = buffer.length
      if (options.pageOffset !== undefined && bytes > end) {
        // Prefer complete lines. Generated bundles can contain megabyte-long lines.
        const newline = buffer.lastIndexOf(10, max - 1)
        length = newline >= max * 0.75 ? newline + 1 : max
        while (length > max - 3 && length > 0 && (buffer[length]! & 0xc0) === 0x80) length--
        if (!length) length = max
      }
      const out = buffer.toString('utf8', 0, length)
      if (code === null || !(options.accept ?? [0]).includes(code)) {
        const detail = redact(error.trim() || out.trim() || 'Git 操作失败').slice(-1800)
        return reject(new DomainError('conflict', detail))
      }
      resolveResult({ code, out, truncated: bytes > end,
        ...(options.pageOffset !== undefined && bytes > end ? { nextOffset: offset + length } : {}) })
    })
  })
}

export async function git(cwd: string, args: string[], options?: Options): Promise<string> {
  return (await runGit(cwd, args, options)).out.trimEnd()
}

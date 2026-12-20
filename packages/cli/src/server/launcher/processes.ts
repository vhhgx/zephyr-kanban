import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { delimiter, dirname, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { DomainError, invariant, pinLaunchDirectory, type LaunchAction, type LaunchLog, type LaunchService, type LaunchStatus, type LaunchWorkspace } from '@zephyr-kanban/core'
import { buildCommand, detectsVite, launchArgs, launchDirectory } from './config.js'

const windows = process.platform === 'win32'
const outputLimit = 128 * 1024
type Target = { id: string; repoId: string; path: string; workspace?: LaunchWorkspace }
const instance = (repoId: string, workspaceId = 'primary') => repoId + ':' + workspaceId
type Preparation = { directory: string; command: string }
type Run = {
  status: LaunchStatus
  child?: ChildProcess
  port?: number
  output: string
  cursor: number
  stopping: boolean
  closed: Promise<void>
  close: () => void
  release: () => void
  afterSuccess?: () => Promise<void>
}

function portFree(port: number) {
  return new Promise<boolean>(resolve => {
    // Cover localhost, IPv4 and IPv6. The socket is released before starting Vite.
    const test = createServer().unref()
    test.once('error', () => resolve(false))
    test.listen({ port, exclusive: true }, () => test.close(() => resolve(true)))
  })
}

function log(run: Run, text: string) {
  const clean = stripVTControlCharacters(text).replace(/\r(?!\n)/g, '\n')
  run.output = (run.output + clean).slice(-outputLimit)
  run.cursor += clean.length
  if (run.status.url || !alive(run)) return
  const urls = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{1,5})(?!\d)(?:\/[\w./%-]*)?/gi
  for (const match of run.output.slice(-2000).matchAll(urls)) {
    const port = Number(match[1])
    if (!port || port > 65535 || run.port && port !== run.port) continue
    run.status.url = match[0].replace('0.0.0.0', '127.0.0.1')
    run.status.port = port
    break
  }
}

function alive(run: Run) { return run.status.endedAt === null }

function signalGroup(run: Run, signal: 'SIGTERM' | 'SIGKILL') {
  const pid = run.child?.pid
  if (!pid) return
  try {
    if (windows) spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, timeout: 3000 })
    else process.kill(-pid, signal)
  } catch { /* Process group has already exited. */ }
}

// npm and shell wrappers can exit before a grandchild that no longer shares
// their stdio. Only signal the private process group created by this launcher.
async function endDescendants(run: Run) {
  const pid = run.child?.pid
  if (windows || !pid) return
  const exists = () => {
    try { process.kill(-pid, 0); return true } catch { return false }
  }
  if (!exists()) return
  signalGroup(run, 'SIGTERM')
  for (let i = 0; i < 25 && exists(); ++i) await delay(100)
  if (!exists()) return
  signalGroup(run, 'SIGKILL')
  for (let i = 0; i < 10 && exists(); ++i) await delay(30)
}

function environment(cwd: string, root: string, port: number | undefined) {
  const env = { ...process.env }
  // npm/pnpm dev inject the board's lifecycle settings, .bin directories and project root.
  for (const key of Object.keys(env)) {
    if (/^(?:ZEPHYR_|npm_(?:config|package|lifecycle)_|INIT_CWD$|NODE_OPTIONS$|VITE_)/i.test(key)) delete env[key]
  }
  const bins = []
  for (let dir = cwd; ; dir = dirname(dir)) {
    bins.push(join(dir, 'node_modules', '.bin'))
    if (dir === root || dirname(dir) === dir) break
  }
  env.PATH = [...bins, ...(env.PATH ?? '').split(delimiter).filter(p => !/[\\/]node_modules[\\/]\.bin$/.test(p))].join(delimiter)
  env.PWD = cwd
  env.NO_COLOR = '1'
  if (port) env.PORT = String(port)
  return env
}

export class ProjectLauncher {
  private runs = new Map<string, Run>()
  private reserved = new Set<number>()
  private busy = new Set<string>()
  private closing = false

  list(repoId?: string, workspaceId?: string) {
    return [...this.runs.values()].filter(r => (!repoId || r.status.repoId === repoId) &&
      (!workspaceId || (r.status.workspace?.id ?? 'primary') === workspaceId)).map(r => r.status)
  }

  assertIdle(repoId: string, workspaceId = 'primary') {
    invariant(!this.busy.has(instance(repoId, workspaceId)) && !this.list(repoId, workspaceId).some(s => !s.endedAt),
      'conflict', '请先停止该目录中的服务')
  }

  clear(repoId: string, workspaceId = 'primary') {
    this.assertIdle(repoId, workspaceId)
    for (const key of this.runs.keys()) if (key.startsWith(instance(repoId, workspaceId) + ':')) this.runs.delete(key)
  }

  output(repoId: string, serviceId: string, cursor: number, startedAt: number, workspaceId = 'primary'): LaunchLog {
    const run = this.runs.get(instance(repoId, workspaceId) + ':' + serviceId)
    if (!run) return { status: null, cursor: 0, reset: true, output: '' }
    const reset = run.status.startedAt !== startedAt || !Number.isSafeInteger(cursor) ||
      cursor < run.cursor - run.output.length || cursor > run.cursor
    return { status: run.status, cursor: run.cursor, reset,
      output: reset ? run.output : run.output.slice(run.output.length - run.cursor + cursor) }
  }

  private begin(target: Target, service: LaunchService) {
    const { repoId, workspace } = target
    const key = instance(repoId, workspace?.id) + ':' + service.id
    const previous = this.runs.get(key)
    if (previous && alive(previous)) return
    invariant(!this.closing && [...this.runs.values()].filter(alive).length < 32, 'conflict', '正在关闭或运行服务已达上限')
    const { promise, resolve } = Promise.withResolvers<void>()
    const run: Run = {
      status: { projectId: target.id, repoId, serviceId: service.id, name: service.name,
        ...(buildCommand(service.command) ? { buildOnly:true } : {}),
        ...(workspace ? { workspace } : {}),
        phase: 'starting', startedAt: Math.max(Date.now(), (previous?.status.startedAt ?? 0) + 1),
        endedAt: null, exitCode: null, pid: null, port: null, url: null },
      cursor: 0, output: '', stopping: false, closed: promise, close: resolve, release: pinLaunchDirectory(target.path),
    }
    this.runs.set(key, run)
    if (workspace) log(run, '目录 ' + target.path + ' · ' + workspace.label + ' ' + (workspace.head?.slice(0, 8) ?? '') + '\n')
    return run
  }

  async action(target: Target, services: LaunchService[], action: LaunchAction, serviceId?: string,
    options: { workspaceId?: string; install?: Preparation[]; verify?: () => Promise<void> } = {}) {
    const { repoId } = target
    const workspaceId = target.workspace?.id ?? options.workspaceId ?? 'primary'
    const prefix = instance(repoId, workspaceId)
    invariant(!this.closing && !this.busy.has(prefix), 'conflict', '请等待上一次启停完成')
    this.busy.add(prefix)
    try {
      const existing = [...this.runs.values()].filter(r => instance(r.status.repoId, r.status.workspace?.id) === prefix &&
        (serviceId === undefined || r.status.serviceId === serviceId))
      const selected = services.filter(s => serviceId === undefined || s.id === serviceId)
      const install = options.install ?? []
      if (action !== 'stop') {
        invariant(selected.length, 'validation', '未识别启动命令，请先配置启动器')
        const active = this.list(repoId, workspaceId).filter(s => !s.endedAt)
        invariant(!active.some(s => s.serviceId === '@install'), 'conflict', '请等待安装完成或先停止安装')
        invariant(!install.length || !active.length, 'conflict', '请先停止该工作树中的服务，再安装依赖')
        for (const service of selected) {
          launchDirectory(target.path, service.directory)
          launchArgs(service.command)
        }
      }
      if (action !== 'start') await Promise.all(existing.map(run => this.stop(run)))
      // Shutdown hooks can write files, or the user may switch branches while we wait.
      if (action === 'restart') await options.verify?.()
      const start = async () => {
        const jobs = selected.map(service => {
          const run = this.begin(target, service)
          return run && this.spawnService(target, service, run, 0)
        })
        await Promise.all(jobs)
      }
      if (action !== 'stop' && install.length) {
        const setup: LaunchService = { id:'@install', name:'安装依赖', ...install[0]!, portMode:'project', port:null }
        const run = this.begin(target, setup)!
        let index = 1
        run.afterSuccess = async () => {
          const next = install[index++]
          delete run.child
          run.status.pid = null
          if (next) return this.spawnService(target, { ...setup, ...next }, run, 0)
          try {
            await options.verify?.()
            if (!run.stopping && !this.closing) await start()
            this.finish(run, 0)
          } catch (error) {
            log(run, (error instanceof Error ? error.message : '安装后启动失败') + '\n')
            this.finish(run, null)
          }
        }
        await this.spawnService(target, setup, run, 0)
      } else if (action !== 'stop') await start()
      return this.list(repoId)
    } finally { this.busy.delete(prefix) }
  }

  private async reserve(start: number) {
    for (let n = 0; n < 120; n++) {
      const port = start + n <= 65535 ? start + n : 5174 + n
      if (this.reserved.has(port)) continue
      this.reserved.add(port)
      if (await portFree(port)) return port
      this.reserved.delete(port)
    }
    throw new DomainError('unavailable', '没有找到空闲端口，请更换首选端口')
  }

  private finish(run: Run, code: number | null) {
    if (!alive(run)) return
    if (run.port) this.reserved.delete(run.port)
    const status = run.status
    status.phase = run.stopping ? 'stopped' : code === 0 ? 'exited' : 'failed'
    status.exitCode = code
    status.endedAt = Date.now()
    status.pid = null
    status.url = null
    log(run, '\n' + (run.stopping ? '服务已停止' : '进程已退出' + (code == null ? '' : ' · ' + code)) + '\n')
    run.release()
    delete run.afterSuccess
    run.close()
  }

  private async spawnService(target: Target, service: LaunchService, run: Run, attempt: number, retryAt?: number) {
    try {
      const cwd = launchDirectory(target.path, service.directory)
      const args = launchArgs(service.command)
      const vite = service.portMode === 'vite' || service.portMode === 'auto' && detectsVite(cwd, args)
      if (vite || service.portMode === 'env') {
        const start = service.port ?? 5174
        run.port = await this.reserve(retryAt ?? start)
        run.status.port = run.port
        if (run.port !== start) log(run, '端口 ' + start + ' 已占用，改用 ' + run.port + '\n')
        if (vite) {
          if (args[0] === 'npm' && !args.includes('--')) args.push('--')
          args.push('--port', String(run.port), '--strictPort')
        }
      }
      if (this.closing || run.stopping) return this.finish(run, null)
      const program = args.shift()!
      // On Windows only invoke a command shell for package-manager shims with simple literal arguments.
      const shim = windows && /^(?:npm|pnpm|yarn|bun)(?:\.cmd)?$/i.test(program)
      invariant(!shim || args.every(arg => /^[\w./:@=-]+$/.test(arg)), 'validation', 'Windows 包管理器命令参数无效')
      log(run, '$ ' + [program, ...args].join(' ') + '\n')
      const startCursor = run.cursor
      const child = spawn(program, args, {
        cwd, detached: !windows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: shim,
        env: environment(cwd, launchDirectory(target.path, '.'), run.port),
      })
      run.child = child
      run.status.pid = child.pid ?? null
      child.once('spawn', () => { if (!run.stopping) run.status.phase = 'running' })
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8')
        stream.on('data', (chunk: string) => log(run, chunk))
      }
      child.once('error', error => {
        log(run, (error as NodeJS.ErrnoException).code === 'ENOENT' ? '未找到可执行文件，请检查命令和 PATH。\n' : '无法启动服务。\n')
      })
      let cleanup: Promise<void> | undefined
      child.once('exit', () => { cleanup = endDescendants(run) })
      child.once('close', async code => {
        await cleanup
        if (code === 0 && !run.stopping && !this.closing && run.afterSuccess) return run.afterSuccess()
        const recent = run.output.slice(-Math.max(1, run.cursor - startCursor))
        // The port can be taken in the short gap between probing and Vite binding it.
        // Startup errors sometimes contain the requested URL before the failure message.
        if (!run.stopping && !this.closing && vite && code !== 0 && run.port && attempt < 2 &&
            Date.now() - run.status.startedAt < 30000 &&
            (recent.includes('Port ' + run.port + ' is already in use') || /EADDRINUSE/.test(recent))) {
          const next = run.port === 65535 ? 5174 : run.port + 1
          this.reserved.delete(run.port)
          delete run.port
          run.status.port = null
          run.status.url = null
          run.status.phase = 'starting'
          run.status.pid = null
          delete run.child
          void this.spawnService(target, service, run, attempt + 1, next)
        } else this.finish(run, code)
      })
    } catch (error) {
      log(run, error instanceof DomainError ? error.message + '\n' : '启动失败，请检查目录和命令。\n')
      this.finish(run, null)
    }
  }

  private async stop(run: Run) {
    if (!alive(run)) return
    run.stopping = true
    run.status.phase = 'stopping'
    signalGroup(run, 'SIGTERM')
    const timer = setTimeout(() => signalGroup(run, 'SIGKILL'), 2500)
    try { await run.closed } finally { clearTimeout(timer) }
  }
  async close() {
    this.closing = true
    await Promise.all([...this.runs.values()].map(run => this.stop(run)))
    this.runs.clear()
  }
}

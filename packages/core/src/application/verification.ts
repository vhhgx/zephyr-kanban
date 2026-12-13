import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, extname, join } from 'node:path'
import { probeProjectEnvironment } from './environment-probe.js'
import { digest, type Config } from './collaboration-config.js'
import type { Criterion } from './collaboration-store.js'
import { invariant } from '../domain/errors.js'

export function read(path: string) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}
export function git(cwd: string, ...args: string[]) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 16_777_216,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' },
  })
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || r.error?.message || 'git 执行失败').trim().slice(-3000))
  return r.stdout.trim()
}
export function head(cwd: string, ref = 'HEAD') {
  return git(cwd, 'rev-parse', '--verify', ref + '^{commit}')
}
function files(root: string) {
  const names: string[] = []
  function walk(dir: string) {
    const path = join(root, dir)
    if (!existsSync(path)) return
    for (const file of readdirSync(path, { withFileTypes: true })) {
      if (
        ['node_modules', '.git', '.zephyr', 'coverage', '.next', 'dist', 'out', 'target', 'build', '.cache'].includes(
          file.name,
        )
      )
        continue
      if (file.isDirectory()) walk(dir + file.name + '/')
      else if (file.isFile()) names.push(dir + file.name)
    }
  }
  walk('')
  return names
}
export function inspectProject(root: string) {
  const profile = probeProjectEnvironment(root)
  const paths = files(root)
  const languages: Record<string, number> = {}
  const large: string[] = []
  for (const path of paths) {
    const ext = extname(path)
    if (!/^\.(?:[cm]?[jt]sx?|vue|go|py|java|rs|c|cpp|rb|kt|cs|css|html)$/.test(ext)) continue
    const file = join(root, path)
    if (statSync(file).size > 2_000_000) {
      large.push(path)
      continue
    }
    const lines = read(file).split('\n').length
    languages[ext] = (languages[ext] ?? 0) + lines
    if (lines > 1000) large.push(path)
  }
  const packages = paths.filter((x) => x === 'package.json' || x.endsWith('/package.json'))
  let commit = null
  try {
    commit = head(root)
  } catch {
    /* 未初始化 Git */
  }
  const lines = Object.values(languages).reduce((a, b) => a + b, 0)
  const size = lines < 20000 ? '轻量' : lines < 200000 ? '中型' : '企业级'
  return {
    files: paths.length,
    lines,
    size,
    languages,
    packages,
    large,
    commit,
    evaluatedAt: Date.now(),
    glue: paths.filter((x) => /\/(index|routes|schema)\.[jt]s$/.test(x)),
    sensitive: paths.filter((x) => /migrations|config|auth|package\.json|lock\./i.test(x)),
    ci: paths.some((x) => x.startsWith('.github/workflows/')),
    manager: profile.packageManager,
    scripts: profile.scripts,
    stack: [...profile.dependencies],
    affected: profile.dependencies.has('vitest') ? 'vitest' : null,
  }
}
export function writeProfile(root: string, file: 'local' | 'project', value: unknown) {
  const path = join(root, '.zephyr', 'profile', file + '.yaml')
  for (const candidate of [join(root, '.zephyr'), dirname(path), path]) {
    invariant(!existsSync(candidate) || !lstatSync(candidate).isSymbolicLink(), 'validation', '画像路径不能为软链接')
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
}
export interface Snapshot {
  scripts: Record<string, string>
  tests: string[]
  configs: Record<string, string>
  manager: string
}
export function snapshot(root: string): Snapshot {
  const scripts: Record<string, string> = {},
    configs: Record<string, string> = {},
    tests: string[] = []
  for (const path of files(root)) {
    if (/(^|\/)package\.json$/.test(path)) {
      const pkg = JSON.parse(read(join(root, path))) as { scripts?: Record<string, string> }
      for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
        if (typeof cmd === 'string') scripts[path.slice(0, -12) + name] = cmd
      }
    } else if (
      /(^|\/)(tsconfig[^/]*\.json|(?:eslint|vitest|jest|playwright)\.config\.\w+|\.eslintrc[^/]*)$/.test(path)
    ) {
      configs[path] = read(join(root, path))
    } else if (/(?:\.(spec|test)\.|(^|\/)(__tests__|tests?)\/|_test\.)/.test(path)) tests.push(path)
  }
  return { scripts, configs, tests, manager: probeProjectEnvironment(root).packageManager ?? 'npm' }
}
export function weaker(before: Snapshot, after: Snapshot) {
  const failures = before.tests.filter((x) => !after.tests.includes(x))
  for (const [name, cmd] of Object.entries(before.scripts)) {
    if (!/(^|\/)(lint|build|test|typecheck|check|verify|e2e)(:|$)/.test(name)) continue
    const changed = after.scripts[name]?.trim()
    if (!changed || (changed !== cmd.trim() && !changed.startsWith(cmd.trim() + ' && '))) failures.push(name)
  }
  for (const [file, old] of Object.entries(before.configs)) {
    const next = after.configs[file]
    if (next === old) continue
    if (!next) {
      failures.push(file)
      continue
    }
    const normalized = (s: string) =>
      s.replace(/['"]?([\w.-]+)['"]?\s*:\s*['"]?(error|warn|off|true|false|[012])['"]?/g, '$1:$2')
    const settings = (s: string) =>
      new Map([...normalized(s).matchAll(/([\w.-]+):(error|warn|off|true|false|[012])/g)].map((m) => [m[1]!, m[2]!]))
    const rules = settings(next)
    const rank: Record<string, number> = { error: 2, warn: 1, off: 0, true: 1, false: 0, '0': 0, '1': 1, '2': 2 }
    const globs = (s: string, key: string) =>
      [...s.matchAll(new RegExp('(?:' + key + ')["\\x27]?\\s*:\\s*\\[([^\\]]*)\\]', 'g'))].flatMap(
        (m) => m[1]!.match(/[^'",\s]+/g) ?? [],
      )
    if (
      [...settings(old)].some(([k, v]) => k !== 'skipLibCheck' && (rank[rules.get(k) ?? ''] ?? -1) < rank[v]!) ||
      (/skipLibCheck:true/.test(normalized(next)) && !/skipLibCheck:true/.test(normalized(old))) ||
      globs(old, 'include|testMatch').some((x) => !globs(next, 'include|testMatch').includes(x)) ||
      globs(next, 'exclude|ignorePatterns').some((x) => !globs(old, 'exclude|ignorePatterns').includes(x))
    )
      failures.push(file)
  }
  return failures
}

export interface Evidence {
  command: string
  exitCode: number
  duration: number
  fragment: string
  source: string
}
export function command(
  cwd: string,
  program: string,
  args: string[],
  seconds: number,
  signal: AbortSignal,
): Promise<Evidence> {
  return execute(cwd, program, args, seconds, signal)
}

function execute(
  cwd: string,
  program: string,
  args: string[],
  seconds: number,
  signal: AbortSignal,
  lifecycle?: string,
): Promise<Evidence> {
  signal.throwIfAborted()
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32'
    if (win && !args.every((x) => /^[a-zA-Z0-9._:@/-]+$/.test(x))) return reject(new Error('无效命令参数'))
    const env: NodeJS.ProcessEnv = { ...process.env, CI: 'true' }
    if (lifecycle) {
      const bins: string[] = []
      for (let dir = cwd; ; dir = dirname(dir)) {
        bins.push(join(dir, 'node_modules', '.bin'))
        if (dir === dirname(dir)) break
      }
      env.PATH = [...bins, process.env.PATH].join(delimiter)
      env.npm_lifecycle_event = lifecycle
      env.npm_lifecycle_script = program
      env.npm_package_json = join(cwd, 'package.json')
      env.INIT_CWD = cwd
    }
    const child = spawn(program, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !win,
      shell: win || !!lifecycle,
      windowsHide: true,
      env,
    })
    let output = '',
      expired = false
    const capture = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-3000)
    }
    child.stdout.on('data', capture)
    child.stderr.on('data', capture)
    const stop = () => {
      if (!child.pid) return
      if (win) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, timeout: 5000 })
      else
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          /* 已退出 */
        }
    }
    signal.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(() => {
      expired = true
      stop()
    }, seconds * 1000)
    child.once('error', (e) => {
      output = e.message
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      if (signal.aborted) return reject(signal.reason)
      resolve({
        command: [program, ...args].join(' '),
        exitCode: expired ? 124 : (code ?? 1),
        duration: Date.now() - started,
        fragment: (expired ? '超时\n' : '') + output,
        source: cwd,
      })
    })
  })
}
export type Level = 'L1' | 'L2' | 'L3' | 'merge'
export function commands(level: Level, checks: Criterion[], snap: Snapshot, changed: string[]) {
  const scripts = Object.keys(snap.scripts)
  const names = level === 'L1' ? ['typecheck', 'lint'] : ['build', 'test']
  const tasks = new Set<string>()
  for (const name of names) {
    if (scripts.includes(name)) tasks.add(name)
    for (const id of scripts) {
      if (!id.endsWith('/' + name)) continue
      if (level === 'merge' || level === 'L3') {
        if (!scripts.includes(name)) tasks.add(id)
      } else if (changed.some((path) => path.startsWith(id.slice(0, -name.length)))) tasks.add(id)
    }
  }
  if (level === 'L2')
    for (const check of checks)
      if (check.type === 'command' || (check.executable && ['api','ui'].includes(check.type))) tasks.add(check.check)
  if (level !== 'L1' && !tasks.size && scripts.includes('check')) tasks.add('check')
  return [...tasks]
}
export async function verify(
  cwd: string,
  snap: Snapshot,
  level: Level,
  changed: string[],
  checks: Criterion[],
  config: Config,
  signal: AbortSignal,
  report: (result: Evidence) => void,
  skip = new Set<string>(),
) {
  for (const id of commands(level, checks, snap, changed)) {
    if (skip.has(id)) continue
    if (!Object.hasOwn(snap.scripts, id)) return '验证脚本不存在 ' + id
    const name = id.split('/').at(-1)!
    invariant(
      /^[\w][\w.:-]*$/.test(name) && !id.includes('..') && !id.startsWith('/'),
      'validation',
      '不安全的脚本标识',
    )
    const dir = join(cwd, id.slice(0, -name.length))
    // 包管理器会按名称重新读取 package.json。若脚本发生变化，直接执行选定快照的
    // 原始命令，并保留 npm 生命周期与本地二进制查找路径，避免修改工作区清单。
    const manifest = join(dir, 'package.json')
    const current = (JSON.parse(read(manifest) || '{}') as { scripts?: Record<string, string> }).scripts ?? {}
    const prefix = id.slice(0, -name.length)
    const lifecycle = snap.manager === 'npm' ? ['pre' + name, name, 'post' + name] : [name]
    if (lifecycle.some((key) => current[key] !== snap.scripts[prefix + key])) {
      for (const key of lifecycle) {
        const frozen = snap.scripts[prefix + key]
        if (frozen === undefined) continue
        const result = await execute(dir, frozen, [], config.commandSeconds, signal, key)
        result.source = digest(frozen)
        report(result)
        if (result.exitCode !== 0) return [result.command, result.exitCode, result.fragment].join('\n')
      }
      skip.add(id)
      continue
    }
    const related =
      level === 'L2' &&
      name === 'test' &&
      id === name &&
      /^vitest(?: run)?$/.test(snap.scripts[id]!.trim()) &&
      changed.length > 0 &&
      changed.every(
        (path) => /^[\w./-]+\.[cm]?[jt]sx?$/.test(path) && !path.startsWith('-') && !path.includes('config'),
      )
    const args = related ? ['related', '--run', ...new Set(changed)] : ['run', name]
    const vitest = join(dir, 'node_modules', '.bin', process.platform === 'win32' ? 'vitest.cmd' : 'vitest')
    const result = await command(
      dir,
      related && existsSync(vitest) ? vitest : snap.manager,
      related && !existsSync(vitest) ? ['run', name] : args,
      config.commandSeconds,
      signal,
    )
    result.source = digest(snap.scripts[id]!)
    report(result)
    if (result.exitCode !== 0) return [result.command, result.exitCode, result.fragment].join('\n')
    skip.add(id)
  }
  return null
}

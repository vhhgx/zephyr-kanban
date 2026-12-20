import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, extname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { stripVTControlCharacters } from 'node:util'
import { probeProjectEnvironment } from './environment-probe.js'
import { digest, type Config } from './collaboration-config.js'
import type { Criterion } from './collaboration-store.js'
import { invariant } from '../domain/errors.js'
import { assertTargetedChecks, runsAllNodeTests, withCheckCapacity, type TargetedCheck } from './verification-policy.js'
import { withTestMysql } from './test-mysql.js'
import { prismaGenerator, testMigrationSchema, withTestFixtures } from './test-fixtures.js'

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
export function testFile(path: string) {
  return /(?:\.(spec|test)\.|(^|\/)(__tests__|tests?|androidTest)\/|_test\.|(?:Test|Tests|Spec)\.(?:kt|java|cs)$|(^|\/)test_[^/]+\.py$)/.test(path)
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
    } else if (testFile(path)) tests.push(path)
  }
  return { scripts, configs, tests, manager: probeProjectEnvironment(root).packageManager ?? 'npm' }
}
// 只识别简单的检查串。保留旧命令的参数和相对顺序，遇到 shell 条件或重定向交给原有审批流程。
function preservesChecks(before: string, after: string, policy: Config['scriptAdditions']) {
  if (before === after) return true
  const prior = before.split('&&').map(part => part.trim())
  const next = after.split('&&').map(part => part.trim())
  if ([...prior, ...next].some(part => !part || /[^a-zA-Z0-9_ .:/@=,*+-]/.test(part))) return false
  const check = /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:lint|build|check|typecheck|test|verify|e2e)(?::[\w-]+)*|tsc|eslint|vitest|node --test)(?: |$)/
  let index = 0
  for (const part of next) {
    if (part === prior[index]) index++
    else if ((policy === 'append' && index < prior.length) || !check.test(part)) return false
  }
  return index === prior.length
}
export function weaker(before: Snapshot, after: Snapshot, policy: Config['scriptAdditions'] = 'ordered') {
  const failures = before.tests.filter((x) => !after.tests.includes(x))
  for (const [name, cmd] of Object.entries(before.scripts)) {
    if (!/(^|\/)(lint|build|test|typecheck|check|verify|e2e)(:|$)/.test(name)) continue
    const changed = after.scripts[name]?.trim()
    if (!changed || !preservesChecks(cmd.trim(), changed, policy)) failures.push(name)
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
  failedTests?: string[]
}

/** 只信任 Node 测试报告中完整且与失败数一致的定位列表。日志和堆栈中提到的路径不能代替定位。 */
export function failedNodeTests(fragment: string) {
  const text = stripVTControlCharacters(fragment).replaceAll('\r\n', '\n')
  const report = text.split('\n✖ failing tests:\n')
  if (report.length !== 2) return []
  const failed = report[0]!.match(/^ℹ fail ([1-9]\d*)\nℹ cancelled 0$/m)
  const rows = report[1]!.split('\n').filter(line => line.startsWith('test at '))
  if (!failed || rows.length !== Number(failed[1])) return []
  const paths = new Set<string>()
  for (const row of rows) {
    const file = row.match(/^test at (?:\.\/)?((?:[\w.-]+\/)*[\w.-]+\.[cm]?[jt]sx?):\d+:\d+$/)?.[1]
    if (!file || file.split('/').some(part => part === '..' || part === '.') || !testFile(file)) return []
    paths.add(file)
  }
  return [...paths]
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
  extraEnv?: NodeJS.ProcessEnv,
): Promise<Evidence> {
  signal.throwIfAborted()
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32'
    if (win && !args.every((x) => /^[a-zA-Z0-9._:@/-]+$/.test(x))) return reject(new Error('无效命令参数'))
    const env: NodeJS.ProcessEnv = { ...process.env, CI: 'true', ...extraEnv }
    if (extraEnv?.ZEPHYR_TEST_DIR) {
      for (const name of ['DATABASE_URL','DIRECT_URL','REDIS_URL','MONGODB_URI','MYSQL_PWD','PGPASSWORD']) {
        if (extraEnv[name] === undefined) delete env[name]
      }
    }
    // pnpm dev 会把看板自身 .npmrc 的配置导出给子进程。保留目标项目自己的 .npmrc。
    if (env.npm_package_name === 'zephyr-kanban' && env.npm_package_json && dirname(env.npm_package_json) !== cwd) {
      delete env.npm_config_engine_strict
      delete env.NPM_CONFIG_ENGINE_STRICT
      delete env.npm_config_local_prefix
      delete env.npm_config_workspace
      delete env.npm_package_json
      delete env.npm_package_name
      env.INIT_CWD = cwd
    }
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
    let output = '', firstError = '', expired = false
    const capture = (chunk: Buffer) => {
      const text = chunk.toString()
      if (!firstError) {
        const start = text.search(/(?:^|\n)[^\n]{0,160}(?:Error:|ERR_[A-Z_]+|ENOENT|error TS\d+)/)
        if (start >= 0) firstError = text.slice(start, start + 600).trim()
      }
      output = (output + text).slice(-3000)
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
      let fragment = (expired ? '超时\n' : '') +
        (code !== 0 && firstError && !output.includes(firstError) ? firstError + '\n…\n' : '') + output
      const testUrl = extraEnv?.TEST_DATABASE_URL
      if (testUrl) {
        fragment = fragment.replaceAll(testUrl, '[测试库连接]')
        const password = URL.parse(testUrl)?.password
        if (password) fragment = fragment.replaceAll(password, '[已隐藏]')
      }
      resolve({
        command: [program, ...args].join(' '),
        exitCode: expired ? 124 : (code ?? 1),
        duration: Date.now() - started,
        fragment,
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

// 新工作树的 pnpm install 只链接工作区包。递归类型检查需要先生成本地依赖声明。
// 只调度快照中已有的 TypeScript 构建，仍走 verify 的脚本核对、超时与结果记录。
function missingWorkspaceTypes(cwd: string, snap: Snapshot) {
  if (snap.manager !== 'pnpm' || !/^pnpm (?:-r|--recursive) (?:run )?build$/.test(snap.scripts.build ?? '') ||
      !existsSync(join(cwd, 'pnpm-workspace.yaml'))) return []
  const packages = new Map<string, { dir: string; types?: string; deps: string[] }>()
  const dependencies = new Set<string>()
  const dirs = new Set(Object.keys(snap.scripts).map(id => id.slice(0, id.lastIndexOf('/') + 1)))
  for (const dir of dirs) {
    const pkg = JSON.parse(read(join(cwd, dir, 'package.json')) || '{}')
    const deps = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })
      .filter(([, version]) => typeof version === 'string' && version.startsWith('workspace:'))
      .map(([name]) => name)
    for (const name of deps) dependencies.add(name)
    if (dir && pkg.name) packages.set(pkg.name, { dir, types: pkg.types, deps })
  }
  const builds: string[] = []
  const visited = new Set<string>()
  function visit(name: string) {
    if (visited.has(name)) return
    visited.add(name)
    const pkg = packages.get(name)
    if (!pkg || !pkg.types || !/^(?:\.\/)?dist\/(?:[\w-]+\/)*[\w.-]+\.d\.[cm]?ts$/.test(pkg.types)) return
    const id = pkg.dir + 'build'
    if (!/^tsc(?: -p (?:\.\/)?tsconfig\.json)?$/.test(snap.scripts[id] ?? '')) return
    for (const dep of pkg.deps) visit(dep)
    if (!existsSync(join(cwd, pkg.dir, pkg.types))) builds.push(id)
  }
  for (const dep of dependencies) visit(dep)
  return builds
}

// Vite 会清空输出目录。仓库跟踪了静态站点时，验收构建不能改写这些文件。
function temporaryBuildDir(dir: string, script: string) {
  if (!/(?:^|&&\s*)vite\s+build\s*$/.test(script)) return
  const config = ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs'].map(ext => join(dir, 'vite.config.' + ext)).find(existsSync)
  const out = (config && read(config).match(/\boutDir\s*:\s*['"](?:\.\/)?([\w/-]+)['"]/)?.[1]) || 'dist'
  if (out.startsWith('/') || !existsSync(join(dir, out))) return
  const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', out], { cwd: dir, stdio: 'ignore', timeout: 5000 })
  return tracked.status === 0 ? mkdtempSync(join(tmpdir(), 'zephyr-vite-')) : undefined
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
  requested?: TargetedCheck[],
  projectRoot?: string,
) {
  const tasks = requested ? requested.map(task => task.id) : commands(level, checks, snap, changed)
  if (!tasks.some(id => !skip.has(id))) return null
  if (level === 'L1' && tasks.includes('typecheck') && !skip.has('typecheck')) {
    tasks.unshift(...missingWorkspaceTypes(cwd, snap))
  }
  return withCheckCapacity(config, signal, async () => {
    if (requested) assertTargetedChecks(requested, snap, snapshot(cwd))
    const tests = tasks.some(id => !skip.has(id) && /(^|\/)(?:test|e2e)(?::|$)/.test(id))
    const temp = tests && config.testEnvironment !== 'project' ? mkdtempSync(join(tmpdir(), 'zephyr-tests-')) : null
    try {
      const env: NodeJS.ProcessEnv = {}
      if (temp) {
        Object.assign(env, { NODE_ENV: 'test', ZEPHYR_TEST_DIR: temp, TMPDIR: temp, TEMP: temp, TMP: temp })
        if (process.env.TEST_DATABASE_URL) env.DATABASE_URL = env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL
        else if (/provider\s*=\s*"sqlite"/.test(read(join(cwd, 'prisma/schema.prisma'))))
          env.DATABASE_URL = 'file:' + join(temp, 'test.db')
      }
      const setup: string[] = []
      const status = tests && config.testSetup === 'prisma-status'
      invariant(!status || config.testEnvironment === 'mysql8', 'validation', '迁移检查需要选择临时 MySQL 8 测试环境')
      let generator: string | undefined
      if (tests && (status || config.testSetup === 'prisma' || config.testSetup === 'prisma-script')) {
        const name = prismaGenerator(snap.scripts)
        setup.push(name)
        env.PRISMA_GENERATE_SKIP_AUTOINSTALL = 'true'
        if (status && !requested) {
          generator = snap.scripts[name]!
          testMigrationSchema(cwd, generator)
        }
      }
      if (tests && (config.testSetup === 'script' || config.testSetup === 'prisma-script')) {
        if (!Object.hasOwn(snap.scripts, 'test:setup')) throw new Error('已启用准备测试数据，但项目缺少 test:setup 脚本')
        setup.push('test:setup')
      }
      const run = async (url?: string) => {
        if (url) env.DATABASE_URL = env.TEST_DATABASE_URL = url
        if (setup.length) {
          const prepared = await runChecks(cwd, snap, level, [], config, signal, report, new Set(), setup, env, undefined, true)
          if (prepared) throw new Error('准备测试数据失败，请检查独立测试环境\n' + prepared)
        }
        const failure = await runChecks(cwd, snap, level, changed, config, signal, report, skip, tasks, env, requested)
        if (failure || !generator) return failure
        // 在同一个临时库销毁前读取状态。定向验收只运行用户指定的任务。
        invariant(url && env.DATABASE_URL === url, 'validation', '未取得临时 MySQL 连接')
        const schema = testMigrationSchema(cwd, generator)
        const cli = './node_modules/.bin/' + (process.platform === 'win32' ? 'prisma.cmd' : 'prisma')
        const result = await execute(cwd, cli, ['migrate', 'status', '--schema', schema],
          config.commandSeconds, signal, undefined, env)
        report(result)
        return result.exitCode === 0 ? null : [result.command, result.exitCode, result.fragment].join('\n')
      }
      return await withTestFixtures(projectRoot, cwd, tests ? config.testFixtures : [], () =>
        tests && config.testEnvironment === 'mysql8' ? withTestMysql(signal, run) : run())
    } finally {
      if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    }
  })
}

async function runChecks(cwd: string, snap: Snapshot, level: Level, changed: string[], config: Config,
  signal: AbortSignal, report: (result: Evidence) => void, skip: Set<string>, tasks: string[],
  testEnv: NodeJS.ProcessEnv, requested?: TargetedCheck[], setup = false) {
  for (const id of tasks) {
    if (skip.has(id)) continue
    if (!Object.hasOwn(snap.scripts, id)) return '验证脚本不存在 ' + id
    const name = id.split('/').at(-1)!
    invariant(
      /^[\w][\w.:-]*$/.test(name) && !id.includes('..') && !id.startsWith('/'),
      'validation',
      '不安全的脚本标识',
    )
    const dir = join(cwd, id.slice(0, -name.length))
    const env = setup || /^(?:test|e2e)(?::|$)/.test(name) ? testEnv : undefined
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
        if (requested) throw new Error('定向验收脚本已发生变化')
        const result = await execute(dir, frozen, [], config.commandSeconds, signal, key, env)
        result.source = digest(frozen)
        report(result)
        if (result.exitCode !== 0) return [result.command, result.exitCode, result.fragment].join('\n')
      }
      skip.add(id)
      continue
    }
    const related =
      !requested &&
      level === 'L2' &&
      name === 'test' &&
      id === name &&
      /^vitest(?: run)?$/.test(snap.scripts[id]!.trim()) &&
      changed.length > 0 &&
      changed.every(
        (path) => /^[\w./-]+\.[cm]?[jt]sx?$/.test(path) && !path.startsWith('-') && !path.includes('config'),
      )
    const args = related ? ['related', '--run', ...new Set(changed)] : ['run', name]
    const targets = requested?.find(task => task.id === id)?.files
    if (targets?.length) args.push(...(snap.manager === 'npm' ? ['--'] : []), ...targets)
    const vitest = join(dir, 'node_modules', '.bin', process.platform === 'win32' ? 'vitest.cmd' : 'vitest')
    const output = name === 'build' && snap.manager === 'npm' ? temporaryBuildDir(dir, snap.scripts[id]!) : undefined
    if (output) args.push('--', '--outDir', output)
    let result: Evidence
    try {
      result = await execute(
        dir,
        related && existsSync(vitest) ? vitest : snap.manager,
        related && !existsSync(vitest) ? ['run', name] : args,
        config.commandSeconds,
        signal,
        undefined,
        env,
      )
    } finally {
      if (output) rmSync(output, { recursive: true, force: true })
    }
    result.source = digest(snap.scripts[id]!)
    if (!requested && level === 'L2' && name === 'test' && result.exitCode === 1 &&
        runsAllNodeTests(snap.scripts[id]!)) {
      const failed = failedNodeTests(result.fragment)
      if (failed.length) result.failedTests = failed.map(file => prefix + file)
    }
    report(result)
    if (result.exitCode !== 0) return [result.command, result.exitCode, result.fragment].join('\n')
    skip.add(id)
  }
  return null
}

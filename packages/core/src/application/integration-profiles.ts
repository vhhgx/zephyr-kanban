import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import { invariant } from '../domain/errors.js'
import type { SystemModule } from '../domain/system.js'
import { digest } from './collaboration-config.js'
import { command } from './verification.js'
import { probeProjectEnvironment } from './environment-probe.js'

export type Level = 'L1' | 'L2' | 'L3'
export type Cmd = string[]
export interface Stack {
  stack: string
  buildTool: string
  dependencyFile: string
  envRequirements: string[]
  conventions: string[]
  verify: Record<Level, Cmd[]>
  start: Cmd
  health: string
  version: string
  contract: string
  gaps: string[]
}
export interface Trial {
  profile: Stack
  fingerprint: string
  results: { command: string; duration: number; exitCode: number; message: string }[]
  passed: boolean
}

// Imported paths and agent output are data, never shell fragments. Reject symlinks in
// every descendant before reading an artifact or writing generated files.
export function scoped(root: string, file: string) {
  invariant(
    typeof file === 'string' &&
      file.length < 512 &&
      file.split('/').every((p) => !!p && p !== '.' && p !== '..' && !/[\\:\x00]/.test(p)),
    'validation',
    '模块相对路径无效',
  )
  let path = root
  for (const part of file.split('/')) {
    path = join(path, part)
    try {
      invariant(!lstatSync(path).isSymbolicLink(), 'validation', '请勿使用软链接 ' + file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return path
}
export function source(root: string, file: string) {
  const path = scoped(root, file)
  if (!existsSync(path)) return ''
  const stat = lstatSync(path)
  invariant(stat.isFile() && stat.size <= 8 * 1024 * 1024, 'validation', '文件过大或不是文件 ' + file)
  return readFileSync(path, 'utf8')
}
export function artifact(root: string, file: string, data: unknown) {
  const target = scoped(root, file)
  mkdirSync(dirname(target), { recursive: true })
  const tmp = target + '.' + randomUUID()
  writeFileSync(tmp, (typeof data === 'string' ? data : JSON.stringify(data, null, 2)) + '\n', { flag: 'wx' })
  renameSync(tmp, target)
  return target
}
export function detect(module: SystemModule): Stack {
  const root = module.path,
    entries = readdirSync(root)
  const has = (f: string) => entries.includes(f)
  const commandIf = (cmd: string, ...args: string[]) => [has(cmd) ? './' + cmd : args.shift()!, ...args]
  const p: Stack = {
    stack: 'unknown',
    buildTool: '',
    dependencyFile: '',
    envRequirements: [],
    conventions: [],
    verify: { L1: [], L2: [], L3: [] },
    start: [],
    health: '/',
    version: '',
    contract:
      ['openapi.json', 'swagger.json', 'docs/openapi.json', 'contract.json'].find((x) => existsSync(join(root, x))) ??
      '',
    gaps: [],
  }
  const set = (
    stack: string,
    file: string,
    env: string[],
    tools: string[],
    a: Cmd,
    b: Cmd,
    c: Cmd,
    start: Cmd = [],
  ) => {
    Object.assign(p, {
      stack,
      dependencyFile: file,
      envRequirements: env,
      conventions: tools,
      verify: { L1: [a], L2: [b], L3: [c] },
      buildTool: a[0],
      start,
    })
  }
  const cs = entries.find((x) => x.endsWith('.csproj'))
  if (has('pom.xml')) {
    const mvn = (...args: string[]) => commandIf('mvnw', 'mvn', '-q', ...args)
    const spring = source(root, 'pom.xml').includes('spring-boot')
    set(
      spring ? 'java-spring-boot' : 'java-maven',
      'pom.xml',
      ['JDK', 'Maven'],
      ['Checkstyle', 'Spotless'],
      mvn('compile'),
      mvn('test'),
      mvn('verify'),
      spring ? mvn('spring-boot:run', '-Dspring-boot.run.arguments=--server.port={port}') : [],
    )
    if (spring) {
      p.version = '/actuator/info'
      p.health = '/actuator/health'
    }
  } else if (has('build.gradle') || has('build.gradle.kts')) {
    const gradle = (s: string) => commandIf('gradlew', 'gradle', s)
    set(
      'gradle',
      has('build.gradle') ? 'build.gradle' : 'build.gradle.kts',
      ['JDK', 'Gradle'],
      ['Checkstyle', 'Spotless'],
      gradle('classes'),
      gradle('test'),
      gradle('build'),
    )
  } else if (has('go.mod'))
    set('go', 'go.mod', ['Go'], ['gofmt'], ['go', 'vet', './...'], ['go', 'test', './...'], ['go', 'build', './...'])
  else if (has('pyproject.toml'))
    set(
      'python',
      'pyproject.toml',
      ['Python', 'pytest'],
      ['ruff'],
      ['python', '-m', 'compileall', '-q', '.'],
      ['python', '-m', 'pytest', '-q'],
      ['python', '-m', 'pytest'],
    )
  else if (cs)
    set(
      'dotnet',
      cs,
      ['.NET SDK'],
      ['dotnet format'],
      ['dotnet', 'build'],
      ['dotnet', 'test'],
      ['dotnet', 'build', '-c', 'Release'],
    )
  else if (has('Cargo.toml'))
    set(
      'rust',
      'Cargo.toml',
      ['Cargo'],
      ['rustfmt', 'clippy'],
      ['cargo', 'check'],
      ['cargo', 'test'],
      ['cargo', 'build'],
    )
  else if (has('composer.json'))
    set(
      'php',
      'composer.json',
      ['PHP', 'Composer'],
      ['phpcs'],
      ['composer', 'validate'],
      ['composer', 'test'],
      ['composer', 'check-platform-reqs'],
    )
  else if (has('pubspec.yaml'))
    set(
      'flutter',
      'pubspec.yaml',
      ['Flutter', 'Android SDK'],
      ['dart format'],
      ['flutter', 'analyze'],
      ['flutter', 'test'],
      ['flutter', 'build', 'apk', '--debug'],
    )
  else if (has('package.json')) {
    const env = probeProjectEnvironment(root),
      manager = env.packageManager ?? 'npm'
    const scripts = Object.keys(JSON.parse(source(root, 'package.json')).scripts ?? {})
    const pick = (names: string[]) => names.filter((k) => scripts.includes(k)).map((k) => [manager, 'run', k])
    const start = pick(['dev', 'start'])[0] ?? []
    if (start.length && env.dependencies.has('vite') && manager === 'npm')
      start.push('--', '--port', '{port}', '--host', '127.0.0.1')
    Object.assign(p, {
      stack: ['nuxt', 'next', 'vue', 'react-native', 'react'].find((x) => env.dependencies.has(x)) ?? 'node',
      dependencyFile: 'package.json',
      envRequirements: ['Node.js', manager],
      conventions: ['ESLint', 'Prettier'],
      buildTool: manager,
      start,
      verify: { L1: pick(['typecheck', 'lint']), L2: pick(['test']), L3: pick(['build', 'test']) },
    })
  }
  if (entries.some((x) => x.endsWith('.xcodeproj'))) {
    p.envRequirements.push('Xcode')
    if (process.platform !== 'darwin') {
      p.gaps.push('本机无法构建 iOS，完整构建交给 CI')
      p.verify.L3 = []
    }
  }
  return validate(p)
}
export function validateCmd(value: unknown): asserts value is Cmd {
  invariant(
    Array.isArray(value) &&
      value.length <= 64 &&
      value.every(
        (s, i) =>
          typeof s === 'string' &&
          s.length < 1024 &&
          !s.includes('\0') &&
          (i === 0 ? /^(?:\.\/)?[\w.-]+$/.test(s) : true),
      ),
    'validation',
    '命令必须是程序与参数组成的数组',
  )
}
export function validate(value: unknown) {
  const p = value as Stack
  invariant(
    p &&
      [p.stack, p.buildTool, p.health, p.version, p.contract, p.dependencyFile].every((x) => typeof x === 'string') &&
      p.verify &&
      [p.envRequirements, p.conventions, p.gaps].every(
        (a) => Array.isArray(a) && a.every((x) => typeof x === 'string'),
      ),
    'validation',
    '档案字段无效',
  )
  for (const level of ['L1', 'L2', 'L3'] as const) {
    const list = p.verify[level]
    invariant(Array.isArray(list) && list.length <= 12, 'validation', '验证命令列表无效')
    for (const cmd of list) {
      validateCmd(cmd)
      invariant(cmd.length, 'validation', '验证命令不可为空')
    }
  }
  validateCmd(p.start)
  invariant(
    [p.health, p.version].every((x) => !x || /^\/(?!\/)[^\\\s#?]*$/.test(x)),
    'validation',
    '健康与版本路径须为站内路径',
  )
  p.gaps = p.gaps.filter((x) => x.includes('iOS'))
  if (!p.verify.L2.length) p.gaps.push('缺少测试，重构前需补测试')
  if (!p.start.length) p.gaps.push('未配置本地启动命令')
  if (!p.version) p.gaps.push('远程版本需人工确认')
  if (!p.contract) p.gaps.push('缺少契约文件')
  return p
}
export function fingerprint(root: string, p: Stack) {
  return digest(
    JSON.stringify([
      p,
      ...[
        p.dependencyFile,
        'package.json',
        'pom.xml',
        'build.gradle',
        'build.gradle.kts',
        'Makefile',
        'mvnw',
        'gradlew',
        'Cargo.toml',
        'pyproject.toml',
        'go.mod',
        'composer.json',
        'pnpm-lock.yaml',
        'package-lock.json',
        'yarn.lock',
      ]
        .filter(Boolean)
        .map((file) => source(root, file)),
    ]),
  )
}

async function port() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  invariant(address && typeof address === 'object', 'unavailable', '无法分配联调端口')
  return address.port
}
export async function requestTest(url: string, signal: AbortSignal, timeout = 5000) {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) })
  if (!res.ok) await res.body?.cancel()
  invariant(res.ok, 'conflict', '健康或版本检查失败 ' + res.status)
  return res
}
// All local starters are process group leaders. One exit listener covers any
// number of probes; removing a process does not disturb concurrent projects.
const activeGroups = new Set<number>()
function teardown() {
  for (const pid of activeGroups)
    try {
      terminate(pid)
    } catch {
      /* Process is exiting */
    }
}
function terminate(pid: number) {
  if (process.platform === 'win32') {
    const r = spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { timeout: 5000, windowsHide: true })
    if (r.error) throw r.error
  } else
    try {
      process.kill(-pid, 'SIGKILL')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e
    }
}
export function groupCleanup(pid: number | undefined, signal: AbortSignal) {
  if (!pid) return () => {}
  if (!activeGroups.size) process.once('exit', teardown)
  activeGroups.add(pid)
  let failure: unknown
  const stop = () => {
    if (!activeGroups.has(pid)) return
    try {
      terminate(pid)
    } catch (error) {
      failure = error
    }
    activeGroups.delete(pid)
    if (!activeGroups.size) process.removeListener('exit', teardown)
  }
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
  return () => {
    signal.removeEventListener('abort', stop)
    stop()
    if (failure) throw failure
  }
}
export async function startLocal(root: string, p: Stack, signal: AbortSignal, env: Record<string, string> = {}) {
  invariant(p.start.length, 'conflict', '未配置本地启动命令')
  signal.throwIfAborted()
  const n = String(await port()),
    url = 'http://127.0.0.1:' + n
  signal.throwIfAborted()
  const win = process.platform === 'win32'
  const child = spawn(
    p.start[0]!,
    p.start.slice(1).map((x) => x.replaceAll('{port}', n)),
    {
      cwd: root,
      detached: !win,
      windowsHide: true,
      stdio: 'ignore',
      shell: false,
      env: {
        ...process.env,
        ...env,
        PORT: n,
        HOST: '127.0.0.1',
        SERVER_PORT: n,
        CI: 'true',
        SPRING_CLOUD_SERVICE_REGISTRY_AUTO_REGISTRATION_ENABLED: 'false',
      },
    },
  )
  let failure: Error | undefined
  child.once('error', (e) => (failure = e))
  const terminateGroup = groupCleanup(child.pid, signal)
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  async function stop() {
    terminateGroup()
    await Promise.race([
      closed,
      delay(5000, undefined, { ref: false }).then(() => {
        throw new Error('联调进程未及时退出')
      }),
    ])
  }
  try {
    for (let i = 0; i < 80; i++) {
      signal.throwIfAborted()
      if (failure) throw failure
      invariant(child.exitCode === null && child.signalCode === null, 'conflict', '本地服务提前退出')
      try {
        const response = await requestTest(url + (p.health || '/'), signal, 600)
        await response.body?.cancel()
        return { url, stop, alive: () => child.exitCode === null && child.signalCode === null && !failure }
      } catch {
        await delay(180, undefined, { signal })
      }
    }
    throw new Error('服务健康检查超时，请确认服务使用 PORT 或 {port}')
  } catch (e) {
    await stop()
    throw e
  }
}
export async function trial(root: string, p: Stack, signal: AbortSignal): Promise<Trial> {
  if (p.contract) scoped(root, p.contract)
  const base = fingerprint(root, p)
  const results: Trial['results'] = []
  const unique = new Map([...p.verify.L1, ...p.verify.L2, ...p.verify.L3].map((cmd) => [JSON.stringify(cmd), cmd]))
  invariant(unique.size || p.start.length, 'validation', '至少添加一个可试运行的命令')
  for (const cmd of unique.values()) {
    const r = await command(root, cmd[0]!, cmd.slice(1), 180, signal)
    results.push({ command: r.command, duration: r.duration, exitCode: r.exitCode, message: r.fragment.slice(-600) })
  }
  if (p.start.length) {
    const t = Date.now()
    let exitCode = 0,
      message = '健康检查通过'
    try {
      const local = await startLocal(root, p, signal)
      await local.stop()
    } catch (e) {
      exitCode = 1
      message = String(e)
    }
    results.push({ command: p.start.join(' '), duration: Date.now() - t, exitCode, message })
  }
  signal.throwIfAborted()
  return {
    profile: p,
    fingerprint: base,
    results,
    passed: results.every((r) => r.exitCode === 0) && base === fingerprint(root, p),
  }
}

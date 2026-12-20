import { cardProjectId } from '../domain/card.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync, readdirSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import type { KanbanCore } from '../index.js'
import type { Card } from '../domain/card.js'
import type { SystemModule } from '../domain/system.js'
import { invariant } from '../domain/errors.js'
import { command, head } from './verification.js'
import { digest } from './collaboration-config.js'
import { wrapUntrustedData } from './knowledge-service.js'
import {
  artifact,
  detect,
  fingerprint,
  groupCleanup,
  requestTest,
  scoped,
  startLocal,
  trial,
  validate,
  validateCmd,
  type Cmd,
  type Level,
  type Stack,
  type Trial,
} from './integration-profiles.js'
import {
  apiFile,
  client,
  diff,
  discover,
  downstream,
  impactGraph,
  extract,
  json,
  kinds,
  operations,
  schedule,
  validateEdges,
  type Contract,
  type Edge,
} from './integration-contracts.js'

type Mode = 'remote' | 'local' | 'hybrid'
interface TestTarget {
  base: string
  version: string
  confirmed: string
}
interface Config {
  mode: Mode
  targets: Record<string, TestTarget>
  shared: Record<string, string>
  minimumMobile: string
  tagged: boolean
  seed: Cmd
  e2e: Cmd
  cleanup: Cmd
  runner: string
}
export interface Report {
  moduleId?: string
  status: 'passed' | 'waiting' | 'failed'
  message: string
}
type Core = KanbanCore
function get<T>(core: Core, project: string, key: string, fallback: T) {
  const data = core.repository.getSetting('integration:' + project + ':' + key)
  return data ? (JSON.parse(data) as T) : fallback
}
function save(core: Core, project: string, key: string, value: unknown) {
  core.repository.setSetting('integration:' + project + ':' + key, JSON.stringify(value))
}
function config(core: Core, project: string): Config {
  return get(core, project, 'config', {
    mode: 'local',
    targets: {},
    shared: {},
    minimumMobile: '',
    tagged: false,
    seed: [],
    e2e: [],
    cleanup: [],
    runner: '',
  })
}
function edgesFor(core: Core, project: string) {
  const valid = new Set(core.system.modules(project).map((m) => m.id))
  return get<Edge[]>(core, project, 'edges', []).filter((e) => valid.has(e.from) && valid.has(e.to))
}
function moduleOf(core: Core, project: string, id: unknown) {
  const m = core.system.modules(project).find((x) => x.id === id)
  invariant(m, 'not_found', '模块不存在')
  return m
}
function moduleRoot(m: SystemModule, cwd: string) {
  return m.subPath === '.' ? cwd : scoped(cwd, m.subPath)
}
function trialFor(core: Core, m: SystemModule, key = 'adopted') {
  return get<Trial | null>(core, m.projectId, key + ':' + m.id, null)
}
export function approvedProfile(core: Core, m: SystemModule, path = m.path) {
  const t = trialFor(core, m)
  if (!t) return undefined
  invariant(
    t.passed && fingerprint(path, t.profile) === t.fingerprint,
    'conflict',
    m.name + ' 构建或依赖文件已经变化，请重新试运行档案',
  )
  return t.profile
}
function profiles(core: Core, project: string) {
  return Object.fromEntries(
    core.system.modules(project).flatMap((m) => {
      const t = trialFor(core, m)
      return t ? [[m.id, t.profile]] : []
    }),
  ) as Record<string, Stack>
}
export function affectedModules(core: Core, projectId: string, moduleIds: readonly string[]): string[] {
  const edges = edgesFor(core, projectId)
  moduleIds.forEach((id) => moduleOf(core, projectId, id))
  return downstream(edges, moduleIds)
}
export function moduleOrder(core: Core, projectId: string, modules: readonly string[]) {
  const priority = [
    'shared-lib',
    'service',
    'backend',
    'fullstack',
    'gateway',
    'bff',
    'mf-remote',
    'frontend',
    'mf-host',
    'miniprogram',
    'docs',
    'mobile',
  ]
  const byModule = new Map(core.system.modules(projectId).map((m) => [m.id, priority.indexOf(m.role)]))
  return schedule(
    edgesFor(core, projectId),
    [...modules].sort((a, b) => (byModule.get(a) ?? 99) - (byModule.get(b) ?? 99)),
  )
}
function impact(core: Core, project: string, providerId: string) {
  const edges = edgesFor(core, project)
  const modules = core.system.modules(project)
  return [...impactGraph(edges, [providerId])].slice(1).map(([id, { depth, locations }]) => ({
    id, depth, locations,
    owners: modules.find(m => m.id === id)?.owners ?? [],
  }))
}
interface SavedContract {
  revision: string
  hash: string
  version: string
  createdAt: number
}
interface ClientVersion {
  clientId: string
  version: string
  revision: string
  hash: string
}
function history(core: Core, m: SystemModule) {
  return get<SavedContract[]>(core, m.projectId, 'versions:' + m.id, [])
}
function clients(core: Core, m: SystemModule) {
  const affected = new Set(downstream(edgesFor(core, m.projectId), [m.id]).slice(1))
  return core.system.modules(m.projectId).filter((c) => c.role === 'mobile' && affected.has(c.id))
}
function pins(core: Core, m: SystemModule) {
  return get<ClientVersion[]>(core, m.projectId, 'clients:' + m.id, [])
}
function recordVersion(core: Core, m: SystemModule, contract: Contract, writeArtifact = true) {
  const list = history(core, m)
  const previous = list.find((v) => v.revision === contract.revision)
  invariant(!previous || previous.hash === contract.hash, 'conflict', '同一提交的契约已变化，请先提交相应文件')
  if (writeArtifact)
    artifact(core.system.directory(m.projectId), 'contracts/' + m.id + '/' + contract.revision + '.json', contract)
  if (previous) return
  const ver = { revision: contract.revision, hash: contract.hash, version: contract.version, createdAt: Date.now() }
  save(core, m.projectId, 'versions:' + m.id, [ver, ...list])
  // Keep immutable content in the database as well as the shared artifact. A
  // modified checkout must never be able to silently weaken a mobile baseline.
  save(core, m.projectId, 'version:' + m.id + ':' + ver.revision, contract)
}
function versioned(core: Core, m: SystemModule, revision: unknown) {
  const ver = history(core, m).find((v) => v.revision === revision)
  invariant(ver, 'not_found', '未找到对应提交的契约快照')
  const contract = get<Contract | null>(core, m.projectId, 'version:' + m.id + ':' + ver.revision, null)
  invariant(contract && contract.hash === ver.hash, 'conflict', '契约快照校验失败')
  return contract
}
function mobileErrors(core: Core, m: SystemModule, after: Contract, minimum: string, breaking: boolean) {
  const consumers = clients(core, m)
  if (!consumers.length) return []
  if (!minimum) return breaking ? ['需配置最低支持客户端版本并确认兼容性'] : []
  const versions = pins(core, m)
  return consumers.flatMap((c) => {
    const matched = versions.find((v) => v.clientId === c.id && v.version === minimum)
    if (!matched) return [c.name + ' 缺少 ' + minimum + ' 对应的契约快照，请先绑定支持版本']
    const changes = diff(versioned(core, m, matched.revision), after)
    return changes.breaking.length
      ? [c.name + ' ' + minimum + ' 仍依赖 ' + changes.breaking.slice(0, 10).join('、')]
      : []
  })
}
function previous(core: Core, m: SystemModule) {
  return get<Contract | undefined>(core, m.projectId, 'contract:' + m.id, undefined)
}
export function contractPath(core: Core, m: SystemModule) {
  const file = apiFile(m.path, trialFor(core, m)?.profile) ?? 'openapi.json'
  scoped(m.path, file)
  return m.subPath === '.' ? file : m.subPath + '/' + file
}
function revision(root: string, branch: string | null = null) {
  try {
    return head(root, branch || 'HEAD')
  } catch {
    return ''
  }
}
function compare(core: Core, m: SystemModule, root: string, p?: Stack) {
  const after = extract(m, root, revision(root), p)
  const before = previous(core, m)
  return { before, after, changes: diff(before, after) }
}
function sharedError(m: SystemModule, root: string, cfg: Config) {
  if (!['mf-host', 'mf-remote'].includes(m.role)) return null
  const pkg = json(root, 'package.json')
  const deps = {
    ...(pkg.dependencies as Record<string, string>),
    ...(pkg.peerDependencies as Record<string, string>),
    ...(pkg.devDependencies as Record<string, string>),
  }
  const bad = Object.entries(cfg.shared).filter(([name, version]) => deps[name] !== version)
  return bad.length ? m.name + ' 共享依赖不一致 ' + bad.map(([name, v]) => name + '@' + v).join(', ') : null
}
function contractError(core: Core, m: SystemModule, root: string, card?: Card) {
  const { before, changes, after } = compare(core, m, root, trialFor(core, m)?.profile)
  const cfg = config(core, m.projectId)
  const shared = sharedError(m, root, cfg)
  if (shared) return shared
  if (!before) return null
  if (changes.breaking.length || pins(core, m).length) {
    const errors = mobileErrors(core, m, after, cfg.minimumMobile, changes.breaking.length > 0)
    if (errors.length) return errors.join('\n')
  }
  if (!changes.breaking.length) return null
  if (m.role === 'shared-lib' && !(Number(after.version.split('.')[0]) > Number(before.version.split('.')[0])))
    return m.name + ' 公共库存在不兼容变更，须提升主版本号'
  const request = { cardId: card?.id ?? '', from: before.hash, to: after.hash, minimumMobile: cfg.minimumMobile }
  const approval = get(core, m.projectId, 'exception:' + m.id, null)
  return JSON.stringify(approval) === JSON.stringify(request)
    ? null
    : m.name + ' 存在未批准的不兼容契约变更 ' + changes.breaking.slice(0, 12).join(', ')
}
export function checkContracts(core: Core, card: Card, cwd: string): string | null {
  for (const id of card.repoScope ?? []) {
    const m = moduleOf(core, cardProjectId(card), id)
    if (card.type === 'contract' && card.tags.includes('http')) {
      const file = contractPath(core, m)
      const spec = json(cwd, file)
      if (!operations(spec).length) return '请先在 ' + file + ' 定义至少一个 OpenAPI 接口'
    }
    // Compare the very first change with the exact development tip. Do not write
    // artifacts into the working directory while it is checked out for a merge.
    const baseline = core.workflow.collaboration.store.state(card.id)?.target
    if (baseline && !previous(core, m)) {
      const project = core.repository.projectForCard(card)
      const pool = core.workflow.collaboration.pool
      const dir = pool.detached(project, baseline)
      try {
        const root = moduleRoot(m, dir)
        if (existsSync(root)) {
          const p = trialFor(core, m)?.profile
          const original = extract(
            m,
            root,
            head(dir),
            p?.contract && !existsSync(scoped(root, p.contract)) ? undefined : p,
          )
          if (Object.keys(original.fields).length) {
            recordVersion(core, m, original, false)
            save(core, m.projectId, 'contract:' + m.id, original)
          }
        }
      } finally {
        pool.freeDetached(project, dir)
      }
    }
    const error = contractError(core, m, moduleRoot(m, cwd), card)
    if (error) return error
  }
  return null
}
function persist(core: Core, m: SystemModule, root: string, card?: Card) {
  const p = trialFor(core, m)?.profile
  const { before, after, changes } = compare(core, m, root, p)
  if (!after.revision || (!before && !Object.keys(after.fields).length)) return
  const project = m.projectId
  if (before) recordVersion(core, m, before)
  recordVersion(core, m, after)
  if (before?.hash !== after.hash && before) {
    const related = impact(core, project, m.id)
    for (const { id, owners, locations } of related) {
      const target = moduleOf(core, project, id)
      const text =
        '契约变更 ' +
        m.name +
        ' → ' +
        target.name +
        ' ' +
        after.revision.slice(0, 8) +
        '\n' +
        JSON.stringify(changes).slice(0, 3000) +
        '\n负责人 ' +
        owners.join('、') +
        '\n调用位置\n' +
        locations.slice(0, 20).join('\n')
      const pending = core.repository
        .getBoard(project)
        ?.cards.find(
          (x) =>
            x.repoScope?.includes(id) &&
            ['ready', 'dev', 'test'].includes(x.columnKey) &&
            x.id !== card?.id &&
            ['task', 'feature'].includes(x.type),
        )
      if (pending) core.comments.add(pending.id, text, 'system')
      else
        core.cards.create({
          projectId: project,
          type: 'task',
          title: '适配 ' + m.name.slice(0, 80) + ' 的契约变更',
          repoScope: [id],
          columnKey: 'ready',
          body: text,
          tags: ['contract-adaptation'],
          ...(card ? { sourceCardId: card.id } : {}),
        })
    }
  }
  save(core, project, 'contract:' + m.id, after)
  save(core, project, 'diff:' + m.id, changes)
}
export function snapshotContracts(core: Core, card: Card, cwd: string) {
  if (!card.repoScope?.length) return
  const target = core.workflow.collaboration.store.state(card.id)?.target
  const pool = core.workflow.collaboration.pool
  const project = core.repository.projectForCard(card)
  const dir = target && head(cwd, target) !== head(cwd) ? pool.detached(project, target) : null
  try {
    for (const id of card.repoScope ?? []) {
      const m = moduleOf(core, cardProjectId(card), id)
      persist(core, m, moduleRoot(m, dir ?? cwd), card)
    }
  } finally {
    if (dir) pool.freeDetached(project, dir)
  }
  if (card.repoScope?.length && edgesFor(core, cardProjectId(card)).length) {
    const modules = core.system.modules(cardProjectId(card))
    save(core, cardProjectId(card), 'suggestions', discover(modules, profiles(core, cardProjectId(card))))
  }
}

export async function verifyModules(
  core: Core,
  card: Card,
  cwd: string,
  level: Level,
  signal: AbortSignal = new AbortController().signal,
): Promise<string | null> {
  for (const id of card.repoScope ?? []) {
    const m = moduleOf(core, cardProjectId(card), id),
      base = moduleRoot(m, cwd)
    const shared = sharedError(m, base, config(core, m.projectId))
    if (shared) return shared
    const p = approvedProfile(core, m, base)
    if (!p) continue
    for (const cmd of p.verify[level]) {
      const r = await command(base, cmd[0]!, cmd.slice(1), 180, signal)
      core.workflow.collaboration.store.record(card.id, 'module-verification', {
        ...r,
        source: digest(JSON.stringify(cmd)),
        moduleId: id,
        level,
      })
      if (r.exitCode !== 0) return [m.name, r.command, r.exitCode, r.fragment].join('\n')
    }
  }
  return null
}
function targetUrl(value: string) {
  let u: URL
  try {
    u = new URL(value)
  } catch {
    throw new Error('请填写测试环境地址')
  }
  invariant(
    ['http:', 'https:'].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname === '/' &&
      !/(^|[.\-_])prod(?:uction)?([.\-_]|$)/i.test(u.hostname),
    'validation',
    '仅允许不含凭据和路径的测试环境地址',
  )
  return u.origin
}
function checkedConfig(core: Core, project: string, value: unknown, testOnly: boolean) {
  const cfg = value as Config
  invariant(
    cfg &&
      ['local', 'remote', 'hybrid'].includes(cfg.mode) &&
      typeof cfg.minimumMobile === 'string' &&
      typeof cfg.tagged === 'boolean' &&
      typeof cfg.runner === 'string' &&
      cfg.targets &&
      typeof cfg.targets === 'object' &&
      !Array.isArray(cfg.targets) &&
      cfg.shared &&
      typeof cfg.shared === 'object' &&
      !Array.isArray(cfg.shared),
    'validation',
    '联调配置不完整',
  )
  if (cfg.runner) moduleOf(core, project, cfg.runner)
  invariant(
    Object.values(cfg.shared).every((v) => typeof v === 'string'),
    'validation',
    '共享依赖版本须为字符串',
  )
  for (const cmd of [cfg.seed, cfg.cleanup, cfg.e2e]) validateCmd(cmd)
  invariant(!cfg.seed.length || cfg.cleanup.length, 'validation', '配置种子数据时必须同时提供清理命令')
  for (const [id, t] of Object.entries(cfg.targets)) {
    moduleOf(core, project, id)
    invariant(
      testOnly &&
        t &&
        typeof t.base === 'string' &&
        typeof t.version === 'string' &&
        typeof t.confirmed === 'string' &&
        (!t.version || /^\/(?!\/)[^\s\\#?]*$/.test(t.version)),
      'validation',
      '请确认仅访问测试环境，版本路径须为站内路径',
    )
    t.base = targetUrl(t.base)
  }
  return cfg
}
async function deployed(t: TestTarget, p: Stack | undefined, expected: string, signal: AbortSignal) {
  if (!expected) return false
  const path = t.version || p?.version
  if (!path) return t.confirmed === expected
  const reply = await requestTest(targetUrl(t.base) + path, signal)
  const raw = await reply.text()
  try {
    const obj = JSON.parse(raw)
    return [obj, obj?.commit, obj?.revision, obj?.sha, obj?.git?.commit?.id, obj?.git?.commit?.id?.full].includes(
      expected,
    )
  } catch {
    return raw.trim() === expected
  }
}
async function runner(stage: string, root: string, cmd: Cmd, env: Record<string, string>, signal: AbortSignal) {
  if (!cmd.length) return
  signal.throwIfAborted()
  const win = process.platform === 'win32'
  const child = spawn(cmd[0]!, cmd.slice(1), {
    cwd: root,
    shell: false,
    stdio: 'ignore',
    env: { ...process.env, ...env, CI: 'true' },
    detached: !win,
    windowsHide: true,
  })
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(300000)])
  const stop = groupCleanup(child.pid, bounded)
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    bounded.throwIfAborted()
    invariant(code === 0, 'conflict', stage + '失败，退出码 ' + code)
  } finally {
    // Also reap daemons inherited from a runner that exited successfully.
    stop()
  }
}
async function execute(core: Core, card: Card, signal: AbortSignal, mode?: Mode): Promise<Report> {
  signal.throwIfAborted()
  const project = cardProjectId(card),
    ids = card.repoScope ?? [],
    cfg = config(core, project),
    edges = edgesFor(core, project)
  invariant(card.type === 'integration' && ids.length, 'validation', '联调卡缺少模块范围')
  const selected = mode ?? cfg.mode
  invariant(['remote', 'local', 'hybrid'].includes(selected), 'validation', '联调模式无效')
  const group = [...new Set([...ids, ...edges.filter((e) => ids.includes(e.from)).map((e) => e.to)])]
  const modules = (selected === 'remote' ? group : moduleOrder(core, project, group)).map((id) =>
    moduleOf(core, project, id),
  )
  if (!cfg.e2e.length) return { status: 'waiting', message: '请在联调设置中配置端到端或契约测试命令' }
  const urls: Record<string, string> = {}
  const pending: { module: SystemModule; profile: Stack }[] = []
  const plan = core.system.plan(card)
  // Affected consumers are included for verification. Only changed repositories
  // produce a merge revision. Modules in one repository share its pinned commit.
  const written = plan?.modules ?? ids
  const changedRepos = new Set(modules.filter(m => written.includes(m.id)).map(m => m.repoId))
  for (const m of modules) {
    const changed = changedRepos.has(m.repoId)
    const pinned =
      plan && changed
        ? core.workflow.collaboration.store.latest<{ revision: string }>(plan.featureId, 'merged-revision:' + m.repoId)
            ?.revision
        : undefined
    if (plan && changed && !pinned) return { status: 'waiting', message: '缺少合并提交记录 ' + m.name }
    const expected = pinned ?? revision(m.path, m.devBranch)
    const remote = selected === 'remote' || (selected === 'hybrid' && !written.includes(m.id))
    if (!remote && (pinned || m.devBranch) && (!expected || revision(m.path) !== expected))
      return { status: 'waiting', message: '请先检出已合并的开发版本 ' + m.name + ' ' + expected }
    const pool = core.workflow.collaboration.pool
    const repo = core.repository.projectForCard({ ...card, repoScope: [m.id] })
    const detached = remote && pinned && revision(m.path) !== pinned ? pool.detached(repo, pinned) : undefined
    let p: Stack | undefined
    try {
      const root = detached ? moduleRoot(m, detached) : m.path
      p = approvedProfile(core, m, root)
      const error = contractError(core, m, root)
      if (error) return { status: 'failed', message: error, moduleId: m.id }
    } finally {
      if (detached) pool.freeDetached(repo, detached)
    }
    if (['shared-lib', 'docs'].includes(m.role)) continue
    if (remote) {
      const t = cfg.targets[m.id]
      if (!t || !(await deployed(t, p, expected, signal)))
        return { status: 'waiting', message: '等待部署或确认版本 ' + m.name + ' ' + expected }
      urls[m.id] = t.base
    } else {
      if (!p?.start.length) return { status: 'waiting', message: '请先试运行并确认本地启动命令 ' + m.name }
      pending.push({ module: m, profile: p })
    }
  }
  const env: Record<string, string> = {
    ZEPHYR_TEST_PREFIX: 'card-' + card.cardNumber + '-' + randomUUID().slice(0, 8),
    ZEPHYR_TEST_URLS: JSON.stringify(urls),
    ZEPHYR_INTEGRATION_MODE: selected,
  }
  if (selected === 'hybrid' && cfg.tagged) env.ZEPHYR_ROUTE_TAG = env.ZEPHYR_TEST_PREFIX!
  const stops: (() => Promise<void>)[] = []
  const active: { name: string; alive: () => boolean }[] = []
  const root = cfg.runner ? moduleOf(core, project, cfg.runner).path : moduleOf(core, project, ids[0]).path
  let seeded = false
  try {
    for (const { module: m, profile: p } of pending) {
      const proc = await startLocal(m.path, p, signal, env)
      active.push({ name: m.name, alive: proc.alive })
      stops.push(proc.stop)
      urls[m.id] = proc.url
      env.ZEPHYR_TEST_URLS = JSON.stringify(urls)
    }
    seeded = true
    await runner('导入测试数据', root, cfg.seed, env, signal)
    await runner('端到端测试', root, cfg.e2e, env, signal)
    for (const service of active) invariant(service.alive(), 'conflict', service.name + ' 服务在联调结束前退出')
    return { status: 'passed', message: '联调通过 · ' + selected + ' · ' + modules.map((m) => m.name).join('、') }
  } finally {
    let failure: unknown
    if (seeded)
      try {
        await runner('清理测试数据', root, cfg.cleanup, env, AbortSignal.timeout(30000))
      } catch (e) {
        failure = e
      }
    for (const stop of stops.reverse())
      try {
        await stop()
      } catch (e) {
        failure = e
      }
    if (failure) throw new Error('联调清理失败 ' + String(failure))
  }
}
interface Active {
  project: string
  controller: AbortController
  done: Promise<void>
}
const running = new WeakMap<Core, Map<string, Active>>()
function registry(core: Core) {
  const map = running.get(core) ?? new Map<string, Active>()
  running.set(core, map)
  return map
}
export function cancelIntegrations(core: Core): void {
  for (const run of registry(core).values()) run.controller.abort(new Error('服务停止，联调已取消'))
}
async function managed<T>(
  core: Core,
  project: string,
  key: string,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const map = registry(core)
  invariant(!map.has(key), 'conflict', '联调或档案试运行已在进行中')
  const controller = new AbortController()
  let finish!: () => void
  const done = new Promise<void>((resolve) => (finish = resolve))
  map.set(key, { project, controller, done })
  try {
    const result = await fn(controller.signal)
    controller.signal.throwIfAborted()
    return result
  } finally {
    map.delete(key)
    finish()
  }
}
export async function runIntegration(
  core: Core,
  card: Card,
  signal: AbortSignal = new AbortController().signal,
  mode?: Mode,
): Promise<Report> {
  invariant(!registry(core).has(card.id), 'conflict', '联调正在进行中')
  let report: Report
  const start = Date.now()
  try {
    report = await managed(core, cardProjectId(card), card.id, (local) =>
      execute(core, card, AbortSignal.any([signal, local]), mode),
    )
  } catch (e) {
    report = { status: 'failed', message: e instanceof Error ? e.message : String(e) }
  }
  if (!core.database.open) return report
  const result = { ...report, cardId: card.id, started: start, duration: Date.now() - start }
  core.workflow.collaboration.store.record(card.id, 'integration', result)
  save(core, cardProjectId(card), 'report', result)
  return report
}

export function libraryReady(core: Core, m: SystemModule) {
  if (m.role !== 'shared-lib') return true
  const pkg = json(m.path, 'package.json')
  return get(core, m.projectId, 'library:' + m.id, '') === String(pkg.name) + '@' + String(pkg.version)
}
async function publishEvidence(core: Core, m: SystemModule) {
  const pkg = json(m.path, 'package.json')
  invariant(
    m.role === 'shared-lib' &&
      typeof pkg.name === 'string' &&
      /^(?:@[\w-]+\/)?[\w.-]+$/.test(pkg.name) &&
      typeof pkg.version === 'string' &&
      /^\d+\.\d+\.\d+[-\w.]*$/.test(pkg.version),
    'validation',
    '请选择独立 npm 组件库',
  )
  const version = pkg.name + '@' + pkg.version
  const r = await command(m.path, 'npm', ['view', version, 'version', '--json'], 45, new AbortController().signal)
  invariant(
    r.exitCode === 0 && r.fragment.trim() === JSON.stringify(pkg.version),
    'conflict',
    '组件库版本尚不可安装 ' + version,
  )
  const project = m.projectId
  const affected = edgesFor(core, project)
    .filter((e) => e.kind === 'lib-dependency' && e.to === m.id)
    .map((e) => moduleOf(core, project, e.from))
    .filter((c) => c.repoId !== m.repoId)
  if (!libraryReady(core, m)) {
    core.repository.transaction(() => {
      for (const target of affected)
        core.cards.create({
          projectId: project,
          type: 'task',
          title: ('升级组件库 ' + version).slice(0, 240),
          repoScope: [target.id],
          columnKey: 'ready',
          tags: ['library-upgrade'],
          body: '已确认新版本可用，请升级 ' + version + ' 并执行模块验证。',
        })
      save(core, project, 'library:' + m.id, version)
    })
  }
  return { version, consumers: affected.map((m) => m.name) }
}
async function testConsumers(core: Core, m: SystemModule) {
  const name = json(m.path, 'package.json').name
  invariant(
    m.role === 'shared-lib' && typeof name === 'string' && /^(?:@[\w-]+\/)?[a-zA-Z0-9][\w.-]*$/.test(name),
    'validation',
    '请选择 npm 公共库模块',
  )
  const consumers = edgesFor(core, m.projectId).filter((e) => e.to === m.id && e.kind === 'lib-dependency')
  invariant(consumers.length, 'validation', '请先确认组件库依赖拓扑')
  const reports = []
  for (const e of consumers) {
    const c = moduleOf(core, m.projectId, e.from)
    const p = approvedProfile(core, c)
    invariant(p?.verify.L1.length, 'conflict', c.name + ' 缺少已试运行的 L1 检查')
    const temp = mkdtempSync(join(tmpdir(), 'zk-consumer-'))
    try {
      const dst = join(temp, 'app')
      cpSync(c.path, dst, {
        recursive: true,
        filter: (path) => !['.git', '.zephyr', 'node_modules'].includes(path.split(/[\\/]/).at(-1)!),
      })
      const mods = join(dst, 'node_modules')
      mkdirSync(mods)
      const link = (src: string, dir: string, prefix = '') => {
        if (!existsSync(src)) return
        for (const n of readdirSync(src)) {
          if (prefix + n === name) continue
          if (!prefix && name.startsWith(n + '/')) {
            mkdirSync(join(dir, n))
            link(join(src, n), join(dir, n), n + '/')
            continue
          }
          symlinkSync(join(src, n), join(dir, n), process.platform === 'win32' ? 'junction' : 'dir')
        }
      }
      link(join(c.path, 'node_modules'), mods)
      if (name.includes('/')) mkdirSync(join(mods, name.split('/')[0]!), { recursive: true })
      symlinkSync(m.path, join(mods, name), 'junction')
      for (const cmd of p.verify.L1) {
        const result = await command(dst, cmd[0]!, cmd.slice(1), 180, new AbortController().signal)
        invariant(result.exitCode === 0, 'conflict', c.name + ' 试用本地组件库失败 ' + result.fragment)
        reports.push({ module: c.name, command: result.command, duration: result.duration })
      }
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
  return reports
}
async function propose(core: Core, m: SystemModule, card: Card, graph?: Edge[]) {
  const template = detect(m)
  const modules = core.system.modules(m.projectId)
  const prompt = graph
    ? [
        '只读分析当前模块的动态接口拼接、服务名、事件与组件引用。只输出有代码证据且尚未记录的调用关系 JSON 数组。每项为 {from:当前模块 ID,to:目标模块 ID,kind:关系类型,detail:依据,locations:[相对文件路径和行号]}。未发现则返回 []。禁止执行命令。',
        wrapUntrustedData(
          'module-map',
          JSON.stringify({
            current: m.id,
            kinds,
            modules: modules.map(({ id, name, role, subPath }) => ({ id, name, role, subPath })),
            existing: graph.filter((e) => e.from === m.id),
          }),
        ),
      ].join('\n')
    : [
        '只读分析该模块的构建文件与 README。补全技术栈档案。仅输出 JSON，字段结构与参考一致，命令为程序名和参数组成的数组。不要运行命令。启动端口使用 {port}。',
        wrapUntrustedData('stack-template', JSON.stringify(template)),
      ].join('\n')
  const response = await core.workflow.launchWorker(
    card.id,
    prompt,
    { ...(m.adapter ? { adapterType: m.adapter } : {}), ...(m.model ? { model: m.model } : {}) },
    { id: randomUUID(), role: 'master', readOnly: true, cwd: m.path },
    120000,
  )
  invariant(response.exitCode === 0, 'conflict', '只读识别未成功')
  const parsed = JSON.parse(response.summary.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, ''))
  if (!graph) return validate(parsed)
  const edges = validateEdges(modules, parsed)
  invariant(
    edges.every((e) => e.from === m.id && e.locations?.length),
    'validation',
    '仅接收本模块提供调用证据的新关系',
  )
  return validateEdges(modules, [...graph, ...edges])
}
function state(core: Core, project: string) {
  const modules = core.system.modules(project)
  return {
    active: [...registry(core)].filter(([, v]) => v.project === project).map(([k]) => k),
    kinds,
    config: config(core, project),
    edges: edgesFor(core, project),
    suggestions: get<Edge[]>(core, project, 'suggestions', []),
    report: get(core, project, 'report', null),
    modules: modules.map((m) => {
      const adopted = trialFor(core, m),
        tested = trialFor(core, m, 'trial')
      let stale = false
      try {
        approvedProfile(core, m)
      } catch {
        stale = true
      }
      return {
        id: m.id,
        adopted,
        tested,
        stale,
        revision: revision(m.path, m.devBranch),
        snapshot: previous(core, m),
        versions: history(core, m),
        clients: clients(core, m).map((c) => c.id),
        bindings: pins(core, m),
        changes: get(core, project, 'diff:' + m.id, null),
      }
    }),
  }
}
export async function integrationAction(core: Core, projectId: string, action: string, input: Record<string, unknown>) {
  const project = projectId
  const card = () => {
    const item = core.repository.getCard(String(input.cardId))
    invariant(item && item.projectId === project && item.archivedAt === null, 'not_found', '项目内未找到这张卡片')
    return item
  }
  if (action === 'state') return state(core, project)
  if (action === 'cancel') {
    const run = registry(core).get(String(input.runId))
    invariant(run?.project === project, 'not_found', '没有正在执行的联调')
    run.controller.abort(new Error('已取消联调或档案试运行'))
    await run.done
    return { cancelled: true }
  }
  const modules = core.system.modules(project)
  if (action === 'config') {
    const cfg = checkedConfig(core, project, input.config, input.testOnly === true)
    save(core, project, 'config', cfg)
    return cfg
  }
  if (action === 'run') return core.system.integrate(card(), input.mode as Mode | undefined)
  if (action === 'discover') return discover(modules, profiles(core, project))
  if (action === 'topology') {
    const edges = validateEdges(modules, input.edges as Edge[])
    artifact(core.system.directory(project), 'topology.json', edges)
    save(core, project, 'edges', edges)
    save(core, project, 'suggestions', [])
    return edges
  }
  const m = moduleOf(core, project, input.moduleId)
  if (action === 'impact') return impact(core, project, m.id)
  if (action === 'history') {
    const before = versioned(core, m, input.revision)
    const after = input.to ? versioned(core, m, input.to) : previous(core, m)
    invariant(after, 'not_found', '请先建立基线')
    return { before, after, changes: diff(before, after) }
  }
  if (action === 'bindMobile') {
    const client = clients(core, m).find((c) => c.id === input.clientId)
    const version = input.version
    invariant(
      client && typeof version === 'string' && /^\d+(?:\.\d+){0,3}(?:[-+][\w.-]+)?$/.test(version),
      'validation',
      '请选择受影响的移动端和有效版本号',
    )
    const snap = versioned(core, m, input.revision)
    const versions = pins(core, m)
    invariant(
      !versions.some((v) => v.clientId === client.id && v.version === version),
      'conflict',
      '该客户端版本已绑定快照，请勿覆盖',
    )
    const binding = { clientId: client.id, version, revision: snap.revision, hash: snap.hash }
    artifact(core.system.directory(project), 'clients/' + client.id + '/' + m.id + '/' + version + '.json', binding)
    save(core, project, 'clients:' + m.id, [...versions, binding])
    return binding
  }
  if (action === 'detect') return detect(m)
  if (action === 'propose') return propose(core, m, card())
  if (action === 'enrich') return propose(core, m, card(), validateEdges(modules, input.edges as Edge[]))
  if (action === 'trial') {
    const profile = validate(input.profile)
    const test = await managed(core, project, 'trial:' + m.id, (signal) => trial(m.path, profile, signal))
    save(core, project, 'trial:' + m.id, test)
    return test
  }
  if (action === 'adopt') {
    const test = trialFor(core, m, 'trial')
    invariant(
      test?.passed && test.fingerprint === input.fingerprint && test.fingerprint === fingerprint(m.path, test.profile),
      'conflict',
      '确认的档案必须和成功试运行的版本一致',
    )
    artifact(m.path, '.zephyr/profile/stack.json', test.profile)
    save(core, project, 'adopted:' + m.id, test)
    return test
  }
  if (action === 'baseline') {
    invariant(!previous(core, m), 'conflict', '已建立基线，后续仅在合并后更新')
    invariant(revision(m.path), 'validation', '需要已提交的 Git 仓库')
    const projectInfo = core.repository.getProject(project)
    const repo = core.system.repos(project).find((r) => r.id === m.repoId)
    invariant(repo && projectInfo, 'not_found', '未找到对应仓库')
    const projectView = { ...projectInfo, path: repo.path, devBranch: repo.devBranch }
    const pool = core.workflow.collaboration.pool
    const dir = pool.detached(projectView, m.devBranch ?? 'HEAD')
    try {
      const root = moduleRoot(m, dir)
      const profile = trialFor(core, m)?.profile
      invariant(
        existsSync(root) && extract(m, root, head(dir), profile).hash === extract(m, m.path, head(dir), profile).hash,
        'conflict',
        '当前契约尚未提交到开发分支',
      )
      persist(core, m, root)
    } finally {
      pool.freeDetached(projectView, dir)
    }
    const snap = previous(core, m)
    invariant(snap, 'validation', '未找到可提取的契约，请配置 JSON 文件')
    return snap
  }
  if (action === 'compare' || action === 'exception') {
    const target = input.cardId ? card() : null
    const projectInfo = target ? core.repository.projectForCard(target) : null
    if (target) invariant(target.repoScope?.includes(m.id), 'validation', '卡片不包含所选模块')
    const branch = target && core.workflow.collaboration.store.state(target.id)?.branch
    const pool = core.workflow.collaboration.pool
    const tmp = branch && projectInfo ? pool.detached(projectInfo, branch) : null
    try {
      const delta = compare(core, m, tmp ? moduleRoot(m, tmp) : m.path, trialFor(core, m)?.profile)
      if (action === 'compare') return delta
      invariant(
        target &&
          branch &&
          delta.before &&
          delta.before.hash === input.from &&
          delta.after.hash === input.to &&
          delta.changes.breaking.length &&
          input.confirmed === true,
        'conflict',
        '请先检查目标分支变更并确认当前版本兼容策略',
      )
      const minimumMobile = config(core, project).minimumMobile
      const errors = mobileErrors(core, m, delta.after, minimumMobile, true)
      invariant(!errors.length, 'conflict', errors.join('\n'))
      const approval = { cardId: target.id, from: delta.before.hash, to: delta.after.hash, minimumMobile }
      save(core, project, 'exception:' + m.id, approval)
      core.workflow.collaboration.store.record(target.id, 'contract-approval', approval)
      return approval
    } finally {
      if (tmp && projectInfo) pool.freeDetached(projectInfo, tmp)
    }
  }
  if (action === 'client') {
    const file = apiFile(m.path, trialFor(core, m)?.profile)
    invariant(file && existsSync(scoped(m.path, file)), 'validation', '提供方缺少 OpenAPI JSON')
    const result = client(json(m.path, file))
    invariant(Object.keys(result.mocks).length, 'validation', '没有可生成的 OpenAPI 操作')
    const caller = moduleOf(core, project, input.callerId)
    invariant(
      edgesFor(core, project).some((e) => e.from === caller.id && e.to === m.id && e.kind === 'http'),
      'validation',
      '请先确认调用关系',
    )
    const dir = '.zephyr/generated/' + m.id
    return {
      client: artifact(caller.path, dir + '/api.ts', result.client),
      mock: artifact(caller.path, dir + '/mock.json', result.mocks),
    }
  }
  if (action === 'library') return publishEvidence(core, m)
  if (action === 'consumers') return testConsumers(core, m)
  invariant(false, 'validation', '联调操作不存在')
}

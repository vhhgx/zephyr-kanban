import { afterEach, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createKanbanCore, git, head, type SystemModule } from '../src/index.js'
import { detect, scoped, trial, validate, type Stack } from '../src/application/integration-profiles.js'
import { diff, client, extract, discover, downstream, schedule } from '../src/application/integration-contracts.js'
import {
  integrationAction,
  runIntegration,
  approvedProfile,
  affectedModules,
  checkContracts,
  verifyModules,
  snapshotContracts,
  libraryReady,
  moduleOrder,
} from '../src/application/integration.js'

const remove: (() => void)[] = []
afterEach(() => {
  for (const fn of remove.splice(0).reverse()) fn()
})
function dir() {
  const path = mkdtempSync(join(tmpdir(), 'zk-int-'))
  remove.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}
function setup() {
  const path = dir()
  git(path, 'init', '-b', 'main')
  git(path, 'config', 'user.name', 'Tests')
  git(path, 'config', 'user.email', 'tests@example.com')
  writeFileSync(
    join(path, 'package.json'),
    JSON.stringify({ name: 'api', version: '1.0.0', scripts: { test: 'node -v' } }),
  )
  git(path, 'add', '.')
  git(path, 'commit', '-m', 'initial')
  const core = createKanbanCore(':memory:')
  remove.push(() => core.close())
  const project = core.projects.create({ name: 'System', path })
  const id = project.id
  const mod = core.system.modules(id)[0]!
  function add(name: string, role: SystemModule['role'] = 'frontend') {
    mkdirSync(join(path, name))
    const state = core.system.configure(id, 'saveModule', { name, repoId: mod.repoId, subPath: name, role })
    return state.modules.find((m) => m.name === name)!
  }
  const api = (action: string, args: Record<string, unknown> = {}): Promise<any> =>
    integrationAction(core, id, action, { moduleId: mod.id, ...args })
  const card = (modules = [mod.id]) =>
    core.cards.create({ type: 'integration', title: 'Smoke', projectId: id, repoScope: modules, columnKey: 'ready' })
  async function adopt(p: Partial<Stack>, m = mod) {
    const t = await api('trial', { moduleId: m.id, profile: { ...detect(m), ...p } })
    expect(t.passed, JSON.stringify(t.results)).toBe(true)
    return api('adopt', { moduleId: m.id, fingerprint: t.fingerprint })
  }
  return { path, mod, api, core, id, add, card, adopt }
}
const ok = ['node', '-v']
const cmd = (src: string) => ['node', '-e', src]
const script = cmd('require("node:http").createServer((q,r)=>r.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")')
const verify = { L1: [ok], L2: [], L3: [ok] }
it('detects native templates and capability gaps', () => {
  const table = [
    ['pom.xml', 'java-spring-boot'],
    ['build.gradle.kts', 'gradle'],
    ['go.mod', 'go'],
    ['pyproject.toml', 'python'],
    ['a.csproj', 'dotnet'],
    ['Cargo.toml', 'rust'],
    ['composer.json', 'php'],
    ['pubspec.yaml', 'flutter'],
    ['package.json', 'vue'],
    ['Example.xcodeproj', 'unknown'],
  ]
  for (const [file, stack] of table) {
    const path = dir()
    writeFileSync(
      join(path, file!),
      file === 'package.json'
        ? JSON.stringify({ dependencies: { vue: '3', vite: '5' }, scripts: { dev: 'vite' } })
        : 'spring-boot',
    )
    const p = detect({ path } as SystemModule)
    expect(p.stack).toBe(stack)
    expect(p.gaps).toContain('缺少契约文件')
  }
})
it('requires successful dry run and invalidates adoption on build changes', async () => {
  const { api, path, core, card, mod } = setup()
  const profile = await api('detect')
  expect(profile.stack).toBe('node')
  expect(await api('state')).toMatchObject({ edges: [], kinds: expect.arrayContaining(['http']) })
  const test = await api('trial', { profile })
  await expect(api('adopt', { fingerprint: 'fake' })).rejects.toThrow('试运行')
  await api('adopt', { fingerprint: test.fingerprint })
  expect(approvedProfile(core, mod)).toEqual(profile)
  expect(existsSync(join(path, '.zephyr/profile/stack.json'))).toBe(true)
  const target = card()
  expect(await verifyModules(core, target, path, 'L2')).toBe(null)
  const failed = await api('trial', { profile: { ...profile, verify: { ...verify, L1: [cmd('process.exit(1)')] } } })
  expect(failed.passed).toBe(false)
  await expect(api('adopt', { fingerprint: failed.fingerprint })).rejects.toThrow()
  writeFileSync(join(path, 'package.json'), '{}')
  expect(() => approvedProfile(core, mod)).toThrow('重新试运行')
  expect((await api('state')).modules[0].stale).toBe(true)
})
it('rejects unsafe profile paths, malformed commands and broken startup', async () => {
  const { path, mod, api } = setup()
  symlinkSync(path, join(path, 'loop'), 'junction')
  expect(() => scoped(path, 'loop/out')).toThrow()
  expect(() => scoped(path, '../out')).toThrow()
  const p = detect(mod)
  expect(() => validate({ ...p, start: ['npm && test'] })).toThrow()
  expect(() => validate({ ...p, version: '//evil' })).toThrow()
  await expect(api('trial', { profile: { ...p, contract: '../app' } })).rejects.toThrow()
  const result = await trial(path, { ...p, verify, start: cmd('process.exit(1)') }, new AbortController().signal)
  expect(result.passed).toBe(false)
  await expect(api('topology', { edges: [{ from: mod.id, to: mod.id, kind: 'http', detail: '' }] })).rejects.toThrow()
})
const schema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    name: { type: 'string' },
    active: { type: 'boolean' },
    tags: { type: 'array', items: { type: 'string' } },
    state: { type: 'string', enum: ['ready', 'pending'] },
  },
  required: ['id'],
}
const spec = {
  openapi: '3.0.0',
  paths: {
    '/orders': {
      get: {
        responses: { '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } } },
      },
    },
  },
  components: { schemas: { Order: schema } },
}
it('compares OpenAPI, records compatibility, notifies callers and writes generated types and mocks', async () => {
  const { path, core, id, api, mod, add, card } = setup()
  const other = add('client')
  writeFileSync(join(other.path, 'orders.ts'), 'fetch("/orders")')
  const file = join(path, 'openapi.json')
  const write = (v: unknown) => {
    writeFileSync(file, JSON.stringify(v))
    git(path, 'add', 'openapi.json')
    git(path, 'commit', '-m', 'update')
  }
  write(spec)
  const edges = await api('discover')
  expect(edges).toContainEqual({
    from: other.id,
    to: mod.id,
    kind: 'http',
    detail: 'orders.ts /orders',
    locations: ['orders.ts:1 /orders'],
  })
  await api('topology', { edges })
  expect(affectedModules(core, id, [mod.id])).toEqual([mod.id, other.id])
  expect(moduleOrder(core, id, [other.id, mod.id])).toEqual([mod.id, other.id])
  expect(client(spec).mocks['GET /orders']).toEqual({ id: 0, name: '', tags: [''], active: false, state: 'ready' })
  const files = await api('client', { callerId: other.id })
  expect(readFileSync(files.client, 'utf8')).toContain('GET /orders')
  expect(JSON.parse(readFileSync(files.mock, 'utf8'))['GET /orders'].id).toBe(0)
  const target = card()
  const snap = await api('baseline')
  expect(snap.revision).toBe(head(path))
  expect(checkContracts(core, target, path)).toBeNull()
  await expect(api('baseline')).rejects.toThrow()
  write({ ...spec, components: { schemas: { Order: { ...schema, required: ['id', 'name'] } } } })
  expect(checkContracts(core, target, path)).toContain('不兼容')
  expect((await api('compare')).changes.required).toContain('schema Order.name')
  write({
    ...spec,
    components: { schemas: { Order: { ...schema, properties: { ...schema.properties, extra: { type: 'string' } } } } },
  })
  expect(checkContracts(core, target, path)).toBeNull()
  snapshotContracts(core, target, path)
  const generated = core.repository.getBoard(id)?.cards.find((c) => c.tags.includes('contract-adaptation'))
  expect(generated).toMatchObject({ repoScope: [other.id], columnKey: 'ready' })
  write({ paths: {} })
  const changes = await api('compare')
  expect(changes.changes.removed).toContain('GET /orders')
  expect(changes.changes.breaking.length).toBeGreaterThan(0)
  await expect(api('exception', { cardId: target.id })).rejects.toThrow()
})
it('detects shared exports, database, RPC, events and host dependencies', () => {
  const { path, mod, add, core, api } = setup()
  const lib = add('library', 'shared-lib')
  const service = add('shipping', 'service')
  const remote = add('store', 'mf-remote')
  writeFileSync(
    join(lib.path, 'package.json'),
    JSON.stringify({ name: 'sdk', version: '1.0.0', exports: { '.': './index.ts' } }),
  )
  writeFileSync(join(lib.path, 'index.ts'), 'export function send(order: string): void {}')
  const a = extract(lib, lib.path, 'aaa')
  writeFileSync(join(lib.path, 'index.ts'), 'export function send(order: number): void {}')
  const b = extract(lib, lib.path, 'bbb')
  expect(diff(a, b).breaking).toContain('symbol send')
  expect(libraryReady(core, lib)).toBe(false)
  writeFileSync(join(service.path, 'service.proto'), 'service Shipment { rpc Get (ID) returns (Data) {} }')
  writeFileSync(join(service.path, 'service.java'), '@KafkaListener(topics="shipped")')
  writeFileSync(join(service.path, 'init.sql'), 'CREATE TABLE shipment (id INT, title VARCHAR(20));')
  expect(extract(service, service.path, 'aaa').fields).toMatchObject({
    'rpc Get': '(ID) returns (Data)',
    'table shipment.id': 'INT',
  })
  writeFileSync(join(path, 'package.json'), JSON.stringify({ dependencies: { sdk: '*' } }))
  writeFileSync(join(path, 'shipping.ts'), 'Shipment shipped shipment store')
  const edges = discover([{ ...mod, role: 'mf-host' }, service, remote, lib], {})
  expect(edges.filter((e) => e.from === mod.id).map((e) => e.kind)).toEqual(
    expect.arrayContaining(['rpc', 'database', 'message', 'lib-dependency', 'mf-mount']),
  )
  const cycle = [
    { from: 'a', to: 'b', kind: 'rpc' as const, detail: '' },
    { from: 'b', to: 'a', kind: 'rpc' as const, detail: '' },
  ]
  expect(downstream(cycle, ['a'])).toEqual(['a', 'b'])
  expect(() => schedule(cycle, ['a', 'b'])).toThrow('成环')
})
it('runs a local service on an isolated port, executes probes and always cleans up', async () => {
  const { api, core, card, adopt, path } = setup()
  const target = card()
  expect((await runIntegration(core, target)).status).toBe('waiting')
  const cfg = (await api('state')).config
  cfg.e2e = cmd('fetch(Object.values(JSON.parse(process.env.ZEPHYR_TEST_URLS))[0]).then(r=>{if(!r.ok)process.exit(1)})')
  cfg.seed = cmd('require("fs").writeFileSync("seeded",process.env.ZEPHYR_TEST_PREFIX)')
  await expect(api('config', { config: cfg })).rejects.toThrow()
  cfg.cleanup = cmd('require("fs").unlinkSync("seeded")')
  await api('config', { config: cfg })
  expect((await runIntegration(core, target)).status).toBe('waiting')
  await adopt({ verify, start: script })
  const r = await runIntegration(core, target)
  expect(r.status, r.message).toBe('passed')
  expect(existsSync(join(path, 'seeded'))).toBe(false)
  cfg.e2e = cmd('process.exit(1)')
  await api('config', { config: cfg })
  expect((await runIntegration(core, target)).status).toBe('failed')
  expect(existsSync(join(path, 'seeded'))).toBe(false)
  expect((await api('state')).report.cardId).toBe(target.id)
})
it('gates remote and hybrid tests on deployment versions and matching shared dependencies', async () => {
  const { api, core, mod, path, add, card, adopt } = setup()
  const service = add('web', 'mf-host')
  const target = card(),
    hybrid = card([service.id])
  let version = 'old'
  const server = createServer((_q, r) => r.end(JSON.stringify({ commit: version })))
  server.listen(0, '127.0.0.1')
  remove.push(() => server.close())
  await once(server, 'listening')
  const address = server.address()
  if (typeof address !== 'object' || !address) throw Error()
  const cfg = (await api('state')).config
  cfg.mode = 'remote'
  cfg.e2e = ok
  cfg.targets[mod.id] = { base: 'https://prod.example.org', version: '/version', confirmed: '' }
  await expect(api('config', { config: cfg, testOnly: true })).rejects.toThrow('测试环境')
  cfg.targets[mod.id].base = 'http://127.0.0.1:' + address.port
  await expect(api('config', { config: cfg })).rejects.toThrow('确认')
  await api('config', { config: cfg, testOnly: true })
  expect((await runIntegration(core, target)).status).toBe('waiting')
  version = head(path)
  expect((await runIntegration(core, target)).status).toBe('passed')
  cfg.tagged = true
  cfg.shared = { vue: '3' }
  await api('topology', { edges: [{ from: service.id, to: mod.id, kind: 'http', detail: 'orders' }] })
  await api('config', { config: cfg, testOnly: true })
  expect(await verifyModules(core, hybrid, path, 'L1')).toContain('共享依赖')
  writeFileSync(join(service.path, 'package.json'), JSON.stringify({ dependencies: { vue: '3' } }))
  await adopt({ verify, start: script }, service)
  const report = await runIntegration(core, hybrid, undefined, 'hybrid')
  expect(report.status, report.message).toBe('passed')
})

it('protects the very first merge and binds approved exceptions to a concrete contract hash', async () => {
  const { path, core, card, api } = setup()
  const target = card()
  const file = join(path, 'openapi.json')
  writeFileSync(file, JSON.stringify(spec))
  git(path, 'add', 'openapi.json')
  git(path, 'commit', '-m', 'initial contract')
  git(path, 'switch', '-c', 'change-api')
  writeFileSync(file, '{"paths":{}}')
  git(path, 'commit', '-am', 'breaking')
  core.workflow.collaboration.store.put(target.id, {
    phase: 'merging',
    since: Date.now(),
    target: 'main',
    branch: 'change-api',
  })
  expect(checkContracts(core, target, path)).toContain('不兼容')
  const changes = await api('compare', { cardId: target.id })
  await api('exception', { cardId: target.id, from: changes.before.hash, to: changes.after.hash, confirmed: true })
  expect(checkContracts(core, target, path)).toBeNull()
  writeFileSync(file, '{"paths":{"/users":{"get":{}}}}')
  expect(checkContracts(core, target, path)).toContain('不兼容')
})
it('links a local component library in an isolated copy, checks consumers and enforces the major version', async () => {
  const { add, api, adopt, card, core, path } = setup()
  const lib = add('lib', 'shared-lib')
  const app = add('dashboard')
  writeFileSync(join(lib.path, 'package.json'), JSON.stringify({ name: '@org/lib', version: '1.0.0' }))
  const entry = join(lib.path, 'index.js')
  writeFileSync(entry, 'export function get(){}')
  git(path, 'add', 'lib')
  git(path, 'commit', '-m', 'library')
  await api('baseline', { moduleId: lib.id })
  const c = card([lib.id])
  writeFileSync(entry, 'export function put(){}')
  expect(checkContracts(core, c, path)).toContain('主版本号')
  await api('topology', { edges: [{ kind: 'lib-dependency', from: app.id, to: lib.id, detail: 'SDK' }] })
  await expect(api('consumers', { moduleId: lib.id })).rejects.toThrow('L1')
  const check = cmd(
    'if(process.cwd().includes("zk-consumer-")&&!require("fs").existsSync("node_modules/@org/lib/index.js"))process.exit(1)',
  )
  await adopt({ verify: { L1: [check], L2: [], L3: [] } }, app)
  expect(await api('consumers', { moduleId: lib.id })).toHaveLength(1)
  expect(existsSync(join(app.path, 'node_modules'))).toBe(false)
})
it('requests profile suggestions in a read-only session without adopting or executing them', async () => {
  const { core, api, mod, card, add } = setup()
  const other = add('backend', 'service')
  const suggested = [{ from: mod.id, to: other.id, kind: 'http', detail: '动态引用', locations: ['client.ts:10'] }]
  const m = detect(mod)
  core.workflow.registerAdapter({
    type: 'test-cli',
    permissionModes: ['read-only'],
    defaultPermissionMode: 'read-only',
    async run(task, cwd) {
      expect(task.permissionMode).toBe('read-only')
      expect(cwd).toBe(mod.path)
      return {
        sessionId: 'test',
        completed: Promise.resolve({
          exitCode: 0,
          summary: JSON.stringify(task.instruction.includes('调用关系') ? suggested : m),
          tokenEstimated: false,
          inputTokens: 1,
          outputTokens: 1,
        }),
      }
    },
    async resume() {
      throw Error()
    },
    async stop() {},
  })
  core.system.configure(mod.projectId, 'saveModule', { ...mod, adapter: 'test-cli' })
  const target = card()
  expect(await api('propose', { cardId: target.id })).toEqual(m)
  expect(await api('enrich', { cardId: target.id, edges: [] })).toEqual(suggested)
  expect((await api('state')).edges).toEqual([])
  expect(approvedProfile(core, mod)).toBeUndefined()
})

it('requires a meaningful HTTP contract on tagged contract cards and respects module scope', () => {
  const { core, id, add, path } = setup()
  const mod = add('provider', 'backend')
  const card = core.cards.create({
    projectId: id,
    type: 'contract',
    title: 'Define orders',
    tags: ['http'],
    repoScope: [mod.id],
    columnKey: 'ready',
  })
  expect(checkContracts(core, card, path)).toContain('provider/openapi.json')
  writeFileSync(join(mod.path, 'openapi.json'), JSON.stringify({ paths: {} }))
  expect(checkContracts(core, card, path)).toContain('OpenAPI')
  writeFileSync(join(mod.path, 'openapi.json'), JSON.stringify(spec))
  expect(checkContracts(core, card, path)).toBeNull()
})

it('pins compatible API snapshots to specific supported client versions and surfaces transitive call sites', async () => {
  const { mod, core, api, add, path, id, card } = setup()
  const app = add('android', 'mobile'),
    gateway = add('edge', 'gateway')
  const file = join(path, 'openapi.json')
  const write = (value: unknown) => {
    writeFileSync(file, JSON.stringify(value))
    git(path, 'add', 'openapi.json')
    git(path, 'commit', '-m', 'contract')
  }
  write(spec)
  await api('topology', {
    edges: [
      { from: gateway.id, to: mod.id, kind: 'gateway-route', detail: 'config.yml:12' },
      { from: app.id, to: gateway.id, kind: 'http', detail: 'orders.ts', locations: ['orders.ts:2', 'orders.ts:9'] },
    ],
  })
  expect(await api('impact')).toEqual([
    { id: gateway.id, depth: 1, locations: ['config.yml:12'], owners: [] },
    { id: app.id, depth: 2, locations: ['orders.ts:2', 'orders.ts:9'], owners: [] },
  ])
  expect(moduleOrder(core, id, [app.id, gateway.id, mod.id])).toEqual([mod.id, gateway.id, app.id])
  const snap = await api('baseline')
  const binding = { clientId: app.id, version: '1.0.0', revision: snap.revision }
  await api('bindMobile', binding)
  await expect(api('bindMobile', binding)).rejects.toThrow('已绑定')
  const target = card()
  const cfg = (await api('state')).config
  cfg.minimumMobile = '1.0.0'
  await api('config', { config: cfg })
  write({ ...spec, paths: { ...spec.paths, '/other': { post: {} } } })
  expect(checkContracts(core, target, path)).toBeNull()
  snapshotContracts(core, target, path)
  const history = await api('history', { revision: snap.revision, to: head(path) })
  expect(history.changes.added).toContain('POST /other')
  expect((await api('state')).modules[0].versions).toHaveLength(2)
  write({ paths: {} })
  expect(checkContracts(core, target, path)).toContain('android 1.0.0')
  cfg.minimumMobile = '2.0.0'
  await api('config', { config: cfg })
  expect(checkContracts(core, target, path)).toContain('2.0.0 对应的契约快照')
})
it('supports cancelling a card in flight and reaps server and test processes', async () => {
  const { card, core, api, adopt, path } = setup()
  const target = card()
  await adopt({ verify, start: script })
  const config = (await api('state')).config
  config.e2e = cmd(
    'require("fs").writeFileSync("runner",JSON.stringify([process.pid,Object.values(JSON.parse(process.env.ZEPHYR_TEST_URLS))[0]]));setInterval(()=>{},1000)',
  )
  config.cleanup = cmd('require("fs").writeFileSync("cleanup","ok")')
  await api('config', { config })
  const pending = runIntegration(core, target)
  const file = join(path, 'runner')
  for (let i = 0; i < 150 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 20))
  expect((await api('state')).active).toContain(target.id)
  await expect(runIntegration(core, target)).rejects.toThrow('正在进行')
  await api('cancel', { runId: target.id })
  expect((await pending).message).toContain('取消')
  const [pid, url] = JSON.parse(readFileSync(file, 'utf8'))
  expect(() => process.kill(pid, 0)).toThrow()
  await expect(fetch(url)).rejects.toThrow()
  expect(readFileSync(join(path, 'cleanup'), 'utf8')).toBe('ok')
  expect((await api('state')).active).toEqual([])
  await expect(api('cancel', { runId: target.id })).rejects.toThrow('没有正在执行')
})

it('propagates impact through mixed message and request relationships and deploys consumers first', () => {
  const edges = [
    { from: 'checkout', to: 'orders', kind: 'message' as const, detail: 'created' },
    { from: 'admin', to: 'orders', kind: 'http' as const, detail: 'stats' },
  ]
  expect(downstream(edges, ['checkout'])).toEqual(['checkout', 'orders', 'admin'])
  expect(downstream(edges, ['orders'])).toEqual(['orders', 'admin'])
  expect(schedule(edges, ['checkout', 'orders', 'admin'])[0]).toBe('orders')
})

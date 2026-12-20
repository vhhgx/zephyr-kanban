import { recordTestTrial } from './trial-helpers.js'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createKanbanCore, git, head, type AgentAdapter, type Card } from '../src/index.js'

const initialSpec = JSON.stringify({ openapi: '3.0.3', info: { title: 'Service', version: '1.0.0' }, paths: {} })
const updatedSpec = JSON.stringify({
  openapi: '3.0.3',
  info: { title: 'Service', version: '1.1.0' },
  paths: {
    '/state': {
      get: {
        operationId: 'readState',
        responses: {
          '200': {
            description: 'Current state',
            content: { 'text/plain': { schema: { type: 'string', example: 'backend' } } },
          },
        },
      },
    },
  },
})
const cleanup: Array<() => void> = []
afterEach(() => {
  for (const close of cleanup.splice(0)) close()
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'zk-system-plan-'))
  const core = createKanbanCore(join(root, 'kanban.db'), { defaultAdapter: 'agent-backend' })
  cleanup.push(() => {
    core.close()
    rmSync(root, { recursive: true, force: true })
  })
  const { system, workflow, repository, cards } = core
  const store = workflow.collaboration.store
  function init(name: string, branch: string) {
    const path = join(root, name)
    git(root, 'init', '-b', branch, path)
    git(path, 'config', 'user.name', 'Test')
    git(path, 'config', 'user.email', 'test@example.com')
    writeFileSync(join(path, 'state.txt'), 'initial')
    writeFileSync(join(path, 'openapi.json'), initialSpec)
    writeFileSync(
      join(path, 'server.cjs'),
      `
    const http = require('node:http')
    const fs = require('node:fs')
    http.createServer((_,res)=>res.end(fs.readFileSync('state.txt'))).listen(Number(process.env.PORT),'127.0.0.1')
   `,
    )
    git(path, 'add', '.')
    git(path, 'commit', '-m', 'initial')
    return path
  }
  const backend = init('backend', 'main')
  const frontend = init('frontend', 'next')
  const projectId = core.projects.create({ name: 'backend', path: backend }).id
  system.configure(projectId, 'saveRepo', { name: 'frontend', path: frontend, devBranch: 'next' })
  const modules = system.modules(projectId)
  const scopes = modules.map((m) => m.id)
  const calls: Array<{ id: string; role: string; cwd: string; mode?: string }> = []
  for (const module of modules) {
    const role = module.path === backend ? 'backend' : 'frontend'
    const type = 'agent-' + role
    system.configure(projectId, 'saveModule', { ...module, role, adapter: type })
    const adapter: AgentAdapter = {
      type,
      permissionModes: ['read-only', 'workspace-write'],
      defaultPermissionMode: 'workspace-write',
      silentModes: { review: 'read-only', write: 'workspace-write' },
      async run(task, cwd) {
        calls.push({ id: task.cardId, role, cwd, ...(task.permissionMode ? { mode: task.permissionMode } : {}) })
        if (task.type === 'contract') writeFileSync(join(cwd, 'openapi.json'), updatedSpec)
        else if (task.type === 'task') writeFileSync(join(cwd, 'state.txt'), role)

        return {
          sessionId: 'session-' + calls.length,
          completed: Promise.resolve({
            summary: '<<<HANDOFF>>>{"summary":"ok","contract":{},"deviations":[],"remaining":[]}<<<END_HANDOFF>>>',
            exitCode: 0,
            inputTokens: 0,
            outputTokens: 0,
            tokenEstimated: false,
          }),
        }
      },
      resume: (_id, ...args) => adapter.run(...args),
      async stop() {},
    }
    workflow.registerAdapter(adapter)
  }
  const get = (id: string) => repository.getCard(id)!
  const state = (card: Card) => store.state(card.id)
  const acceptance = (card: Card) => repository.findCardsBySource(card.id, 'acceptance')[0]
  const feature = cards.create({ type: 'feature', title: 'Cross repo', columnKey: 'ready', projectId })
  const split = () => {
    const plan = system.split(projectId, { featureId: feature.id }, scopes)
    const items = plan.cardIds.map(get)
    const contract = items.find((card) => card.type === 'contract')!
    const tasks = items.filter((card) => card.type === 'task')
    const integration = items.find((card) => card.type === 'integration')!
    store.record(contract.id, 'targets', ['openapi.json'])
    for (const task of tasks) store.record(task.id, 'targets', ['state.txt'])
    return { plan, contract, tasks, integration }
  }
  const start = async () => {
    await system.action(projectId, 'start', { cardId: feature.id })
    await workflow.waitForIdle()
  }
  const approve = async (card: Card) => {
    expect(acceptance(card)?.columnKey, JSON.stringify(state(card))).toBe('test')
    if (!system.isContainer(card)) await recordTestTrial(workflow, acceptance(card)!.id)
    workflow.approve(acceptance(card)!.id, 'pass-' + card.id)
    await workflow.waitForIdle()
  }
  const move = (card: Card, toColumnKey: 'dev' | 'test' | 'release' | 'done') =>
    workflow.move(card.id, { toColumnKey, requestId: card.id + '-' + toColumnKey })
  const profiles = async (fail = false) => {
    for (const moduleId of scopes) {
      const profile = {
        stack: 'node',
        buildTool: 'node',
        health: '/',
        version: '',
        contract: '',
        dependencyFile: '',
        verify: { L1: [], L2: [['node', '--check', 'server.cjs']], L3: [] },
        start: ['node', 'server.cjs'],
        envRequirements: [],
        conventions: [],
        gaps: [],
      }
      const trial = (await system.action(projectId, 'integration.trial', { moduleId, profile })) as {
        passed: boolean
        fingerprint: string
      }
      expect(trial.passed, JSON.stringify(trial)).toBe(true)
      await system.action(projectId, 'integration.adopt', { moduleId, fingerprint: trial.fingerprint })
    }
    // Consult both dynamically allocated loopback services and check they serve the merged revisions.
    const e2e = `
     const urls = Object.values(JSON.parse(process.env.ZEPHYR_TEST_URLS))
     Promise.all(urls.map(url=>fetch(url).then(r=>r.text())))
       .then(results=>require('node:assert/strict').deepEqual(results.sort(),['backend','frontend']))
       .catch(()=>process.exit(1))
   `
    await system.action(projectId, 'integration.config', {
      config: {
        mode: 'local',
        targets: {},
        shared: {},
        minimumMobile: '',
        tagged: false,
        seed: [],
        cleanup: [],
        runner: '',
        e2e: ['node', '-e', fail ? 'process.exit(1)' : e2e],
      },
    })
  }
  return {
    core,
    projectId,
    backend,
    frontend,
    workflow,
    system,
    store,
    get,
    state,
    acceptance,
    cards,
    feature,
    scopes,
    calls,
    split,
    start,
    approve,
    move,
    profiles,
  }
}

it.each(['project', 'version'])(
  'H21 routes work to separate repositories, integrates and releases the whole %s',
  async (batchType) => {
    const {
      backend,
      frontend,
      projectId,
      workflow,
      system,
      store,
      get,
      state,
      feature,
      calls,
      split,
      start,
      approve,
      move,
      profiles,
      acceptance,
      cards,
    } = fixture()
    const version = batchType === 'version' ? cards.create({ projectId, type: 'version', title: '3.1.0' }) : null
    if (version) cards.update(feature.id, { versionCardId: version.id })
    const release = (key: string) =>
      version ? workflow.releaseVersion(version.id, key) : workflow.releaseProject(projectId, key)
    await profiles()
    const { plan, contract, tasks, integration } = split()
    expect(tasks).toHaveLength(2)
    expect(contract.tags).toContain('http')
    for (const card of [contract, ...tasks, integration]) expect(card.versionCardId).toBe(version?.id ?? null)
    for (const task of [contract, ...tasks]) {
      expect(task.parentCardId).toBeNull()
      expect(task.sourceCardId).toBe(feature.id)
      expect(task.repoScope).toHaveLength(1)
    }
    await start()
    expect(calls.map((call) => call.id)).toEqual([contract.id])
    expect(state(contract)?.phase, state(contract)?.note).toBe('in_acceptance')
    expect(git(backend, 'show', 'main:openapi.json')).toBe(initialSpec)
    for (const task of tasks) expect(state(task)?.phase).toBe('waiting')
    expect(get(integration.id).columnKey).toBe('ready')
    await approve(contract)
    expect(git(backend, 'show', 'main:openapi.json')).toBe(updatedSpec)
    expect(git(frontend, 'show', 'next:openapi.json')).toBe(initialSpec)
    for (const task of tasks) {
      const role = system.route(task)!.role
      const path = role === 'backend' ? backend : frontend
      const runs = calls.filter((call) => call.id === task.id)
      expect(runs).toHaveLength(1)
      expect(runs[0]).toMatchObject({ role, mode: 'workspace-write' })
      expect(runs[0]!.cwd.startsWith(join(path, '.zephyr', 'worktrees'))).toBe(true)
      expect(state(task)?.phase, state(task)?.note).toBe('in_acceptance')
      expect(store.latest(task.id, 'module-verification')).toMatchObject({
        level: 'L2',
        exitCode: 0,
        moduleId: task.repoScope![0],
      })
    }
    await approve(tasks[0]!)
    expect(get(integration.id).columnKey).toBe('ready')
    expect(() => release('partial')).toThrow()
    await approve(tasks[1]!)
    expect(git(backend, 'show', 'main:state.txt')).toBe('backend')
    expect(git(frontend, 'show', 'next:state.txt')).toBe('frontend')
    expect(store.latest(integration.id, 'integration')).toMatchObject({ status: 'passed' })
    expect(state(integration)?.phase, state(integration)?.note).toBe('merged')
    expect(get(integration.id).columnKey).toBe('release')
    expect(system.planReady(plan)).toBe(true)
    expect(calls).toHaveLength(3)
    expect(get(feature.id).gitBranch).toBeNull()
    expect(get(integration.id).gitBranch).toBeNull()
    expect(() => release('premature')).toThrow()
    if (get(feature.id).columnKey === 'dev') await move(feature, 'test')
    expect(acceptance(feature)?.columnKey).toBe('test')
    await approve(feature)
    const batch = release('release')
    expect(batch.map((c) => c.id).sort()).toEqual(
      [feature.id, ...plan.cardIds, ...(version ? [version.id] : [])].sort(),
    )
    for (const card of [feature, contract, ...tasks, integration]) expect(get(card.id).columnKey).toBe('done')
  },
  30000,
)

it('H21 rejects multi-repository writers and execution of unsplit containers', async () => {
  const { projectId, backend, frontend, cards, scopes, move, calls } = fixture()
  const first = head(backend),
    second = head(frontend)
  for (const type of ['task', 'contract', 'bug'] as const) {
    expect(() => cards.create({ projectId, type, title: 'invalid', columnKey: 'ready', repoScope: scopes })).toThrow()
  }
  const unsplit = cards.create({ projectId, type: 'feature', title: 'unsplit', columnKey: 'ready', repoScope: scopes })
  await expect(move(unsplit, 'dev')).rejects.toThrow()
  expect(calls).toHaveLength(0)
  expect([head(backend), head(frontend)]).toEqual([first, second])
})

it('F6 blocks premature transitions and release while a multi-repository contract awaits approval', async () => {
  const { workflow, projectId, split, start, feature, get, state, calls, move } = fixture()
  workflow.collaboration.config.save(projectId, undefined, { approval: 'always' })
  const { contract, integration } = split()
  await start()
  expect(state(contract)?.phase).toBe('awaiting_approval')
  await expect(move(feature, 'test')).rejects.toThrow()
  await expect(move(feature, 'release')).rejects.toThrow()
  await expect(move(integration, 'dev')).rejects.toThrow()
  expect(get(feature.id).columnKey).toBe('dev')
  expect(workflow.releaseProject(projectId, 'early')).toHaveLength(0)
  expect(calls).toHaveLength(0)
})

it('F6 blocks a single-repository parent with no state while its child awaits approval', async () => {
  const { workflow, projectId, feature, cards, get, state, calls, move } = fixture()
  workflow.collaboration.config.save(projectId, undefined, { approval: 'always' })
  const version = cards.create({ type: 'version', projectId, title: '2.5.0' })
  cards.update(feature.id, { versionCardId: version.id })
  const child = cards.create({
    projectId,
    type: 'task',
    title: 'Change state.txt',
    parentCardId: feature.id,
    columnKey: 'ready',
  })
  await move(feature, 'dev')
  await workflow.waitForIdle()
  expect(state(child)?.phase).toBe('awaiting_approval')
  expect(() => workflow.releaseVersion(version.id, 'early-version')).toThrow()
  expect(get(version.id).columnKey).toBe('release')
  await expect(move(feature, 'test')).rejects.toThrow()
  await expect(move(feature, 'release')).rejects.toThrow()
  expect(get(feature.id).columnKey).toBe('dev')
  expect(workflow.releaseProject(projectId, 'early')).toHaveLength(0)
  expect(calls).toHaveLength(0)
})

it('H21 keeps cross-repository conversations and manual workers read-only', async () => {
  const { workflow, calls, split, feature } = fixture()
  const { integration } = split()
  for (const card of [feature, integration]) {
    workflow.continue(card.id, 'conversation-' + card.id, {
      permissionMode: 'workspace-write',
      conversationOnly: true,
    })
    await workflow.waitForIdle()
    await workflow.launchWorker(
      card.id,
      'Review this plan',
      { permissionMode: 'workspace-write' },
      {
        id: 'review-' + card.id,
        role: 'worker',
      },
    )
    const executions = calls.filter((call) => call.id === card.id)
    expect(executions.map((call) => call.mode)).toEqual(['read-only', 'read-only'])
  }
})

it('blocks parent acceptance and release after an actual integration command failure', async () => {
  const {
    projectId,
    workflow,
    system,
    store,
    state,
    feature,
    split,
    start,
    approve,
    move,
    profiles,
    acceptance,
    get,
    backend,
  } = fixture()
  await profiles(true)
  const { plan, contract, tasks, integration } = split()
  await start()
  await approve(contract)
  for (const task of tasks) await approve(task)
  expect(store.latest(integration.id, 'integration')).toMatchObject({ status: 'failed' })
  expect(state(integration)?.phase).toBe('blocked')
  expect(system.planReady(plan)).toBe(false)
  await expect(move(feature, 'test')).rejects.toThrow()
  expect(acceptance(feature)).toBeUndefined()
  expect(() => workflow.releaseProject(projectId, 'blocked')).toThrow()
  const suggestion = { moduleId: tasks[0]!.repoScope![0], feedback: '修正接口字段映射' }
  const agent = vi.spyOn(workflow, 'launchWorker').mockResolvedValueOnce({
    summary: JSON.stringify(suggestion),
    executionId: 'attribution',
    sessionId: null,
    inputTokens: 1,
    outputTokens: 1,
    estimated: false,
    readFiles: 1,
    exitCode: 0,
  })
  expect(await system.action(projectId, 'attribute', { featureId: feature.id })).toEqual(suggestion)
  expect(agent.mock.calls[0]?.[3].readOnly).toBe(true)
  agent.mockRestore()
  const merged = head(backend)
  writeFileSync(join(backend, 'openapi.json'), JSON.stringify({ paths: {} }))
  git(backend, 'commit', '-am', 'later unrelated change')
  const config = (await system.action(projectId, 'integration.state')) as { config: Record<string, unknown> }
  const targets = Object.fromEntries(
    system
      .modules(projectId)
      .map((m) => [m.id, { base: 'http://127.0.0.1:9001', version: '', confirmed: head(m.path) }]),
  )
  await system.action(projectId, 'integration.config', { testOnly: true, config: { ...config.config, targets } })
  const waiting = await system.action(projectId, 'integrate', { cardId: integration.id, mode: 'remote' })
  expect(waiting).toMatchObject({ status: 'waiting', message: expect.stringContaining(merged) })
  const redo = (await system.action(projectId, 'rework', {
    featureId: feature.id,
    moduleId: tasks[0]!.repoScope![0],
    feedback: '修正接口字段映射',
  })) as Card
  expect(redo.columnKey).toBe('ready')
  expect(get(integration.id).columnKey).toBe('ready')
  expect(store.deps(integration.id)).toEqual(expect.arrayContaining([...tasks.map((t) => t.id), redo.id]))
  await expect(move(integration, 'dev')).rejects.toThrow()
  await expect(move(feature, 'test')).rejects.toThrow()
}, 30000)

it('separates message consumers used for validation from change tasks and release candidates', async () => {
  const { system, projectId, feature, get, scopes } = fixture()
  const [from, to] = scopes as [string, string]
  await system.action(projectId, 'integration.topology', {
    edges: [{ from, to, kind: 'message', detail: 'shipment.created' }],
  })
  const call = (id: string) => system.action(projectId, 'impact', { modules: [id] })
  expect(await call(from)).toEqual([from, to])
  expect(await call(to)).toEqual([to])
  expect(await system.action(projectId, 'integration.impact', { moduleId: from })).toMatchObject([
    { id: to, depth: 1, locations: ['shipment.created'] },
  ])
  const request = { featureId: feature.id, modules: [from], contract: false }
  await expect(system.action(projectId, 'split', { ...request, expectedImpact: [from] })).rejects.toThrow('影响范围')
  await expect(system.action(projectId, 'split', { ...request, providerId: to })).rejects.toThrow('提供方')
  await system.action(projectId, 'split', { ...request, expectedImpact: [from, to] })
  const plan = system.plan(feature)!
  expect(plan.modules).toEqual([from])
  expect(plan.affectedModules).toEqual([from, to])
  expect(plan.releaseOrder).toEqual([from])
  const items = plan.cardIds.map(get)
  expect(items.filter(c => c.type === 'task').map(c => c.repoScope)).toEqual([[from]])
  expect(items.find(c => c.type === 'integration')?.repoScope).toEqual([from, to])
})

it('allows a single writer to address multiple modules of the same repository', () => {
  const { core, system, projectId, backend, cards, scopes } = fixture()
  for (const name of ['orders', 'accounts']) {
    mkdirSync(join(backend, name))
    system.configure(projectId, 'saveModule', { repoId: projectId, name, subPath: name, role: 'backend' })
  }
  const repoScope = system.modules(projectId).filter(m => m.subPath !== '.').map(m => m.id)
  const task = cards.create({ projectId, type: 'task', title: 'Calculate balance', repoScope })
  expect(core.repository.spansRepositories(task)).toBe(false)
  expect(core.repository.projectForCard(task).path).toBe(backend)
  expect(core.repository.spansRepositories({ ...task, repoScope: scopes })).toBe(true)
})

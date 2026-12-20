import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { recordTestTrial } from './trial-helpers.js'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createKanbanCore,
  git,
  head,
  verify,
  snapshot,
  defaults,
  type Card,
  type AgentAdapter,
  type AgentTask,
} from '../src/index.js'
import { digest } from '../src/application/collaboration-config.js'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const remove of cleanup.splice(0)) remove()
})

const handoff = '<<<HANDOFF>>>{"summary":"ok","contract":{},"remaining":[],"deviations":[]}<<<END_HANDOFF>>>'
function fixture(
  write: (task: AgentTask, cwd: string) => string | Promise<string> = (task, cwd) => {
    const file = task.title.includes('a.ts') ? 'a.ts' : 'b.ts'
    writeFileSync(join(cwd, file), 'changed ' + file)
    return handoff
  },
) {
  const root = mkdtempSync(join(tmpdir(), 'zk-audit-'))
  const path = join(root, 'repo')
  git(root, 'init', '-b', 'main', path)
  git(path, 'config', 'user.email', 'tests@example.com')
  git(path, 'config', 'user.name', 'Tests')
  writeFileSync(join(path, 'a.ts'), 'initial')
  writeFileSync(join(path, 'b.ts'), 'initial')
  git(path, 'add', '.')
  git(path, 'commit', '-m', 'initial')
  const core = createKanbanCore(':memory:', { defaultAdapter: 'test-cli' })
  cleanup.push(() => {
    core.close()
    rmSync(root, { recursive: true, force: true })
  })
  const project = core.projects.create({ name: 'project', path })
  const projectId = project.id
  const engine = core.workflow.collaboration
  const store = engine.store
  const calls: string[] = []
  const adapter: AgentAdapter = {
    type: 'test-cli',
    permissionModes: ['read-only', 'workspace-write'],
    defaultPermissionMode: 'workspace-write',
    silentModes: { review: 'read-only', write: 'workspace-write' },
    async run(task, cwd) {
      calls.push(task.title)
      return {
        sessionId: 'test-' + calls.length,
        completed: Promise.resolve(write(task, cwd)).then((summary) => ({
          summary,
          exitCode: 0,
          inputTokens: 1,
          outputTokens: 1,
          tokenEstimated: false,
        })),
      }
    },
    resume: (_id, ...args) => adapter.run(...args),
    async stop() {},
  }
  core.workflow.registerAdapter(adapter)
  const task = (key: string, parent?: Card) =>
    core.cards.create({
      projectId,
      type: 'task',
      title: 'Change ' + key + '.ts',
      columnKey: 'ready',
      ...(parent ? { parentCardId: parent.id } : {}),
    })
  const feature = (name: string, doc?: Card) =>
    core.cards.create({
      projectId,
      type: 'feature',
      title: name,
      columnKey: 'ready',
      ...(doc ? { sourceCardId: doc.id } : {}),
    })
  const start = (card: Card, granularity: 'feature' | 'task' | 'document' = 'feature') =>
    core.workflow.move(card.id, {
      toColumnKey: 'dev',
      gitIsolation: 'worktree',
      gitGranularity: granularity,
      requestId: 'start:' + card.id,
    })
  const acceptance = (card: Card) => core.repository.findCardsBySource(card.id, 'acceptance')[0]
  const approve = async (card: Card, key: string) => {
    await recordTestTrial(core.workflow,acceptance(card)!.id)
    core.workflow.approve(acceptance(card)!.id, key)
    await core.workflow.waitForIdle()
  }
  const state = (card: Card) => store.state(card.id)
  const depends = (card: Card, on: Card) =>
    store.dependencies(card.id, {
      dependencies: [on.id],
      requestId: 'deps:' + card.id,
      expectedUpdatedAt: card.updatedAt,
    })
  return {
    root,
    path,
    projectId,
    core,
    engine,
    store,
    adapter,
    calls,
    task,
    feature,
    start,
    acceptance,
    approve,
    state,
    depends,
  }
}

it('F1 starts dependencies on the shared document branch and replaces stale approvals after rejection', async () => {
  let revision = 0
  const { path, core, engine, task, feature, start, acceptance, approve, state, depends } = fixture((task, cwd) => {
    const file = task.title.includes('a.ts') ? 'a.ts' : 'b.ts'
    if (file === 'b.ts') expect(git(cwd, 'show', 'HEAD:a.ts')).toBe('1')
    writeFileSync(join(cwd, file), String(++revision))
    return handoff
  })
  const doc = task('doc'),
    first = feature('one', doc),
    second = feature('two', doc)
  const a = task('a', first),
    b = task('b', second)
  depends(b, a)
  await start(first, 'document')
  await start(second, 'document')
  await core.workflow.waitForIdle()
  const old = state(first)?.head
  expect(state(first)?.phase).toBe('in_acceptance')
  expect(state(second)?.head).toBe(old)
  const merge = vi.spyOn(engine.pool.git, 'mergeBranch')
  await approve(first, 'old')
  core.workflow.reject(acceptance(second)!.id, 'reject', 'update b.ts')
  await core.workflow.waitForIdle()
  expect(state(first)?.approvedHead).toBeUndefined()
  expect(state(first)?.head).not.toBe(old)
  expect(state(first)?.head).toBe(state(second)?.head)
  expect(acceptance(first)?.columnKey).toBe('test')
  await approve(second, 'second')
  expect(merge).not.toHaveBeenCalled()
  await approve(first, 'new')
  expect(merge).toHaveBeenCalledTimes(1)
  for (const item of [first, second]) expect(core.repository.getCard(item.id)?.columnKey).toBe('release')
  for (const item of [a, b, first, second]) expect(state(item)?.phase).toBe('merged')
  expect(git(path, 'show', 'main:b.ts')).toBe('3')
})

it('F2 resumes L3 from a database checkpoint once without repeating development', async () => {
  const { root, core, engine, task, start, store, adapter, calls } = fixture()
  const card = task('a')
  const file = join(root, 'l3.db')
  const record = store.record.bind(store)
  vi.spyOn(store, 'record').mockImplementation((...args) => {
    if (args[1] === 'snapshot' && (args[2] as { level: string }).level === 'L3') {
      expect(store.state(card.id)?.phase).toBe('verified')
      store.db.prepare('VACUUM INTO ?').run(file)
    }
    return record(...args)
  })
  await start(card)
  await core.workflow.waitForIdle()
  const next = createKanbanCore(file, { defaultAdapter: 'test-cli' })
  try {
    next.workflow.registerAdapter(adapter)
    next.workflow.recover()
    next.workflow.recover()
    await next.workflow.waitForIdle()
    next.workflow.recover()
    await next.workflow.waitForIdle()
    expect(
      next.workflow.collaboration.store.state(card.id)?.phase,
      next.workflow.collaboration.store.state(card.id)?.note,
    ).toBe('in_acceptance')
    expect(next.repository.findCardsBySource(card.id, 'acceptance')).toHaveLength(1)
    expect(calls).toHaveLength(1)
  } finally {
    next.close()
  }
})

it('F3 schedules split tasks once after commit, preserving inherited and internal dependencies', async () => {
  const { core, store, task, feature, start, depends, state, calls, acceptance, approve } = fixture()
  const upstream = task('a')
  const parent = feature('parent')
  const source = task('old', parent)
  depends(source, upstream)
  await start(parent)
  await core.workflow.waitForIdle()
  expect(state(source)?.phase).toBe('waiting')
  const input = {
    requestId: 'split',
    expectedUpdatedAt: store.card(source.id).updatedAt,
    parts: ['a', 'b'].map((key) => ({
      key,
      title: 'Change ' + key + '.ts',
      body: '',
      files: [key + '.ts'],
      dependsOn: key === 'a' ? [] : ['a'],
      criteria: store.items(source).map((item) => ({ ...item, inheritedFrom: item.id })),
    })),
  }
  const { cards } = store.split(source.id, input)
  store.split(source.id, input)
  expect(core.repository.getCard(source.id)?.archivedAt).toBeTruthy()
  expect(store.deps(cards[0]!.id)).toContain(upstream.id)
  expect(store.deps(cards[1]!.id)).toContain(cards[0]!.id)
  for (const child of cards) expect(state(child)?.phase).toBe('waiting')
  await start(upstream)
  await core.workflow.waitForIdle()
  await approve(upstream, 'upstream')
  expect(calls).toEqual(['Change a.ts', 'Change a.ts', 'Change b.ts'])
  expect(acceptance(parent)).toBeDefined()
})

it('F4 keeps the union of declared targets and serializes writers touching the second file', async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  const { core, store, engine, projectId, feature, start, task, calls, acceptance } = fixture(async (task) => {
    if (task.title === 'primary') {
      entered.resolve()
      await release.promise
    }
    return handoff
  })
  const parent = feature('parent')
  const inputs = store.createTasks(
    parent,
    ['primary', 'other'].map((title, index) => ({
      title,
      body: '',
      files: index ? ['b.ts'] : ['a.ts'],
      criteria: store.items(parent),
    })),
    parent.id,
  )
  const merged = store.merge({
    requestId: 'merge',
    primaryId: inputs[0]!.id,
    cardIds: inputs.map((c) => c.id),
    expectedUpdatedAt: Object.fromEntries(inputs.map((c) => [c.id, c.updatedAt])),
  })
  expect(store.latest(merged.card.id, 'targets')).toEqual(['a.ts', 'b.ts'])
  engine.config.save(projectId, undefined, { mode: 'Solo' })
  const other = task('b')
  await start(parent)
  await entered.promise
  try {
    await start(other)
    await vi.waitFor(() => expect(store.state(other.id)?.note).toContain('等待工作区'))
    expect(calls).toEqual(['primary'])
  } finally {
    release.resolve()
  }
  await core.workflow.waitForIdle()
  expect(calls).toEqual(['primary', 'Change b.ts'])
  expect(acceptance(parent)).toBeDefined()
})

it.each([
  ['off', 'task'],
  ['off', 'feature'],
  ['auto', 'task'],
  ['auto', 'feature'],
] as const)(
  'F5 includes every task in the approved candidate and main with %s worktrees and %s granularity',
  async (worktree, granularity) => {
    const { path, core, engine, projectId, task, feature, start, approve, state } = fixture()
    const parent = feature('parent')
    const a = task('a', parent),
      b = task('b', parent)
    engine.config.save(projectId, undefined, { worktree })
    await start(parent, granularity)
    await core.workflow.waitForIdle()
    expect(state(parent)?.phase).toBe('in_acceptance')
    for (const file of ['a.ts', 'b.ts']) {
      expect(git(path, 'show', state(parent)!.head + ':' + file)).toBe('changed ' + file)
      expect(git(path, 'show', 'main:' + file)).toBe('initial')
    }
    await approve(parent, 'pass')
    for (const card of [parent, a, b]) expect(state(card)?.phase).toBe('merged')
    expect(core.workflow.releaseProject(projectId, 'release')).toHaveLength(1)
    for (const file of ['a.ts', 'b.ts']) expect(git(path, 'show', 'main:' + file)).toBe('changed ' + file)
  },
)

it('F7 records committed and dirty changes and never adopts an out-of-scope commit on retry', async () => {
  const { core, calls, path, task, start, store, state, engine, acceptance } = fixture((_task, cwd) => {
    writeFileSync(join(cwd, 'b.ts'), 'outside')
    git(cwd, 'commit', '-am', 'self-commit')
    writeFileSync(join(cwd, 'a.ts'), 'dirty')
    return handoff
  })
  const card = task('a')
  const original = head(path)
  await start(card)
  await core.workflow.waitForIdle()
  expect(state(card)).toMatchObject({ phase: 'blocked', writeBase: original })
  expect(store.latest(card.id, 'actual')).toMatchObject({ files: ['b.ts', 'a.ts'] })
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(calls).toHaveLength(1)
  expect(acceptance(card)).toBeUndefined()
  expect(git(path, 'show', 'main:b.ts')).toBe('initial')
})

it('F7 allows reanalysis after a stale location without dropping the approved write scope', async () => {
  let calls = 0
  const { core, task, start, state } = fixture(() =>
    ++calls === 1
      ? '<<<LOCATE_MISMATCH>>>{"target":"a.ts","actual":"unknown","reason":"moved"}<<<END_LOCATE_MISMATCH>>>'
      : handoff,
  )
  const card = task('a')
  await start(card)
  await core.workflow.waitForIdle()
  expect(state(card)?.phase).toBe('in_acceptance')
  expect(calls).toBe(2)
})

it('F8 runs the frozen script when a suffix is added after the snapshot', async () => {
  const { path } = fixture()
  const pkg = join(path, 'package.json')
  const original = 'node -v'
  writeFileSync(pkg, JSON.stringify({ scripts: { test: original } }))
  const before = snapshot(path)
  writeFileSync(pkg, JSON.stringify({ scripts: { test: original + ' && echo NEW_MARKER' } }))
  const report = vi.fn()
  expect(await verify(path, before, 'L3', [], [], defaults, new AbortController().signal, report)).toBeNull()
  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({ source: digest(original), fragment: expect.not.stringContaining('NEW_MARKER') }),
  )
})

it.each([false, true])(
  'F8 allows a replacement only when explicitly authorized (%s) and keeps both snapshots',
  async (allowValidationChanges) => {
    const changed = 'node -e "console.log(12345)"'
    const { core, engine, projectId, path, task, start, store, state } = fixture((_task, cwd) => {
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: changed } }))
      return handoff
    })
    writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { test: 'node -v' } }))
    engine.pool.git.commitAll(path, 'baseline')
    const card = task('a')
    core.cards.update(card.id, { acceptanceCriteria: '修改验证脚本' })
    store.record(card.id, 'targets', ['package.json'])
    engine.config.save(projectId, undefined, { allowValidationChanges, approval: 'never' })
    await start(card)
    await core.workflow.waitForIdle()
    expect(store.latest(card.id, 'snapshot')).toMatchObject({
      before: { scripts: { test: 'node -v' } },
      after: { scripts: { test: changed } },
      loss: ['test'],
    })
    if (allowValidationChanges) {
      expect(store.latest(card.id, 'verification')).toMatchObject({
        source: digest(changed),
        fragment: expect.stringContaining('12345'),
      })
      expect(state(card)?.phase).toBe('in_acceptance')
    } else {
      expect(store.latest(card.id, 'verification')).toBeUndefined()
      expect(state(card)?.note).toContain('V9')
    }
  },
)

it('F5 blocks a candidate missing a task commit even after renewed acceptance', async () => {
  const { core, task, feature, start, approve, path, state, acceptance, projectId } = fixture()
  const parent = feature('parent')
  const first = task('a', parent),
    second = task('b', parent)
  await start(parent, 'task')
  await core.workflow.waitForIdle()
  const branch = state(parent)!.branch!
  // Change the tip after the trial and approval checks, to exercise the
  // independent merge-time guard even for an already accepted candidate.
  const engine = core.workflow.collaboration
  const merge = engine.merge.bind(engine)
  vi.spyOn(engine,'merge').mockImplementationOnce((...args) => {
    git(path, 'update-ref', 'refs/heads/' + branch, head(path, 'main'), state(parent)!.head!)
    return merge(...args)
  })
  await approve(parent, 'stale')
  expect(acceptance(parent)?.columnKey).toBe('test')
  await approve(parent, 'renewed')
  expect(state(parent)).toMatchObject({ phase: 'blocked', reason: 'merge_conflict' })
  for (const item of [first, second]) expect(state(item)?.phase).not.toBe('merged')
  expect(() => core.workflow.releaseProject(projectId, 'invalid')).toThrow()
  expect(git(path, 'show', 'main:a.ts')).toBe('initial')
})

it('never reuses a worktree from another repository in the same project', async () => {
  const { core, engine, projectId, path, root, task } = fixture()
  const secondPath = join(root, 'second')
  git(root, 'clone', path, secondPath)
  const project = core.repository.getProject(projectId)!
  const second = { ...project, path: secondPath }
  const cfg = { ...defaults, poolSize: 1 }
  const signal = new AbortController().signal
  const firstTask = task('a'),
    secondTask = task('b')
  engine.pool.warm(project, cfg)
  const secondDir = await engine.pool.lease(second, secondTask.id, 'parallel', 'main', cfg, signal)
  expect(secondDir.startsWith(secondPath)).toBe(true)
  const firstDir = await engine.pool.lease(project, firstTask.id, 'parallel', 'main', cfg, signal)
  expect(firstDir.startsWith(path)).toBe(true)
  engine.pool.release(project, firstDir)
  engine.pool.release(second, secondDir)
  expect(engine.pool.list(projectId).filter((slot) => slot.state === 'idle')).toHaveLength(2)
})

it('runs a reviewed codemod once, rechecks its WIP on retry, and merges without invoking an agent', async () => {
  const { core, engine, task, store, start, approve, path, state, calls, projectId } = fixture()
  const card = task('a')
  engine.config.save(projectId, undefined, { mode: 'Lead', worktree: 'auto', approval: 'always' })
  store.record(card.id, 'codemod', { script: { paths: ['a.ts'] } })
  const apply = vi.spyOn(core.system, 'codemod').mockImplementation((_card, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'migration')
    return ['a.ts']
  })
  vi.spyOn(core.system, 'verify').mockResolvedValueOnce('fix validation')
  await start(card)
  await core.workflow.waitForIdle()
  expect(state(card)?.phase).toBe('awaiting_approval')
  engine.act(card.id, 'approve')
  await core.workflow.waitForIdle()
  expect(state(card)?.phase, state(card)?.note).toBe('blocked')
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state(card)?.phase, state(card)?.note).toBe('in_acceptance')
  expect(calls).toEqual([])
  expect(apply).toHaveBeenCalledTimes(1)
  expect(store.latest(card.id, 'actual')).toMatchObject({ files: ['a.ts'] })
  await approve(card, 'approved')
  expect(git(path, 'show', 'main:a.ts')).toBe('migration')
})

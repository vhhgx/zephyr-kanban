import { mkdirSync, readdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import {
  CollaborationConfig,
  inspectProject,
  writeProfile,
  command,
  commands,
  verify,
  defaults,
  probeProjectEnvironment,
  readProjectRuleFiles,
  matchPromptProfiles,
  formatEnvironmentPrompt,
  createKanbanCore,
  type AgentAdapter,
  type AgentResult,
  type AgentTask,
  type KanbanCore,
  git,
  head,
  parseBlock,
  weaker,
  snapshot,
} from '../src/index.js'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const remove of cleanup.splice(0)) remove()
})
const response = (summary: string, exitCode = 0): AgentResult => ({
  summary,
  exitCode,
  inputTokens: 10,
  outputTokens: 6,
  tokenEstimated: false,
})
const block = (name: string, value: unknown) => '<<<' + name + '>>>' + JSON.stringify(value) + '<<<END_' + name + '>>>'
const handoff = block('HANDOFF', { summary: '已完成', contract: {}, remaining: [], deviations: [] })
const report = block('STEP_REPORT', {
  changedFiles: [],
  deviations: [],
  assumptions: [],
  unfinished: [],
  summary: 'ok',
})
const verdict = block('VERDICT', { decision: 'pass', summary: 'ok', evidence: ['diff verified'] })
function setup(answer: (task: AgentTask, cwd: string) => string | Promise<string> = () => handoff) {
  const path = mkdtempSync(join(tmpdir(), 'zk-flow-'))
  const core = createKanbanCore(':memory:', { defaultAdapter: 'test-cli' })
  cleanup.push(() => {
    core.close()
    rmSync(path, { recursive: true, force: true })
  })
  git(path, 'init', '-b', 'main')
  git(path, 'config', 'user.email', 'tests@example.com')
  git(path, 'config', 'user.name', 'Tests')
  writeFileSync(join(path, 'a.ts'), 'const a=1')
  writeFileSync(join(path, 'b.ts'), 'const b=1')
  git(path, 'add', '.')
  git(path, 'commit', '-m', 'start')
  const project = core.projects.create({ name: 'P', path })
  const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Change a.ts', columnKey: 'ready' })
  const calls: AgentTask[] = []
  const engine = core.workflow.collaboration
  const run: AgentAdapter['run'] = async (task, cwd) => {
    calls.push(task)
    return { sessionId: 's' + calls.length, completed: Promise.resolve(answer(task, cwd)).then((x) => response(x)) }
  }
  const adapter: AgentAdapter = {
    type: 'test-cli',
    permissionModes: ['read-only', 'workspace-write'],
    defaultPermissionMode: 'workspace-write',
    silentModes: { review: 'read-only', write: 'workspace-write' },
    run,
    resume: (_sid, ...args) => run(...args),
    async stop() {},
  }
  core.workflow.registerAdapter(adapter)
  const start = async (id = card.id) => {
    await core.workflow.move(id, { toColumnKey: 'dev', requestId: 'start-' + id })
    await core.workflow.waitForIdle()
  }
  const state = (id = card.id) => engine.store.state(id)
  return { core, engine, project, path, card, start, state, calls, adapter }
}
function acceptance(core: KanbanCore, id: string) {
  return core.repository.findCardsBySource(id, 'acceptance')[0]!
}
it('isolates writes, returns a pooled worktree, validates before merge and gates release', async () => {
  const { core, engine, project, path, card, start, state } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'const a=2')
    return handoff
  })
  engine.config.save(project.id, undefined, { poolSize: 1, worktree: 'auto' })
  await start()
  expect(state()).toMatchObject({ phase: 'in_acceptance' })
  expect(engine.pool.list(project.id)[0]?.state).toBe('idle')
  expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('const a=1')
  const review = acceptance(core, card.id)
  core.workflow.approve(review.id, 'pass')
  expect(() => core.workflow.releaseProject(project.id, 'early')).toThrow()
  await core.workflow.waitForIdle()
  expect(state()).toMatchObject({ phase: 'merged' })
  expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('const a=2')
  expect(core.workflow.releaseProject(project.id, 'ok')).toHaveLength(1)
  expect(head(path, state()!.branch!)).toBeTruthy()
})
it('denies duplicate groups and never dispatches the remaining workers after stop', async () => {
  const pending = Promise.withResolvers<string>()
  const { core, card, calls, adapter } = setup((task) => {
    if (task.instruction.includes('编排调遣任务'))
      return block('RUN_PLAN', {
        goal: 'do',
        workers: ['a', 'b'].map((key) => ({
          key,
          title: key,
          adapter: 'test-cli',
          instruction: 'job ' + key,
          writeClass: 'code-write',
          dependsOn: [],
          acceptanceCriteria: 'ok',
        })),
        synthesis: 'done',
      })
    return pending.promise
  })
  adapter.stop = async () => {
    pending.resolve('late')
  }
  const run = core.workflow.startOrchestration(card.id, { requestId: 'same' })
  const duplicate = core.workflow.startOrchestration(card.id, { requestId: 'same' })
  expect(duplicate.groupId).toBe(run.groupId)
  expect(() => core.workflow.startOrchestration(card.id, {})).toThrow()
  await delay(50)
  await core.workflow.stopRunGroup(run.groupId)
  await expect(run.done).rejects.toThrow()
  await core.workflow.waitForIdle()
  expect(calls.length).toBe(2)
  expect(core.workflow.runGroup(run.groupId).status).toBe('cancelled')
})
it('stops development without advancing the board even when the adapter returns success', async () => {
  const pending = Promise.withResolvers<string>()
  const { core, card, adapter, start, state } = setup(() => pending.promise)
  adapter.stop = async () => {
    pending.resolve(handoff)
  }
  const job = start()
  await delay(80)
  await core.workflow.stop(card.id)
  await job
  expect(state()?.phase).toBe('cancelled')
  expect(core.repository.getCard(card.id)?.columnKey).toBe('dev')
  expect(acceptance(core, card.id)).toBeUndefined()
})
it('does not let a result arriving inside stop win the timeout race', async () => {
  const { core, card, adapter } = setup()
  const wait = Promise.withResolvers<AgentResult>()
  adapter.run = async () => ({ sessionId: 'a', completed: wait.promise })
  let stopped = false
  adapter.stop = async () => {
    wait.resolve(response('clean exit'))
    await delay(40)
    stopped = true
  }
  const result = await core.workflow.launchWorker(card.id, 'test', {}, { id: 'timeout', role: 'worker' }, 25)
  expect(stopped).toBe(true)
  expect(result.exitCode).toBe(1)
  expect(result.summary).toContain('超时')
})
it('runs Lead analysis detached, requires approval, executes only the approved steps, reviews read-only', async () => {
  const { core, engine, project, card, start, state, calls } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) {
      expect(git(cwd, 'branch', '--show-current')).toBe('')
      return block('RUN_PLAN', {
        steps: [{ key: 'w', instruction: 'do', role: 'backend', scope: ['a.ts'], dependsOn: [] }],
        contract: {},
      })
    }
    return task.instruction.includes('<<<STEP_REPORT>>>')
      ? report
      : task.instruction.includes('<<<VERDICT>>>')
        ? verdict
        : handoff
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'always', worktree: 'auto' })
  await start()
  expect(state()?.phase).toBe('awaiting_approval')
  expect(engine.pool.list(project.id)).toHaveLength(0)
  engine.act(card.id, 'approve')
  await core.workflow.waitForIdle()
  expect(state()).toMatchObject({ phase: 'in_acceptance' })
  expect(calls.map((c) => c.permissionMode)).toEqual(['read-only', 'workspace-write', 'read-only', 'read-only'])
})
it('resumes a question with the answer and prevents an unapproved restricted CLI', async () => {
  const { core, engine, project, card, start, state, adapter, calls } = setup((task) =>
    task.instruction.includes('用户已答复')
      ? handoff
      : block('QUESTION', { question: '字段名？', options: [], blocking: true, kind: 'requirement' }),
  )
  core.workflow.registerAdapter({ ...adapter, permissionModes: ['workspace-write'] })
  engine.config.save(project.id, undefined, { approval: 'never' })
  await start()
  expect(state()?.phase).toBe('awaiting_approval')
  expect(calls).toHaveLength(0)
  engine.act(card.id, 'approve')
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('awaiting_answer')
  engine.act(card.id, 'answer', '用户已答复')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note + ' ' + git(project.path, 'status', '--porcelain')).toBe('in_acceptance')
})
it('enforces dependency cycles, CAS, split coverage and idempotent merge', () => {
  const { core, engine, project } = setup()
  const feature = core.cards.create({ type: 'feature', title: 'feature', projectId: project.id })
  const task = (title: string) =>
    core.cards.create({
      projectId: project.id,
      title,
      type: 'task',
      parentCardId: feature.id,
      acceptanceCriteria: title,
    })
  const a = task('a'),
    b = task('b'),
    c = task('c')
  const { store } = engine
  const out = store.dependencies(c.id, { requestId: 'c', expectedUpdatedAt: c.updatedAt, dependencies: [b.id] })
  expect(() =>
    store.dependencies(c.id, { requestId: 'c2', expectedUpdatedAt: c.updatedAt, dependencies: [] }),
  ).toThrow()
  expect(() =>
    store.dependencies(b.id, { requestId: 'b', expectedUpdatedAt: b.updatedAt, dependencies: [out.card.id] }),
  ).toThrow('cycle_detected')
  const merge = {
    primaryId: a.id,
    cardIds: [a.id, b.id],
    requestId: 'merge',
    expectedUpdatedAt: { [a.id]: a.updatedAt, [b.id]: b.updatedAt },
  }
  const merged = store.merge(merge)
  expect(store.merge(merge)).toEqual(merged)
  expect(store.deps(c.id)).toEqual([a.id])
  const parts = merged.criteria.map((x) => ({ title: x.check, body: '', criteria: [{ ...x, inheritedFrom: x.id }] }))
  expect(() =>
    store.split(a.id, { requestId: 'split', expectedUpdatedAt: merged.card.updatedAt, parts: [parts[0]!, parts[0]!] }),
  ).toThrow('acceptance_unassigned')
  const split = store.split(a.id, { requestId: 'split', expectedUpdatedAt: merged.card.updatedAt, parts })
  expect(store.deps(c.id).sort()).toEqual(split.cards.map((x) => x.id).sort())
})
it('parses fenced protocol blocks and detects a weakened check without rejecting stronger checks', () => {
  const { path } = setup()
  expect(
    parseBlock('<<<HANDOFF>>>\n\x60\x60\x60json\n{"summary":"a,}",}\n\x60\x60\x60\n<<<END_HANDOFF>>>', 'HANDOFF'),
  ).toEqual({ summary: 'a,}' })
  const save = (test: string) => writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { test } }))
  save('vitest run')
  const original = snapshot(path)
  save('vitest run && eslint .')
  expect(weaker(original, snapshot(path))).toEqual([])
  save('true')
  expect(weaker(original, snapshot(path))).toContain('test')
})

it('runs in the project directory with worktrees disabled but never publishes until approval', async () => {
  const { core, engine, project, path, start, state, card } = setup((_task, cwd) => {
    expect(cwd).toBe(path)
    writeFileSync(join(cwd, 'a.ts'), 'changed')
    return handoff
  })
  engine.config.save(project.id, undefined, { worktree: 'off' })
  const initial = head(path)
  await start()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(git(path, 'branch', '--show-current')).toBe('main')
  expect(head(path)).toBe(initial)
  expect(git(path, 'show', state()!.branch + ':a.ts')).toBe('changed')
  core.workflow.approve(acceptance(core, card.id).id, 'verified')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
  expect(git(path, 'show', 'main:a.ts')).toBe('changed')
})
it('refuses to stage user changes in the primary checkout', async () => {
  const { path, start, state, calls } = setup()
  writeFileSync(join(path, 'mine.txt'), 'untouched')
  await start()
  expect(state()?.reason).toBe('environment')
  expect(calls).toHaveLength(0)
  expect(git(path, 'status', '--porcelain')).toContain('?? mine.txt')
})
it('rejects invalid protocol twice and allows an explicit retry with a corrected response', async () => {
  let valid = false
  const { engine, core, card, state, calls, start } = setup(() => (valid ? handoff : 'unknown'))
  await start()
  expect(state()?.reason).toBe('protocol_error')
  expect(calls).toHaveLength(2)
  valid = true
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(() => engine.act(card.id, 'retry')).toThrow()
})
it('limits identical out of scope fixes and keeps WIP isolated even on failure', async () => {
  const { engine, project, path, start, card, state, calls } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'b.ts'), 'wrong file')
    return handoff
  })
  engine.config.save(project.id, undefined, { worktree: 'auto' })
  await start()
  expect(state()).toMatchObject({ reason: 'rework_exhausted', phase: 'blocked' })
  expect(calls).toHaveLength(2)
  expect(git(path, 'show', state()!.wip + ':b.ts')).toBe('wrong file')
  expect(engine.store.latest(card.id, 'repair')).toMatchObject({ error: '越界写入 b.ts' })
  engine.act(card.id, 'cancel')
  expect(state()?.phase).toBe('cancelled')
})
it('detects a stale location twice and blocks with fresh evidence', async () => {
  const { state, start, calls } = setup(() =>
    block('LOCATE_MISMATCH', { target: 'a.ts', actual: 'unknown', reason: 'moved' }),
  )
  await start()
  expect(state()).toMatchObject({ phase: 'blocked', reason: 'locate_failed' })
  expect(calls).toHaveLength(2)
})
it('keeps both sides of a conflicting merge and enforces a finite repair chain', async () => {
  const { core, engine, path, project, card, start, state } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'branch')
    return handoff
  })
  engine.config.save(project.id, undefined, { worktree: 'auto', maxRepairs: 0 })
  await start()
  writeFileSync(join(path, 'a.ts'), 'main')
  engine.pool.git.commitAll(path, 'concurrent')
  core.workflow.approve(acceptance(core, card.id).id, 'pass')
  await core.workflow.waitForIdle()
  expect(state()).toMatchObject({ phase: 'blocked', reason: 'merge_conflict' })
  expect(git(path, 'show', 'main:a.ts')).toBe('main')
  expect(git(path, 'show', state()!.branch + ':a.ts')).toBe('branch')
  expect(() => core.workflow.releaseProject(project.id, 'blocked')).toThrow()
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state()?.reason).toBe('merge_conflict')
})
it('runs independent Lead steps concurrently in distinct branches and integrates their results', async () => {
  const paths = new Set<string>()
  const ready = Promise.withResolvers<void>()
  const { engine, project, path, state, start } = setup(async (task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>'))
      return block('RUN_PLAN', {
        contract: {},
        steps: ['a', 'b'].map((key) => ({
          key,
          instruction: 'change ' + key,
          role: 'backend',
          scope: [key + '.ts'],
          parallel: true,
          dependsOn: [],
        })),
      })
    if (task.instruction.includes('<<<STEP_REPORT>>>')) {
      paths.add(cwd)
      if (paths.size === 2) ready.resolve()
      await ready.promise
      const file = task.instruction.includes('change a') ? 'a.ts' : 'b.ts'
      writeFileSync(join(cwd, file), 'updated ' + file)
      return report
    }
    return task.instruction.includes('<<<VERDICT>>>') ? verdict : handoff
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', worktree: 'auto', approval: 'never', parallel: true })
  await start()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(paths.size).toBe(2)
  for (const file of ['a.ts', 'b.ts']) expect(git(path, 'show', state()!.branch + ':' + file)).toBe('updated ' + file)
  expect(engine.pool.list(project.id)).toEqual([])
})
it.each(['task', 'feature'] as const)(
  'integrates sibling dependencies before feature acceptance with %s isolation',
  async (granularity) => {
    const { engine, core, project, path, state } = setup((task, cwd) => {
      const first = task.instruction.includes('Change a.ts')
      if (!first) expect(readFileSync(join(cwd, 'a.ts'), 'utf8')).toBe('first')
      writeFileSync(join(cwd, first ? 'a.ts' : 'b.ts'), first ? 'first' : 'second')
      return handoff
    })
    const feature = core.cards.create({ projectId: project.id, type: 'feature', title: 'feature', columnKey: 'ready' })
    const tasks = engine.store.createTasks(
      feature,
      ['a', 'b'].map((key) => ({
        key,
        title: 'Change ' + key + '.ts',
        body: '',
        files: [key + '.ts'],
        dependsOn: key === 'b' ? ['a'] : [],
        criteria: engine.store.items(feature),
      })),
      feature.id,
    )
    await core.workflow.move(feature.id, {
      toColumnKey: 'dev',
      gitIsolation: 'worktree',
      gitGranularity: granularity,
      requestId: 'feature-start',
    })
    await core.workflow.waitForIdle()
    for (const child of tasks) expect(state(child.id)?.phase, JSON.stringify(state(child.id))).toBe('in_acceptance')
    expect(acceptance(core, feature.id)).toBeTruthy()
    core.workflow.approve(acceptance(core, feature.id).id, 'pass')
    await core.workflow.waitForIdle()
    expect(state(feature.id)?.phase, state(feature.id)?.note).toBe('merged')
    expect(readFileSync(join(path, 'b.ts'), 'utf8')).toBe('second')
  },
)

it('validates scoped settings, restores inheritance and records prompt history without modifying the protocol', () => {
  const { engine, path, project, card } = setup()
  const config = new CollaborationConfig(engine.store, join(path, 'data'))
  config.save(undefined, undefined, { mode: 'Lead', selfCheck: 'light' })
  config.save(project.id, undefined, { mode: 'Solo', roles: { lead: { adapter: 'foo', model: 'a' } } })
  expect(config.get(project.id, card.id)).toMatchObject({ selfCheck: 'light', mode: 'Solo' })
  expect(config.save(project.id, card.id, { mode: 'Lead' }).mode).toBe('Lead')
  expect(config.save(project.id, card.id, {}).mode).toBe('Solo')
  expect(() => config.save(project.id, card.id, { maxSize: 3 })).toThrow()
  for (const patch of [
    { poolSize: 50 },
    { poolSize: 9 },
    { maxSize: -1 },
    { glue: [1] },
    { roles: { foo: { adapter: 'test' } } },
    { roles: [] },
    { roles: { lead: { adapter: '', model: 3 } } },
    { mode: 'bad' },
    { prewarm: 'yes' },
    { something: true },
  ]) {
    expect(() => config.save(project.id, undefined, patch as never)).toThrow()
  }
  const name = 'worker.backend'
  const template = config.template('global', name)
  expect(() => config.saveTemplate('global', name, '{{context}}')).toThrow()
  config.saveTemplate('global', name, template.body + ' global')
  config.saveTemplate(project.id, name, template.body + ' project')
  const rule = {
    title: 'test rule',
    level: 'hard' as const,
    content: 'personal preference',
    tags: ['backend'],
    stack: [],
  }
  config.savePreferences([rule, { ...rule, title: 'soft rule', content: 'wrong stack', stack: ['vue'] }])
  expect(readdirSync(join(path, 'data/memory'))).toHaveLength(2)
  const out = config.render(card, name, 'STEP_REPORT', { hello: 'world' })
  for (const expected of ['personal preference', 'project', card.title, '<<<STEP_REPORT>>>', 'world'])
    expect(out.prompt).toContain(expected)
  expect(out.prompt).not.toContain('wrong stack')
  expect(config.render(card, 'worker.docs', 'STEP_REPORT', {}).prompt).not.toContain('personal preference')
  expect(config.render(card, 'lead.review', 'VERDICT', {}).prompt).toContain('personal preference')
  writeFileSync(join(path, 'AGENTS.md'), 'test rule')
  expect(config.render(card, name, 'HANDOFF', {}).prompt).not.toContain('personal preference')
  expect(config.saveTemplate(project.id, name, '').body).toContain('global')
  expect(config.versions(project.id, name).map((x) => x.version)).toEqual([2, 1])
  config.savePreferences([])
  expect(readdirSync(join(path, 'data/memory'))).toHaveLength(0)
  expect(() => config.savePreferences([{ ...rule, content: 'x'.repeat(20000) }])).toThrow()
})
it('recovers a leased branch without discarding WIP and quarantines dirty or missing slots', async () => {
  const { engine, project, card, path } = setup()
  const { pool, store } = engine
  const cfg = { ...defaults, poolSize: 1 }
  const signal = new AbortController().signal
  store.put(card.id, { phase: 'running', since: Date.now(), branch: 'work' })
  const dir = await pool.lease(project, card.id, 'work', 'main', cfg, signal)
  expect(() => pool.clean(project, dir)).toThrow()
  await expect(pool.lease(project, card.id, 'work', 'main', cfg, signal)).rejects.toThrow()
  writeFileSync(join(dir, 'b.ts'), 'pending')
  pool.recover(project)
  expect(store.state(card.id)?.wip).toBe(head(path, 'work'))
  const again = await pool.lease(project, card.id, 'work', 'main', cfg, signal)
  expect(again).toBe(dir)
  expect(readFileSync(join(dir, 'b.ts'), 'utf8')).toBe('pending')
  writeFileSync(join(dir, 'user.tmp'), 'draft')
  pool.release(project, dir)
  expect(pool.list(project.id)[0]?.state).toBe('dirty')
  expect(() => pool.clean(project, dir)).toThrow()
  rmSync(join(dir, 'user.tmp'))
  pool.clean(project, dir)
  const preview = pool.detached(project, 'work', card.id)
  expect(git(preview, 'branch', '--show-current')).toBe('')
  pool.clean(project, preview)
  pool.warm(project, cfg)
  rmSync(pool.list(project.id)[0]!.path, { recursive: true })
  await expect(pool.lease(project, card.id, 'work', 'main', cfg, signal)).rejects.toThrow()
  expect(pool.list(project.id)[0]?.state).toBe('broken')
  pool.clean(project)
  expect(pool.list(project.id)).toHaveLength(0)
})
it('compares test files, TypeScript options, globs and nested package scripts', async () => {
  const { path } = setup()
  mkdirSync(join(path, 'app'))
  writeFileSync(
    join(path, 'package.json'),
    JSON.stringify({ scripts: { build: 'node -v' }, devDependencies: { vitest: '*' } }),
  )
  writeFileSync(
    join(path, 'app/package.json'),
    JSON.stringify({ scripts: { test: 'node -v', lint: 'node -v', dev: 'node -v' } }),
  )
  writeFileSync(join(path, 'app/unit.test.ts'), 'ok')
  writeFileSync(join(path, 'tsconfig.json'), '{"strict":true,"skipLibCheck":true,"include":["app"]}')
  const before = snapshot(path)
  expect(commands('L1', [], before, ['app/main.ts'])).toEqual(['app/lint'])
  expect(commands('L2', [], before, ['app/main.ts'])).toEqual(['build', 'app/test'])
  expect(commands('L3', [], before, [])).toEqual(['build', 'app/test'])
  const signal = new AbortController().signal
  const results: string[] = []
  expect(await verify(path, before, 'L3', [], [], defaults, signal, (r) => results.push(r.command))).toBeNull()
  expect(results).toEqual(['npm run build', 'npm run test'])
  const check = { id: 'AC', type: 'command' as const, check: 'missing', expect: 'ok', executable: true }
  expect(await verify(path, before, 'L2', [], [check], defaults, signal, () => {}, new Set(['build']))).toContain(
    '不存在',
  )
  writeFileSync(join(path, 'tsconfig.json'), '{"strict":true,"skipLibCheck":false,"include":["app"]}')
  expect(weaker(before, snapshot(path))).toEqual([])
  for (const config of ['{"strict":false}', '{"strict":true,"exclude":["src"]}', '{"strict":true,"include":["lib"]}']) {
    writeFileSync(join(path, 'tsconfig.json'), config)
    expect(weaker(before, snapshot(path))).toContain('tsconfig.json')
  }
  rmSync(join(path, 'tsconfig.json'))
  rmSync(join(path, 'app/unit.test.ts'))
  expect(weaker(before, snapshot(path))).toEqual(['app/unit.test.ts', 'tsconfig.json'])
  const profile = inspectProject(path)
  expect(profile).toMatchObject({ affected: 'vitest', commit: head(path) })
  writeProfile(path, 'project', profile)
  expect(JSON.parse(readFileSync(join(path, '.zephyr/profile/project.yaml'), 'utf8'))).toEqual(profile)
})
it('reports missing executables and stops verification on deadline or cancellation', async () => {
  const { path } = setup()
  const controller = new AbortController()
  const { signal } = controller
  expect((await command(path, 'zk-missing-command', [], 2, signal)).exitCode).not.toBe(0)
  const args = ['-e', 'setInterval(()=>{},500)']
  expect((await command(path, process.execPath, args, 0.05, signal)).exitCode).toBe(124)
  const pending = command(path, process.execPath, args, 5, signal)
  controller.abort(new Error('cancel'))
  await expect(pending).rejects.toThrow('cancel')
})
it('measures actual working, filtered and branch changes including binary and untracked files', () => {
  const { path, engine } = setup()
  const service = engine.pool.git
  expect(service.diffSummary(path + '-missing').isRepo).toBe(false)
  git(path, 'switch', '-c', 'step')
  git(path, 'mv', 'a.ts', 'changed.ts')
  rmSync(join(path, 'b.ts'))
  writeFileSync(join(path, '中文 名字.ts'), 'a\nb')
  writeFileSync(join(path, 'bin'), Buffer.from([0, 1, 2]))
  writeFileSync(join(path, 'large'), 'a'.repeat(300000))
  const working = service.diffSummary(path)
  expect(working.files).toEqual(
    expect.arrayContaining([expect.objectContaining({ status: 'D' }), expect.objectContaining({ status: 'R' })]),
  )
  expect(service.diffSummary(path, { scope: 'run', onlyPaths: ['bin'] }).files).toHaveLength(1)
  expect(service.diffFile(path, 'bin').binary).toBe(true)
  expect(service.diffFile(path, '中文 名字.ts').patch).toContain('+b')
  expect(service.diffFile(path, 'large').truncated).toBe(true)
  expect(service.diffFile(path, 'b.ts').patch).toContain('-const b')
  for (const file of ['', '../outside', 'x\0y']) expect(() => service.diffFile(path, file)).toThrow()
  git(path, 'add', '.')
  expect(service.diffSummary(path).files.some((x) => x.status === 'A')).toBe(true)
  service.commitAll(path, 'step')
  const opts = { scope: 'branch' as const, base: 'main' }
  expect(service.diffFile(path, 'bin', opts).binary).toBe(true)
  expect(service.diffFile(path, 'large', opts).truncated).toBe(true)
  expect(service.diffSummary(path, opts).totalAdditions).toBeGreaterThan(0)
  expect(service.aheadCount(path, 'step', 'main')).toBe(1)
  expect(service.mergeWouldConflict(path, 'step', 'main')).toBe(false)
  expect(service.listBranches(path).map((x) => x.name)).toContain('step')
  expect(service.diffSummary(path, { base: 'invalid ref' }).files).toEqual([])
})
it('matches environment rules, dependency and file profiles and detects host conventions', () => {
  const { path } = setup()
  writeFileSync(join(path, 'README.md'), 'a\r\nb\r\n')
  expect(probeProjectEnvironment(path).eol).toBe('CRLF')
  writeFileSync(join(path, 'package.json'), '{\r\n"scripts":{"test":"vitest"},\n"dependencies":{"Vue":"*"}\n}')
  expect(probeProjectEnvironment(path).eol).toBe('mixed')
  writeFileSync(join(path, '.gitattributes'), '* text eol=lf')
  for (const [name, manager] of [
    ['package-lock.json', 'npm'],
    ['yarn.lock', 'yarn'],
    ['bun.lock', 'bun'],
    ['pnpm-lock.yaml', 'pnpm'],
  ] as const) {
    writeFileSync(join(path, name), '')
    const env = probeProjectEnvironment(path)
    expect(env.packageManager).toBe(manager)
    expect(env.eol).toBe('LF')
    for (const platform of ['darwin', 'win32', 'linux'] as const)
      expect(formatEnvironmentPrompt({ ...env, platform })).toContain(manager)
  }
  writeFileSync(join(path, '.gitattributes'), '* text eol=crlf')
  const env = probeProjectEnvironment(path)
  expect(env.eol).toBe('CRLF')
  const profile = { enabled: true, name: 'vue', id: '1', content: 'vue app', matchDeps: ['Vue'], matchFiles: [] }
  const files = { ...profile, matchDeps: [], matchFiles: ['', 'README.md'] }
  const general = { ...profile, matchDeps: [] }
  expect(
    matchPromptProfiles(
      [profile, files, general, { ...profile, enabled: false }, { ...profile, matchDeps: ['react'] }],
      path,
      env,
    ),
  ).toEqual([profile, files, general])
  writeFileSync(join(path, 'AGENTS.md'), 'rules')
  writeFileSync(join(path, 'CLAUDE.md'), 'x'.repeat(10000))
  expect(readProjectRuleFiles(path)[1]?.content).toContain('已截断')
})

it('requires valid approval edits and honors a switch from Lead to Solo', async () => {
  const { core, engine, project, start, calls, card, state } = setup((task) =>
    task.instruction.includes('<<<RUN_PLAN>>>')
      ? block('RUN_PLAN', {
          steps: [{ key: 'A', instruction: 'hello', scope: ['a.ts'], dependsOn: [], role: 'docs' }],
          contract: {},
        })
      : handoff,
  )
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'always' })
  await start()
  expect(() => engine.act(card.id, 'reject', '')).toThrow()
  engine.act(card.id, 'reject', 'revise')
  await core.workflow.waitForIdle()
  expect(calls[1]?.instruction).toContain('revise')
  const step = state()!.plan!.steps[0]!
  expect(() => engine.act(card.id, 'approve', '', [{ ...step, adapter: 'hack' }])).toThrow()
  expect(() => engine.act(card.id, 'approve', '', [{ ...step, dependsOn: ['A'] }])).toThrow()
  expect(() => engine.act(card.id, 'approve', '', [{ ...step, scope: ['../outside'] }])).toThrow()
  engine.act(card.id, 'solo')
  await core.workflow.waitForIdle()
  expect(state()).toMatchObject({ phase: 'in_acceptance', plan: { mode: 'Solo' } })
  expect(calls).toHaveLength(3)
})
it('rejects stale or missing questions and persists an edited approval', async () => {
  const { core, engine, project, card, start, calls, state } = setup()
  engine.config.save(project.id, undefined, { approval: 'always' })
  await start()
  expect(() => engine.act(card.id, 'answer', 'no')).toThrow()
  const step = state()!.plan!.steps[0]!
  engine.act(card.id, 'approve', '', [{ ...step, instruction: 'edited' }])
  await core.workflow.waitForIdle()
  expect(calls[0]?.instruction).toContain('edited')
  expect(engine.store.latest(card.id, 'approval')).toMatchObject({ action: 'approve' })
  expect(() => engine.act(card.id, 'approve')).toThrow()
})
it('reopens a rejected acceptance with feedback, preserving the original change', async () => {
  const { core, engine, project, card, start, state, calls } = setup((task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), task.instruction.includes('feedback from reviewer') ? 'second' : 'first')
    return handoff
  })
  engine.config.save(project.id, undefined, { worktree: 'auto' })
  await start()
  core.workflow.reject(acceptance(core, card.id).id, 'reject', 'feedback from reviewer')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(calls).toHaveLength(2)
  expect(git(project.path, 'show', state()!.branch + ':a.ts')).toBe('second')
  expect(acceptance(core, card.id)?.columnKey).toBe('test')
})
it('executes the frozen L1 and L2 scripts, retries with failure evidence and computes project medians', async () => {
  let turn = 0
  const { engine, project, path, card, start, state, calls } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), ++turn === 1 ? 'bad' : 'ok')
    return handoff
  })
  writeFileSync(
    join(path, 'package.json'),
    JSON.stringify({
      scripts: {
        lint: 'node -v',
        test: "node -e \"if(require('fs').readFileSync('a.ts','utf8')!=='ok'){console.error('bad file');process.exit(1)}\"",
      },
    }),
  )
  engine.pool.git.commitAll(path, 'checks')
  engine.config.save(project.id, undefined, { worktree: 'auto', sampleSize: 2 })
  await start()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(calls).toHaveLength(2)
  expect(calls[1]?.instruction).toContain('bad file')
  expect(engine.store.latest(card.id, 'rework')).toMatchObject({ attempt: 0 })
  const metrics = engine.store.measurements(project.id, 2)
  expect(metrics.durations['L1 npm run lint']?.count).toBe(2)
  expect(metrics.recommendations.selfCheck).toBe('light')
  expect(engine.store.measurements(project.id, 3).recommendations.selfCheck).toBeNull()
  engine.store.record(card.id, 'install', { duration: 40000, exitCode: 0 })
  expect(engine.store.measurements(project.id, 1).recommendations.poolSize).toBe(1)
}, 15000)
it('does not trust a passing test command substituted by the worker', async () => {
  const { path, engine, project, card, start, state } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }))
    return handoff
  })
  writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { test: 'node -v' } }))
  engine.pool.git.commitAll(path, 'before')
  engine.store.record(card.id, 'targets', ['package.json'])
  engine.config.save(project.id, undefined, { worktree: 'auto', approval: 'never' })
  await start()
  expect(state()?.reason).toBe('rework_exhausted')
  expect(state()?.note).toContain('V9')
  expect(engine.store.latest(card.id, 'verification')).toBeUndefined()
})
it('resumes an interrupted task from its saved stage and keeps approvals paused on recovery', async () => {
  const { core, engine, project, card, state, calls } = setup()
  const other = core.cards.create({ projectId: project.id, type: 'task', title: 'paused', columnKey: 'dev' })
  core.cards.move(card.id, { toColumnKey: 'dev', requestId: 'moved' })
  engine.store.put(card.id, { phase: 'interrupted', since: 0 })
  engine.store.put(other.id, { phase: 'awaiting_approval', since: 0 })
  engine.recover()
  await delay(10)
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(calls).toHaveLength(1)
  expect(state(other.id)?.phase).toBe('awaiting_approval')
})
it('does not run a restricted or dangerous adapter in a read-only role or unapproved group', async () => {
  const { core, card, adapter, calls } = setup()
  core.workflow.registerAdapter({ ...adapter, permissionModes: ['default'] })
  for (const role of ['master', 'synth', 'worker'] as const) {
    await expect(core.workflow.launchWorker(card.id, 'job', {}, { id: 'unapproved', role })).rejects.toThrow()
  }
  core.workflow.registerAdapter(adapter)
  await expect(
    core.workflow.launchWorker(
      card.id,
      'job',
      { permissionMode: 'danger-full-access' },
      { id: 'unsafe', role: 'worker' },
    ),
  ).rejects.toThrow()
  expect(calls).toHaveLength(0)
})
it('keeps a failed dependency blocked and wakes it only after an upstream merge', async () => {
  let bad = true
  const { core, engine, project, card, state, calls, start } = setup(() => (bad ? 'invalid' : handoff))
  const downstream = core.cards.create({
    projectId: project.id,
    type: 'task',
    title: 'Change b.ts',
    columnKey: 'ready',
  })
  engine.store.dependencies(downstream.id, {
    requestId: 'deps',
    expectedUpdatedAt: downstream.updatedAt,
    dependencies: [card.id],
  })
  await start(downstream.id)
  expect(state(downstream.id)?.phase).toBe('waiting')
  await start()
  expect(state(downstream.id)?.reason).toBe('dependency_failed')
  bad = false
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(state(downstream.id)?.phase).toBe('blocked')
  core.workflow.approve(acceptance(core, card.id).id, 'accept')
  await core.workflow.waitForIdle()
  expect(state(downstream.id)?.phase, state(downstream.id)?.note).toBe('in_acceptance')
  expect(calls.at(-1)?.instruction).toContain('已完成')
})

it('holds a shared document branch until all participating features pass acceptance', async () => {
  const { core, engine, project, card, state, path } = setup((task, cwd) => {
    const file = task.title.includes('a.ts') ? 'a.ts' : 'b.ts'
    writeFileSync(join(cwd, file), 'shared')
    return handoff
  })
  const features = ['a', 'b'].map((key) => {
    const feature = core.cards.create({
      projectId: project.id,
      sourceCardId: card.id,
      title: 'feature ' + key,
      type: 'feature',
      columnKey: 'ready',
    })
    core.cards.create({
      projectId: project.id,
      parentCardId: feature.id,
      type: 'task',
      title: 'Change ' + key + '.ts',
      columnKey: 'ready',
    })
    return feature
  })
  const initial = head(path)
  for (const item of features)
    await core.workflow.move(item.id, {
      toColumnKey: 'dev',
      gitIsolation: 'worktree',
      gitGranularity: 'document',
      requestId: 'doc-' + item.id,
    })
  await core.workflow.waitForIdle()
  for (const item of features)
    expect(state(item.id)?.phase, JSON.stringify(engine.store.states())).toBe('in_acceptance')
  core.workflow.approve(acceptance(core, features[0]!.id).id, 'first')
  await core.workflow.waitForIdle()
  expect(head(path)).toBe(initial)
  core.workflow.approve(acceptance(core, features[1]!.id).id, 'second')
  await core.workflow.waitForIdle()
  for (const item of features) expect(state(item.id)?.phase, state(item.id)?.note).toBe('merged')
  for (const file of ['a.ts', 'b.ts']) expect(git(path, 'show', 'main:' + file)).toBe('shared')
})
it('stops a merge repair chain at its configured limit and never generates its own acceptance', async () => {
  const { core, engine, path, project, card, start, state } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'branch')
    return handoff
  })
  engine.config.save(project.id, undefined, { worktree: 'auto', maxRepairs: 1 })
  await start()
  writeFileSync(join(path, 'a.ts'), 'concurrent')
  engine.pool.git.commitAll(path, 'concurrent')
  core.workflow.approve(acceptance(core, card.id).id, 'pass')
  await core.workflow.waitForIdle()
  const fixes = core.repository.findCardsBySource(card.id, 'bug')
  expect(fixes).toHaveLength(1)
  expect(state(fixes[0]!.id)?.phase, state(fixes[0]!.id)?.note).toBe('verified')
  expect(acceptance(core, fixes[0]!.id)).toBeUndefined()
  expect(state()).toMatchObject({ phase: 'blocked', reason: 'merge_conflict', repairs: 1 })
})

it('keeps the validation baseline across a question and a WIP checkout', async () => {
  const { path, engine, core, project, card, state, start } = setup((task, cwd) => {
    if (task.instruction.includes('confirmed')) return handoff
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }))
    return block('QUESTION', { kind: 'requirement', question: 'continue?', options: [], blocking: true })
  })
  writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { test: 'node -v' } }))
  engine.pool.git.commitAll(path, 'init verification')
  engine.store.record(card.id, 'targets', ['package.json'])
  engine.config.save(project.id, undefined, { approval: 'never', worktree: 'auto' })
  await start()
  expect(state()?.phase).toBe('awaiting_answer')
  expect(state()?.wip).toBeTruthy()
  engine.act(card.id, 'answer', 'confirmed')
  await core.workflow.waitForIdle()
  expect(state()?.note).toContain('V9')
  expect(state()?.reason).toBe('rework_exhausted')
})
it('retries malformed AI splits with the split model, persists artifacts and awaits creation', async () => {
  let turn = 0
  const { core, engine, card, calls, project } = setup(() =>
    block(
      'TASKS',
      ++turn === 1
        ? [{ title: 'missing fields' }]
        : [
            {
              title: 'split',
              body: 'work',
              files: ['a.ts'],
              reason: 'local change',
              noAutomation: true,
              criteria: [{ id: 'AC-1', type: 'manual', check: 'verify', expect: 'ok', executable: false }],
            },
          ],
    ),
  )
  engine.config.save(project.id, undefined, { roles: { split: { adapter: 'test-cli', model: 'small' } } })
  expect((await core.workflow.suggestSplit(card.id))[0]?.title).toBe('split')
  expect(calls.map((task) => task.permissionMode)).toEqual(['read-only', 'read-only'])
  expect(calls[0]?.model).toBe('small')
  expect(engine.store.latest(card.id, 'TASKS')).toHaveLength(1)
  expect(core.repository.listSubtasks(card.id)).toHaveLength(0)
})

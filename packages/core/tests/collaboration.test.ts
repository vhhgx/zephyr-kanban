import { recordTestTrial } from './trial-helpers.js'
import { mkdirSync, readdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import { pinLaunchDirectory } from '../src/application/git/runner.js'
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
  projectOverview,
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
  await recordTestTrial(core.workflow, review.id)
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
  await recordTestTrial(core.workflow, acceptance(core, card.id).id)
  core.workflow.approve(acceptance(core, card.id).id, 'verified')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
  expect(git(path, 'show', 'main:a.ts')).toBe('changed')
})
it('ignores the kanban metadata directory when checking for a safe in-place branch switch', async () => {
  const { engine, project, path, start, state } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'changed')
    return handoff
  })
  mkdirSync(join(path, '.zephyr', 'knowledge'), { recursive: true })
  writeFileSync(join(path, '.zephyr', 'knowledge', 'note.md'), 'meta')
  engine.config.save(project.id, undefined, { worktree: 'off' })
  await start()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(git(path, 'branch', '--show-current')).toBe('main')
  // 私有目录原样留在工作区，且没有被提交到任务分支。
  expect(readFileSync(join(path, '.zephyr', 'knowledge', 'note.md'), 'utf8')).toBe('meta')
  let committed = true
  try {
    git(path, 'show', state()!.branch! + ':.zephyr/knowledge/note.md')
  } catch {
    committed = false
  }
  expect(committed).toBe(false)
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
it.each([
  "import { useRoute } from 'vue-router'\nconst route = useRoute()",
  'type Source = ReturnType<typeof loadReplySource>\nexport async function loadReplySource() {}',
  'import { firstCopy } from "./helpers"\nconst first = 1',
])('rechecks the same declaration even when its name occurs earlier: %s', async content => {
  const { path, start, state, calls } = setup()
  writeFileSync(join(path, 'a.ts'), content)
  git(path, 'add', 'a.ts')
  git(path, 'commit', '-m', 'add references before declaration')
  await start()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(calls).toHaveLength(1)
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
  await recordTestTrial(core.workflow, acceptance(core, card.id).id)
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
    await recordTestTrial(core.workflow, acceptance(core, feature.id).id)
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
  const stopWeb = pinLaunchDirectory(preview)
  const stopApi = pinLaunchDirectory(preview)
  stopWeb()
  try {
    pool.releasePreviews(project, [card.id])
    expect(() => pool.clean(project, preview)).toThrow('停止')
    expect(git(preview, 'branch', '--show-current')).toBe('')
  } finally { stopApi() }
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
it('allows dangerous orchestration permission modes only once the setting enables them and retries the blocked card', async () => {
  const { core, engine, card, adapter, calls, state } = setup()
  core.workflow.registerAdapter({ ...adapter, permissionModes: ['read-only', 'workspace-write', 'danger-full-access'] })
  await core.workflow.move(card.id, {
    toColumnKey: 'dev',
    requestId: 'danger-blocked',
    adapterType: 'test-cli',
    permissionMode: 'danger-full-access',
  })
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('blocked')
  expect(state()?.note).toBe('编排禁止危险权限档')
  expect(calls).toHaveLength(0)

  core.settings.update(
    { orchestrationAllowDangerousPermissionModes: true },
    { allowDangerousPermissionModes: true },
  )
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(calls.map((task) => task.permissionMode)).toEqual(
    expect.arrayContaining(['danger-full-access']),
  )
  expect(calls.every((task) => task.permissionMode === 'danger-full-access')).toBe(true)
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
  await recordTestTrial(core.workflow, acceptance(core, card.id).id)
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
  await recordTestTrial(core.workflow, acceptance(core, features[0]!.id).id)
  core.workflow.approve(acceptance(core, features[0]!.id).id, 'first')
  await core.workflow.waitForIdle()
  expect(head(path)).toBe(initial)
  await recordTestTrial(core.workflow, acceptance(core, features[1]!.id).id)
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
  await recordTestTrial(core.workflow, acceptance(core, card.id).id)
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

it('runs directly on a newly initialized branch without manufacturing an initial commit', async () => {
  const { core, engine, project, path, card, state } = setup((_, cwd) => {
    expect(cwd).toBe(path)
    writeFileSync(join(cwd, 'a.ts'), 'changed')
    return handoff
  })
  git(path, 'update-ref', '-d', 'refs/heads/main')
  git(path, 'read-tree', '--empty')
  engine.config.save(project.id, undefined, { worktree: 'auto', approval: 'never' })
  const result = await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'new-repo', gitIsolation: 'none' })
  expect(result.trigger).toMatchObject({ gitIsolation: 'none', gitBase: 'main' })
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(git(path, 'ls-files')).toBe('')
  expect(git(path, 'branch')).toBe('')
  expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('changed')
})

it('keeps explicit direct development on the checked-out branch through answers and acceptance', async () => {
  const { core, engine, project, path, card, state } = setup((task, cwd) => {
    expect(cwd).toBe(path)
    expect(git(cwd, 'branch', '--show-current')).toBe('local-dev')
    expect(git(cwd, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1)
    writeFileSync(join(cwd, 'a.ts'), 'changed')
    return task.instruction.includes('已确认')
      ? handoff
      : block('QUESTION', { question: '确认？', options: [], blocking: true, kind: 'requirement' })
  })
  git(path, 'switch', '-c', 'local-dev')
  const gitState = () => [head(path), git(path, 'branch'), git(path, 'reflog', '--format=%gs'), git(path, 'worktree', 'list')]
  const initial = gitState()
  writeFileSync(join(path, 'b.ts'), 'personal')
  git(path, 'add', 'b.ts')
  engine.config.save(project.id, undefined, { worktree: 'auto', approval: 'never' })
  const result = await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'direct', gitIsolation: 'none' })
  expect(result.trigger).toMatchObject({ gitIsolation: 'none', gitBase: 'local-dev' })
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('awaiting_answer')
  expect(gitState()).toEqual(initial)
  engine.act(card.id, 'answer', '已确认')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(core.repository.getCard(card.id)).toMatchObject({ gitBranch: null, worktreePath: null })
  await recordTestTrial(core.workflow, acceptance(core, card.id).id)
  core.workflow.approve(acceptance(core, card.id).id, 'ok')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
  expect(gitState()).toEqual(initial)
  expect(git(path, 'show', ':b.ts')).toBe('personal')
  expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('changed')
})

it('does not switch back or run on a different branch while waiting for approval', async () => {
  const { core, engine, project, path, card, state, calls } = setup()
  engine.config.save(project.id, undefined, { approval: 'always' })
  await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'direct-approval', gitIsolation: 'none' })
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('awaiting_approval')
  git(path, 'switch', '-c', 'other')
  engine.act(card.id, 'approve')
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('blocked')
  expect(state()?.note).toContain('切回 main')
  expect(calls).toHaveLength(0)
  expect(git(path, 'branch', '--show-current')).toBe('other')
  git(path, 'switch', 'main')
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(state()?.branch).toBeUndefined()
})

it.each(['none', 'worktree'] as const)('can develop and verify a standalone chat feature with isolation %s', async gitIsolation => {
  const { core, engine, project, path, state, calls } = setup((_task, cwd) => {
    expect(cwd === path).toBe(gitIsolation === 'none')
    writeFileSync(join(cwd, 'a.ts'), 'const a = 2')
    return handoff
  })
  engine.config.save(project.id, undefined, { worktree: 'auto', approval: 'never' })
  const session = core.requirementSessions.create(null, '讨论')
  const message = core.requirementSessions.addMessage(session.id, 'assistant', '1. edit a.ts')
  const { revision } = core.workflow.featureSource(session.id, message.id)
  const [feature] = core.workflow.createSessionFeatures(session.id, message.id, {
    projectId: project.id, revision,
    features: [{ key: 'first', title: 'edit a.ts', body: 'edit a.ts', acceptanceCriteria: 'ok', priority: 'medium' }],
  }).created
  expect(calls).toHaveLength(0)
  await core.workflow.move(feature!.id, { toColumnKey: 'dev', requestId: 'start-chat-feature', gitIsolation })
  await core.workflow.waitForIdle()
  const flow = state(feature!.id)
  expect(flow?.phase, flow?.note).toBe('in_acceptance')
  expect(calls).toHaveLength(1)
  const review = acceptance(core, feature!.id)
  expect(review.columnKey).toBe('test')
  if (gitIsolation === 'none') {
    expect(flow?.directBranch).toBe('main')
    expect(git(path, 'branch')).toBe('* main')
    expect(git(path, 'diff', '--name-only')).toBe('a.ts')
  } else {
    expect(flow?.branch).toBeTruthy()
    expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('const a=1')
    await recordTestTrial(core.workflow, review.id)
    core.workflow.approve(review.id, 'pass')
    await core.workflow.waitForIdle()
    expect(state(feature!.id)?.phase).toBe('merged')
    expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('const a = 2')
  }
})

it('propagates explicit direct execution to feature tasks and leaves their changes together', async () => {
  const { core, engine, project, path, state, calls } = setup((task, cwd) => {
    expect(cwd).toBe(path)
    const file = task.instruction.includes('edit a.ts') ? 'a.ts' : 'b.ts'
    writeFileSync(join(cwd, file), 'updated')
    return handoff
  })
  const feature = core.cards.create({ projectId: project.id, type: 'feature', title: 'batch', columnKey: 'ready' })
  const tasks = ['a.ts', 'b.ts'].map(file => core.cards.create({
    projectId: project.id, type: 'task', title: 'edit ' + file, parentCardId: feature.id, acceptanceCriteria: 'ok',
  }))
  engine.config.save(project.id, undefined, { worktree: 'auto', approval: 'never' })
  await core.workflow.move(feature.id, { toColumnKey: 'dev', requestId: 'direct-feature', gitIsolation: 'none' })
  await core.workflow.waitForIdle()
  expect(calls).toHaveLength(2)
  for (const task of tasks) {
    expect(state(task.id)?.phase, state(task.id)?.note).toBe('in_acceptance')
    expect(state(task.id)?.directBranch).toBe('main')
  }
  expect(state(feature.id)?.phase).toBe('in_acceptance')
  expect(git(path, 'branch')).toBe('* main')
  expect(git(path, 'diff', '--name-only')).toBe('a.ts\nb.ts')
})

function reviewIssues(core: KanbanCore, projectId: string) {
  const sourceCardId = core.repository.getBoard(projectId)!.cards.find(c => c.type === 'project')!.id
  return ['a.ts', 'b.ts'].map(file => core.cards.create({
    projectId, type: 'bug', title: 'edit ' + file, sourceCardId, acceptanceCriteria: 'verify ' + file,
  }))
}

it('keeps the actual queue reason through restarts and identifies the current serial writer', async () => {
  const { project, core, engine, state, calls } = setup()
  const members = reviewIssues(core, project.id)
  const first = members[0]!, second = members[1]!
  engine.config.save(project.id, undefined, { mode: 'Solo', approval: 'always', batchFailure: 'pause' })
  core.workflow.startReviewFixes(project.id, { requestId: 'restart-queue', members, mode: 'shared', adapterType: 'test-cli' })
  await core.workflow.waitForIdle()
  expect(state(first.id)?.phase).toBe('awaiting_approval')
  const waiting = state(second.id)!
  expect(waiting).toMatchObject({ phase: 'waiting', note: expect.stringContaining('整批暂停') })
  const comments = core.repository.listComments(second.id)
  engine.recover()
  engine.recover()
  await core.workflow.waitForIdle()
  expect(core.repository.listComments(second.id)).toEqual(comments)
  expect(state(second.id)).toMatchObject({ since: waiting.since, note: waiting.note })
  engine.store.put(first.id, { ...state(first.id)!, phase: 'running' })
  engine.wake(project.id)
  await core.workflow.waitForIdle()
  expect(state(second.id)).toMatchObject({
    phase: 'waiting', since: waiting.since, note: '批次串行，等待 #' + first.cardNumber + ' 完成当前轮次',
  })
  expect(calls).toHaveLength(0)
})

it('batches ready review findings with untouched nested tasks, preserving their parents', async () => {
  const { core, project, state, engine, calls } = setup((task, cwd) => {
    const file = task.instruction.includes('edit a.ts') ? 'a.ts' : 'b.ts'
    writeFileSync(join(cwd, file), 'fixed')
    return handoff
  })
  const members = reviewIssues(core, project.id).reverse()
  const children = members.map(member => core.cards.create({
    projectId: project.id, type: 'task', title: '子任务测试', parentCardId: member.id, acceptanceCriteria: '附加验收',
  }))
  expect(core.repository.listGlobalCards().find(c => c.id === members[0]!.id)?.reviewFixCheck).toEqual({ subtaskCount: 1 })
  engine.config.save(project.id, undefined, { worktree: 'auto', approval: 'never' })
  const batch = core.workflow.startReviewFixes(project.id, {
    requestId: 'nested-findings', members, mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  expect(calls).toHaveLength(2)
  expect(calls.every(task => task.instruction.includes('附加验收') && task.instruction.includes('子任务测试'))).toBe(true)
  expect(state(batch.id)?.phase).toBe('in_acceptance')
  for (const child of children) {
    expect(core.repository.getCard(child.id)).toMatchObject({ parentCardId: child.parentCardId, columnKey: 'test' })
    expect(core.repository.listExecutions(child.id)).toHaveLength(0)
  }
})

it.each(['branch', 'depth', 'dependency'] as const)('reports the nested task blocking a review batch before submit and on stale submit (%s)', kind => {
  const { core, project, engine, card, calls } = setup()
  const members = reviewIssues(core, project.id)
  const child = core.cards.create({ projectId: project.id, type: 'task', title: 'nested', parentCardId: members[1]!.id })
  if (kind === 'branch') core.repository.setCardGitBranch(child.id, 'fix/other', Date.now())
  if (kind === 'depth') core.cards.create({ projectId: project.id, type: 'task', title: 'leaf', parentCardId: child.id })
  if (kind === 'dependency') engine.store.db.prepare('INSERT INTO card_dependencies(card_id, dependency_id) VALUES (?, ?)').run(child.id, card.id)
  const check = core.repository.listGlobalCards().find(c => c.id === members[1]!.id)!.reviewFixCheck!
  expect(check.reason).toContain('子卡 #' + child.cardNumber)
  expect(() => core.workflow.startReviewFixes(project.id, {
    requestId: 'blocked-nested', members, mode: 'shared', adapterType: 'test-cli',
  })).toThrow(check.reason)
  expect(core.repository.getCard(members[0]!.id)?.parentCardId).toBeNull()
  expect(calls).toHaveLength(0)
})

it.each(['direct','shared','independent'] as const)('runs a %s review batch through one acceptance', async mode => {
  const directories: string[] = []
  const { core, engine, project, path, state } = setup(async (task, cwd) => {
    const file = task.instruction.includes('edit a.ts') ? 'a.ts' : 'b.ts'
    directories.push(cwd)
    await delay(20)
    writeFileSync(join(cwd, file), 'fixed')
    return handoff
  })
  const members = reviewIssues(core, project.id)
  engine.config.save(project.id, undefined, { worktree: 'off', approval: 'never' })
  const input = { requestId: 'review-batch', members, mode, currentBranch: 'main', adapterType: 'test-cli' }
  const batch = core.workflow.startReviewFixes(project.id, input)
  expect(core.workflow.startReviewFixes(project.id, input).id).toBe(batch.id)
  await core.workflow.waitForIdle()
  for (const card of members) {
    expect(state(card.id)?.phase, JSON.stringify(state(card.id))).toBe('in_acceptance')
    expect(core.repository.getCard(card.id)).toMatchObject({ parentCardId: batch.id, type: 'bug', sourceCardId: card.sourceCardId })
    expect(core.repository.listExecutions(card.id).length).toBeGreaterThan(0)
    expect(acceptance(core, card.id)).toBeUndefined()
  }
  expect(directories).toHaveLength(2)
  expect(new Set(directories).size).toBe(mode === 'independent' ? 2 : 1)
  const view = core.repository.listGlobalCards().find(c => c.id === batch.id)
  expect(view?.reviewFix?.members.map(c => c.id)).toEqual(members.map(c => c.id))
  expect(view?.taskProgress?.completed).toBe(2)
  expect(git(path, 'branch', '--show-current')).toBe('main')
  expect(git(path, 'branch').split('\n')).toHaveLength(mode === 'direct' ? 1 : mode === 'shared' ? 2 : 4)
  expect(directories.includes(path)).toBe(mode === 'direct')
  expect(engine.pool.list(project.id)).toHaveLength(0)
  expect(state(batch.id)?.phase).toBe('in_acceptance')
  const review = acceptance(core, batch.id)
  expect(core.cards.checklist(review.id).map(item => item.title)).toEqual(members.map(c => '#' + c.cardNumber + ' ' + c.acceptanceCriteria))
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'pass')
  await core.workflow.waitForIdle()
  expect(state(batch.id)?.phase, state(batch.id)?.note).toBe('merged')
  for (const file of ['a.ts','b.ts']) expect(readFileSync(join(path, file), 'utf8')).toBe('fixed')
  expect(core.workflow.releaseProject(project.id, 'release')).toHaveLength(1)
  for (const card of members) expect(core.repository.getCard(card.id)?.columnKey).toBe('done')
})

it('rolls back the entire batch on conflicting bindings, stale selection and invalid execution settings', () => {
  const { core, project } = setup()
  const members = reviewIssues(core, project.id)
  const input = { requestId: 'r', members, mode: 'shared' as const, adapterType: 'test-cli' }
  expect(() => core.workflow.startReviewFixes(project.id, { ...input, adapterType: 'missing' })).toThrow()
  expect(() => core.workflow.startReviewFixes(project.id, { ...input, mode: 'direct', currentBranch: 'another' })).toThrow()
  expect(() => core.workflow.startReviewFixes(project.id, { ...input, members: [members[0]!, members[0]!] })).toThrow()
  core.repository.setCardGitBranch(members[1]!.id, 'user-branch', members[1]!.updatedAt)
  expect(() => core.workflow.startReviewFixes(project.id, input)).toThrow(/分支/)
  expect(core.repository.getCard(members[0]!.id)).toMatchObject({ columnKey: 'ready', parentCardId: null, gitBranch: null })
  expect(core.repository.listGlobalCards().some(c => c.reviewFix)).toBe(false)
  expect(core.repository.listUnsettledTriggers()).toHaveLength(0)
})

it('pauses a shared batch for an answer, preserves WIP and retries only the failed item', async () => {
  let repaired = false
  let firstRuns = 0
  const { core, engine, project, state } = setup((task, cwd) => {
    if (task.instruction.includes('edit a.ts')) {
      firstRuns++
      if (task.instruction.includes('confirmed')) {
        expect(readFileSync(join(cwd, 'a.ts'), 'utf8')).toBe('partial')
        return handoff
      }
      writeFileSync(join(cwd, 'a.ts'), 'partial')
      return block('QUESTION', { question: 'continue?', options: ['yes','no'], blocking: true, kind: 'requirement' })
    }
    expect(readFileSync(join(cwd, 'a.ts'), 'utf8')).toBe('partial')
    if (repaired) writeFileSync(join(cwd, 'b.ts'), task.instruction.includes('still needs a fix') ? 'rechecked' : 'fixed')
    return repaired ? handoff : 'invalid'
  })
  const members = reviewIssues(core, project.id)
  const first = members[0]!.id
  const second = members[1]!.id
  engine.store.dependencies(second, { requestId: 'depends-on-first', expectedUpdatedAt: members[1]!.updatedAt, dependencies: [first] })
  members[1] = engine.store.card(second)
  const parent = core.workflow.startReviewFixes(project.id, { requestId: 'pause', members, mode: 'shared', adapterType: 'test-cli' })
  await core.workflow.waitForIdle()
  expect(state(first)?.phase).toBe('awaiting_answer')
  expect(state(second)?.phase).toBe('waiting')
  expect(state(first)?.wip).toBeTruthy()
  expect(core.projects.globalBoard().pendingAnswers?.some(c => c.id === first)).toBe(true)
  engine.act(first, 'answer', 'confirmed')
  await core.workflow.waitForIdle()
  expect(state(first)?.phase, state(first)?.note).toBe('verified')
  expect(state(second)?.phase, state(second)?.note).toBe('blocked')
  expect(acceptance(core, parent.id)).toBeUndefined()
  await expect(core.workflow.move(parent.id, { requestId: 'skip', toColumnKey: 'test' })).rejects.toThrow()
  repaired = true
  engine.act(second, 'retry')
  await core.workflow.waitForIdle()
  expect(state(parent.id)?.phase).toBe('in_acceptance')
  expect(firstRuns).toBe(2)
  const review = acceptance(core, parent.id)
  core.workflow.reject(review.id, 'rework', '#' + members[1]!.cardNumber + ' still needs a fix')
  await core.workflow.waitForIdle()
  expect(acceptance(core, parent.id)?.id).toBe(review.id)
  expect(firstRuns).toBe(2)
  expect(state(parent.id)?.phase).toBe('in_acceptance')
})

it('blocks failed workspace writes without asking a product question and retries on the same branch', async () => {
  let denied = true
  const { core, engine, project, card, state, path } = setup((_task, cwd) => {
    if (denied) return block('QUESTION', {
      kind: 'implementation', question: 'apply_patch 返回 approval request failed，无法写入', options: ['重试'], blocking: true,
    })
    writeFileSync(join(cwd, 'a.ts'), 'const a=2')
    return handoff
  })
  engine.config.save(project.id, undefined, { approval: 'never' })
  await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'w', gitIsolation: 'none' })
  await core.workflow.waitForIdle()
  expect(state()).toMatchObject({ phase: 'blocked', reason: 'write_permission', directBranch: 'main' })
  expect(core.repository.listPendingAnswers()).toEqual([])
  const since = state()!.since
  const retry = (time: number, mode: string) => core.workflow.retryWrite(card.id, time, 'test-cli', mode)
  expect(() => retry(since, 'read-only')).toThrow('可写')
  expect(() => retry(since - 1, 'workspace-write')).toThrow('已更新')
  denied = false
  retry(since, 'workspace-write')
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('in_acceptance')
  expect(core.repository.getCard(card.id)?.gitBranch).toBeNull()
  expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('const a=2')
})

it('retries a shared review WIP and accepts the removal of out-of-scope changes only when clean', async () => {
  let revert = false
  const { core, engine, project, path, state, calls } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'fixed')
    if (revert) git(cwd, 'restore', '--source=HEAD', '--staged', '--worktree', 'b.ts')
    else writeFileSync(join(cwd, 'b.ts'), 'unplanned')
    return handoff
  })
  const card = reviewIssues(core, project.id)[0]!
  const batch = core.workflow.startReviewFixes(project.id, {
    requestId: 'shared-scope', members: [card], mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase).toBe('blocked')
  expect(git(path, 'show', state(card.id)!.wip + ':b.ts')).toBe('unplanned')
  revert = true
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase, state(card.id)?.note).toBe('in_acceptance')
  expect(calls.length).toBe(3)
  expect(git(path, 'diff', '--name-only', 'main', state(batch.id)!.branch!)).toBe('a.ts')
})

it('revalidates a clean WIP left by a previous scope failure without another model call', async () => {
  const { core, engine, project, state, calls } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'fixed')
    writeFileSync(join(cwd, 'b.ts'), 'extra')
    return handoff
  })
  const card = reviewIssues(core, project.id)[0]!
  core.workflow.startReviewFixes(project.id, {
    requestId: 'legacy-scope', members: [card], mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  const flow = state(card.id)!
  expect(flow.phase).toBe('blocked')
  // 模拟旧版已恢复 b.ts，却仍将其列入 actual 的 WIP。
  const cwd = project.path
  git(cwd, 'switch', flow.branch!)
  git(cwd, 'restore', '--source=HEAD^', '--staged', '--worktree', 'b.ts')
  git(cwd, 'commit', '--amend', '--no-edit')
  flow.wip = head(cwd)
  git(cwd, 'switch', 'main')
  engine.store.put(card.id, flow)
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase, state(card.id)?.note).toBe('in_acceptance')
  expect(calls).toHaveLength(2)
  expect(engine.store.latest(card.id, 'step_handoff')).toMatchObject({ files: ['a.ts'], resumedFrom: flow.group })
})

it('plans a requested audit update and includes a matching new test alongside it without a repair round', async () => {
  const audit = 'docs/api-接口盘点与问题审计.md'
  const { core, engine, project, path, calls, state } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'fixed')
    writeFileSync(join(cwd, 'a.test.ts'), 'new test')
    writeFileSync(join(cwd, audit), 'updated')
    return handoff
  })
  mkdirSync(join(path, 'docs'), { recursive: true })
  writeFileSync(join(path, audit), 'audit')
  git(path, 'add', 'docs')
  git(path, 'commit', '-m', 'audit')
  const sourceCardId = reviewIssues(core, project.id)[0]!.sourceCardId!
  const card = core.cards.create({ projectId: project.id, sourceCardId, type: 'bug',
    title: 'edit a.ts', body: '来源 `' + audit + '` · BUG-04', acceptanceCriteria: '补充回归测试，更新审计文档中 BUG-04 的状态。' })
  core.workflow.startReviewFixes(project.id, {
    requestId: 'audit-and-tests', members: [card], mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase, state(card.id)?.note).toBe('in_acceptance')
  expect(engine.store.latest(card.id, 'repair')).toBeUndefined()
  expect(engine.store.latest(card.id, 'regression_tests')).toMatchObject({ files: ['a.test.ts'] })
  expect(engine.store.latest(card.id, 'targets')).toEqual(expect.arrayContaining(['a.ts', audit, 'a.test.ts']))
  expect(calls).toHaveLength(1)
})

it('recovers only the requested new test in an inferred direct scope and wakes the next member', async () => {
  const { core, engine, project, state, calls, path } = setup((task, cwd) => {
    if (task.instruction.includes('edit b.ts')) writeFileSync(join(cwd, 'b.ts'), 'second')
    else {
      writeFileSync(join(cwd, 'a.ts'), 'fixed')
      mkdirSync(join(cwd, 'tests'), { recursive: true })
      writeFileSync(join(cwd, 'tests/roundTrip.test.ts'), 'test')
    }
    return handoff
  })
  const other = reviewIssues(core, project.id)[1]!
  const card = core.cards.create({ projectId: project.id, sourceCardId: other.sourceCardId!, type: 'bug',
    title: 'edit a.ts', acceptanceCriteria: '新增往返测试' })
  writeFileSync(join(path, 'unrelated.txt'), 'untouched')
  engine.config.save(project.id, undefined, { sensitive: ['tests/**'] })
  core.workflow.startReviewFixes(project.id, {
    requestId: 'direct-scope', members: [card, other], mode: 'direct', currentBranch: 'main', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase).toBe('blocked')
  expect(state(other.id)?.phase).toBe('verified')
  engine.config.save(project.id, undefined, { sensitive: [] })
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase, state(card.id)?.note).toBe('in_acceptance')
  expect(state(other.id)?.phase).toBe('in_acceptance')
  expect(engine.store.latest(card.id, 'regression_tests')).toMatchObject({ files: ['tests/roundTrip.test.ts'] })
  expect(engine.store.latest(card.id, 'targets')).toEqual(['a.ts', 'tests/roundTrip.test.ts'])
  expect(calls).toHaveLength(3)
  expect(readFileSync(join(path, 'unrelated.txt'), 'utf8')).toBe('untouched')
})

it('keeps host pnpm engine checks out of project commands without changing the host environment', async () => {
  const { path } = setup()
  vi.stubEnv('npm_config_engine_strict', 'true')
  vi.stubEnv('npm_package_json', join(path, 'host', 'package.json'))
  vi.stubEnv('npm_package_name', 'zephyr-kanban')
  const readEnv = () => command(path, process.execPath, ['-p', 'String(process.env.npm_config_engine_strict)'],
    5, new AbortController().signal)
  try {
    expect((await readEnv()).fragment.trim()).toBe('undefined')
    expect(process.env.npm_config_engine_strict).toBe('true')
    vi.stubEnv('npm_package_name', 'other')
    expect((await readEnv()).fragment.trim()).toBe('true')
  } finally {
    vi.unstubAllEnvs()
  }
})

it.each(['allow', 'decline', 'retry'] as const)('checks existing test edits against the selected answer (%s)', async choice => {
  const allow = '允许 a.test.ts 和 app.test.ts，保留完整回归测试'
  const decline = '维持现有范围，撤回两个测试文件的改动'
  let asked = false
  const tests = ['src/a.test.ts', 'src/app.test.ts']
  const { core, engine, project, path, state, calls } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'src/a.ts'), 'fixed')
    for (const file of tests) writeFileSync(join(cwd, file), 'updated')
    if (!asked) {
      asked = true
      return block('QUESTION', { kind: 'requirement', question: '扩大测试范围？', options: [allow, decline], blocking: true })
    }
    return handoff
  })
  mkdirSync(join(path, 'src'))
  for (const file of ['src/a.ts', ...tests]) writeFileSync(join(path, file), 'old')
  git(path, 'add', 'src')
  git(path, 'commit', '-m', 'existing tests')
  const sourceCardId = reviewIssues(core, project.id)[0]!.sourceCardId!
  const card = core.cards.create({ projectId: project.id, sourceCardId, type: 'bug',
    title: 'edit src/a.ts', acceptanceCriteria: '新增回归测试' })
  core.workflow.startReviewFixes(project.id, {
    requestId: 'test-answer', members: [card], mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase).toBe('awaiting_answer')
  if (choice === 'retry') engine.config.save(project.id, undefined, { glue: ['**/app.test.ts'] })
  engine.act(card.id, 'answer', choice === 'decline' ? decline : allow)
  await core.workflow.waitForIdle()
  if (choice !== 'allow') {
    expect(state(card.id)?.note).toContain('越界写入')
    expect(engine.store.latest(card.id, 'scope_extension')).toBeUndefined()
    if (choice === 'decline') return
    const count = calls.length
    engine.config.save(project.id, undefined, { glue: [] })
    engine.act(card.id, 'retry')
    await core.workflow.waitForIdle()
    expect(calls).toHaveLength(count)
  }
  expect(state(card.id)?.phase, state(card.id)?.note).toBe('in_acceptance')
  expect(engine.store.latest(card.id, 'scope_extension')).toMatchObject({ approvedBy: 'human', files: tests })
  expect(engine.store.latest(card.id, 'targets')).toEqual(expect.arrayContaining(['src/a.ts', ...tests]))
})

it('includes new colocated and nested tests requested by the acceptance criteria', async () => {
  const { core, engine, project, path, state } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'src/a.ts'), 'fixed')
    mkdirSync(join(cwd, 'src/__tests__'), { recursive: true })
    writeFileSync(join(cwd, 'src/a.test.ts'), 'test')
    writeFileSync(join(cwd, 'src/__tests__/a.spec.js'), 'test')
    writeFileSync(join(cwd, 'src/__tests__/a.html'), '<html></html>')
    return handoff
  })
  mkdirSync(join(path, 'src'))
  writeFileSync(join(path, 'src/a.ts'), 'old')
  git(path, 'add', 'src')
  git(path, 'commit', '-m', 'src')
  const sourceCardId = reviewIssues(core, project.id)[0]!.sourceCardId!
  const card = core.cards.create({ projectId: project.id, sourceCardId, type: 'bug',
    title: 'edit src/a.ts', acceptanceCriteria: '新增 a.test.ts 用例' })
  core.workflow.startReviewFixes(project.id, {
    requestId: 'nested-tests', members: [card], mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase, state(card.id)?.note).toBe('in_acceptance')
  expect(engine.store.latest(card.id, 'regression_tests')).toMatchObject({
    files: expect.arrayContaining(['src/a.test.ts', 'src/__tests__/a.spec.js', 'src/__tests__/a.html']),
  })
})

it('offers exact test paths on the first scope failure and verifies the saved work on consent', async () => {
  const file = 'tests/drag.mjs'
  const { core, engine, project, path, state, calls } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'fixed')
    writeFileSync(join(cwd, file), 'more tests')
    return handoff
  })
  mkdirSync(join(path, 'tests'))
  writeFileSync(join(path, file), 'existing tests')
  git(path, 'add', file)
  git(path, 'commit', '-m', 'existing tests')
  const card = reviewIssues(core, project.id)[0]!
  core.workflow.startReviewFixes(project.id, {
    requestId: 'scope-choice', members: [card], mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase, state(card.id)?.note).toBe('awaiting_answer')
  expect(state(card.id)?.question).toContain(file)
  const question = engine.store.latest<{ options: string[] }>(card.id, 'QUESTION')!
  const count = calls.length
  engine.act(card.id, 'answer', question.options[0]!)
  await core.workflow.waitForIdle()
  expect(calls).toHaveLength(count)
  expect(state(card.id)?.phase, state(card.id)?.note).toBe('in_acceptance')
  expect(engine.store.latest(card.id, 'scope_extension')).toMatchObject({ approvedBy: 'human', files: [file] })
})

it('prepares missing pnpm workspace type declarations before L1, skipping unrelated builds and existing types', async () => {
  const { path } = setup()
  const manifest = (dir: string, pkg: object) => {
    mkdirSync(join(path, dir), { recursive: true })
    writeFileSync(join(path, dir, 'package.json'), JSON.stringify(pkg))
  }
  manifest('.', { private: true,
    scripts: { build: 'pnpm -r build', typecheck: 'node -e "require(\'fs\').accessSync(\'packages/lib/dist/index.d.ts\')"' } })
  writeFileSync(join(path, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n')
  writeFileSync(join(path, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"\n')
  manifest('packages/app', { name: 'app', dependencies: { lib: 'workspace:*' }, scripts: { start: 'node app.js' } })
  for (const name of ['lib', 'unrelated']) {
    manifest('packages/' + name, { name, types: './dist/index.d.ts', scripts: { build: 'tsc -p tsconfig.json' } })
  }
  mkdirSync(join(path, 'node_modules/.bin'), { recursive: true })
  writeFileSync(join(path, 'node_modules/.bin/tsc'), '#!/bin/sh\nmkdir -p dist && touch dist/index.d.ts\n', { mode: 0o755 })
  const snap = snapshot(path)
  const runs: string[] = []
  const check = () => verify(path, snap, 'L1', ['packages/app/main.ts'], [], defaults, new AbortController().signal,
    result => runs.push(result.command))
  expect(await check()).toBeNull()
  expect(await check()).toBeNull()
  expect(runs).toEqual(['pnpm run build', 'pnpm run typecheck', 'pnpm run typecheck'])
})

it('parks a failed shared edit, skips its dependents and replays only that edit on retry', async () => {
  let retry = false
  const seen: string[] = []
  const { core, engine, project, state, path } = setup((task, cwd) => {
    const file = task.instruction.includes('edit a.ts') ? 'a.ts' : task.instruction.includes('edit b.ts') ? 'b.ts' : 'c.ts'
    seen.push(file)
    if (file === 'a.ts' && !retry) {
      writeFileSync(join(cwd, file), 'partial')
      return 'invalid'
    }
    if (file === 'c.ts') expect(readFileSync(join(cwd, 'a.ts'), 'utf8')).toBe('const a=1')
    if (file === 'a.ts') {
      expect(readFileSync(join(cwd, 'a.ts'), 'utf8')).toBe('partial')
      expect(readFileSync(join(cwd, 'c.ts'), 'utf8')).toBe('fixed')
    }
    writeFileSync(join(cwd, file), 'fixed')
    return handoff
  })
  writeFileSync(join(path, 'c.ts'), 'const c=1')
  git(path, 'add', 'c.ts')
  git(path, 'commit', '-m', 'third')
  const members = reviewIssues(core, project.id)
  const first = members[0]!, dependent = members[1]!
  engine.store.dependencies(dependent.id, { requestId: 'dep', expectedUpdatedAt: dependent.updatedAt, dependencies: [first.id] })
  const third = core.cards.create({ projectId: project.id, type: 'bug', sourceCardId: first.sourceCardId!,
    title: 'edit c.ts', acceptanceCriteria: 'verify c.ts' })
  const parent = core.workflow.startReviewFixes(project.id, { requestId: 'continue', mode: 'shared',
    members: [first, engine.store.card(dependent.id), third], adapterType: 'test-cli' })
  await core.workflow.waitForIdle()
  expect(state(first.id)?.phase).toBe('blocked')
  expect(state(dependent.id)?.phase).toBe('waiting')
  expect(state(third.id)?.phase, state(third.id)?.note).toBe('verified')
  expect(git(path, 'show', state(first.id)!.wip + ':a.ts')).toBe('partial')
  expect(git(path, 'show', state(third.id)!.head + ':a.ts')).toBe('const a=1')
  expect(acceptance(core, parent.id)).toBeUndefined()
  retry = true
  engine.act(first.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state(first.id)?.phase, state(first.id)?.note).toBe('in_acceptance')
  expect(state(dependent.id)?.phase, state(dependent.id)?.note).toBe('in_acceptance')
  expect(seen.slice(-3)).toEqual(['c.ts', 'a.ts', 'b.ts'])
  expect(state(parent.id)?.phase).toBe('in_acceptance')
})

it('isolates work at the selected review base and keeps it as the acceptance target', async () => {
  const { core, engine, project, state, path } = setup((task, cwd) => {
    expect(readFileSync(join(cwd, 'review.ts'), 'utf8')).toBe('review')
    writeFileSync(join(cwd, task.instruction.includes('edit a.ts') ? 'a.ts' : 'b.ts'), 'fixed')
    return handoff
  })
  git(path, 'switch', '-c', 'review-source')
  writeFileSync(join(path, 'review.ts'), 'review')
  git(path, 'add', 'review.ts')
  git(path, 'commit', '-m', 'review source')
  writeFileSync(join(path, 'review.ts'), 'local')
  const members = reviewIssues(core, project.id)
  const input = { requestId: 'custom-base', members, mode: 'shared' as const, adapterType: 'test-cli' }
  expect(() => core.workflow.startReviewFixes(project.id, { ...input, gitBase: 'missing' })).toThrow('基线')
  const parent = core.workflow.startReviewFixes(project.id, { ...input, gitBase: 'review-source' })
  await core.workflow.waitForIdle()
  expect(state(parent.id)).toMatchObject({ phase: 'in_acceptance', target: 'review-source' })
  expect(readFileSync(join(path, 'review.ts'), 'utf8')).toBe('local')
  expect(engine.store.state(members[1]!.id)?.target).toBe('review-source')
})

it('keeps approval on the sensitive item and verifies an unrelated sibling without granting approval', async () => {
  const { core, engine, project, state, calls } = setup((task, cwd) => {
    writeFileSync(join(cwd, task.instruction.includes('edit a.ts') ? 'a.ts' : 'b.ts'), 'fixed')
    return handoff
  })
  const members = reviewIssues(core, project.id)
  engine.config.save(project.id, undefined, { sensitive: ['a.ts'], approval: 'conditional' })
  const parent = core.workflow.startReviewFixes(project.id, { requestId: 'approve-one', members, mode: 'shared', adapterType: 'test-cli' })
  await core.workflow.waitForIdle()
  const first = members[0]!.id
  expect(state(first)).toMatchObject({ phase: 'awaiting_approval', plan: { sensitiveFiles: ['a.ts'] } })
  expect(state(members[1]!.id)?.phase).toBe('verified')
  expect(calls).toHaveLength(1)
  expect(acceptance(core, parent.id)).toBeUndefined()
  engine.act(first, 'approve')
  await core.workflow.waitForIdle()
  expect(state(parent.id)?.phase).toBe('in_acceptance')
})

it('sends Vite verification builds to a temporary directory when output is tracked', async () => {
  const { path } = setup()
  mkdirSync(join(path, 'studio'))
  writeFileSync(join(path, 'studio/index.html'), 'original')
  writeFileSync(join(path, 'vite.config.ts'), "export default { build: { outDir: 'studio' } }")
  writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }))
  git(path, 'add', 'studio')
  git(path, 'commit', '-m', 'tracked build')
  mkdirSync(join(path, 'node_modules/.bin'), { recursive: true })
  writeFileSync(join(path, 'node_modules/.bin/vite'), '#!/bin/sh\ntest "$2" = --outDir && test -d "$3" && echo built > "$3/index.html"\n', { mode: 0o755 })
  const result = await verify(path, snapshot(path), 'L2', ['a.ts'], [], defaults, new AbortController().signal, () => {})
  expect(result).toBeNull()
  expect(readFileSync(join(path, 'studio/index.html'), 'utf8')).toBe('original')
})

it('requires an explicit plan change for new files after approval and rechecks the saved handoff', async () => {
  const { core, engine, project, state, calls } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'fixed')
    writeFileSync(join(cwd, 'test.config.ts'), 'test config')
    return handoff
  })
  const card = reviewIssues(core, project.id)[0]!
  engine.config.save(project.id, undefined, { sensitive: ['a.ts', '**/*config*'], approval: 'conditional' })
  core.workflow.startReviewFixes(project.id, {
    requestId: 'approved-scope', members: [card], mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  engine.act(card.id, 'approve')
  await core.workflow.waitForIdle()
  expect(state(card.id)).toMatchObject({ phase: 'awaiting_approval', writeScope: ['a.ts'],
    plan: { sensitiveFiles: ['a.ts', 'test.config.ts'] } })
  expect(state(card.id)?.wip).toBeTruthy()
  expect(() => engine.act(card.id, 'answer', '同意')).toThrow()
  engine.act(card.id, 'approve')
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase).toBe('in_acceptance')
  expect(engine.store.latest(card.id, 'approval')).toMatchObject({
    plan: { steps: [{ scope: ['a.ts', 'test.config.ts'] }] },
  })
  expect(calls).toHaveLength(1)
})

function leadPlan() {
  return block('RUN_PLAN', { contract: {}, steps: ['a','b'].map(key => ({
    key, instruction: 'worker-' + key, role: 'backend', scope: [key + '.ts'], dependsOn: [], parallel: false,
  })) })
}
it.each(['done', 'incomplete'])('distinguishes work assigned to the next step from current obligations (%s)', async variant => {
  const { project, engine, start, state, calls } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) return block('RUN_PLAN', {
      contract: {}, steps: [
        { key: 'a', role: 'backend', scope: ['a.ts'], instruction: 'implement API', dependsOn: [] },
        { key: 'b', role: 'frontend', scope: ['b.ts'], instruction: 'integrate UI', dependsOn: ['a'] },
      ],
    })
    if (task.instruction.includes('<<<VERDICT>>>')) return verdict
    if (!task.instruction.includes('<<<STEP_REPORT>>>')) return handoff
    const first = task.instruction.includes('implement API')
    writeFileSync(join(cwd, first ? 'a.ts' : 'b.ts'), 'updated')
    if (first) return block('STEP_REPORT', {
      changedFiles: ['a.ts'], deviations: [], assumptions: [], summary: '界面由下一步接入',
      unfinished: variant === 'incomplete' ? ['本步遗漏了错误处理，需要后续补齐'] : [],
    })
    return report
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'never', maxRework: 0 })
  await start()
  const steps = calls.filter(task => task.instruction.includes('<<<STEP_REPORT>>>'))
  expect(steps[0]!.instruction).toContain('"downstream":[{"key":"b","role":"frontend","scope":["b.ts"]}]')
  expect(steps[0]!.instruction).toContain('unfinished 只列本步骤尚未完成的工作')
  expect(steps[0]!.instruction).not.toContain('integrate UI')
  if (variant === 'incomplete') {
    expect(state()).toMatchObject({ phase: 'blocked', note: expect.stringContaining('遗漏了错误处理') })
    expect(steps).toHaveLength(1)
  } else {
    expect(state()?.phase, state()?.note).toBe('in_acceptance')
    expect(steps).toHaveLength(2)
    expect(steps[1]!.instruction).not.toContain('"downstream"')
  }
})
it.each(['auto','manual','limit'] as const)('gates handoff on a passing lead verdict and targets one rework step (%s)', async mode => {
  let reviews = 0, handoffs = 0
  const steps: string[] = []
  const { core, card, project, engine, state, start } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) return leadPlan()
    if (task.instruction.includes('<<<VERDICT>>>')) {
      reviews++
      if (reviews > 1 && mode !== 'limit') {
        expect(readFileSync(join(cwd, 'b.ts'), 'utf8')).toBe('repaired')
        return verdict
      }
      return block('VERDICT', {
        decision: 'rework', summary: 'fix b.ts', evidence: ['a.ts passed', 'b.ts needs a correction'],
        issues: [{ step: 'b', file: 'b.ts', line: 9, description: 'legacy input lost', suggestion: 'cover a missing version' }],
      })
    }
    if (task.instruction.includes('<<<STEP_REPORT>>>')) {
      const key = task.instruction.includes('worker-a') ? 'a' : 'b'
      steps.push(key)
      if (reviews) {
        expect(task.instruction).toContain('b.ts:9')
        expect(task.instruction).toContain('legacy input lost')
        expect(task.instruction).toContain('cover a missing version')
      }
      writeFileSync(join(cwd, key + '.ts'), task.instruction.includes('needs a correction') ? 'repaired' : 'initial')
      return report
    }
    handoffs++
    return handoff
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'never', worktree: 'auto',
    reviewRework: mode === 'manual' ? 'manual' : 'auto', maxRework: 1 })
  await start()
  expect(steps, state()?.note).toEqual(mode === 'manual' ? ['a','b'] : ['a','b','b'])
  expect(reviews).toBe(mode === 'manual' ? 1 : 2)
  expect(handoffs).toBe(mode === 'auto' ? 1 : 0)
  if (mode === 'auto') expect(state()?.phase).toBe('in_acceptance')
  else {
    expect(state()).toMatchObject({ phase: 'blocked', reason: 'rework_exhausted' })
    expect(state()?.note).toContain('needs a correction')
    expect(state()?.note).toContain('legacy input lost')
    expect(acceptance(core, card.id)).toBeUndefined()
  }
})

it.each(['text', 'file', 'outside', 'unmapped'] as const)('preserves review details without widening write scope (%s)', async variant => {
  const issues = {
    text: ['b.ts needs the original payload'],
    file: [{ file: 'b.ts', description: 'missing payload', recommendation: 'restore it' }],
    outside: [{ step: 'b', file: 'other.ts', description: 'check the original payload' }],
    unmapped: [{ step: 'unknown', description: 'check the original payload' }],
  }
  const { project, start, state, engine } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) return leadPlan()
    if (task.instruction.includes('<<<VERDICT>>>')) return block('VERDICT', {
      summary: 'changes required', decision: 'rework', evidence: ['checks completed'], issues: issues[variant],
    })
    writeFileSync(join(cwd, task.instruction.includes('worker-a') ? 'a.ts' : 'b.ts'), 'changed')
    return report
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'never', reviewRework: 'manual' })
  await start()
  expect(state()).toMatchObject({ phase: 'blocked', reason: 'rework_exhausted' })
  expect(state()?.feedback).toContain('payload')
  if (variant === 'file') expect(state()?.feedback).toContain('restore it')
  expect(state()?.reworkSteps).toEqual(variant === 'unmapped' ? ['a', 'b'] : ['b'])
  expect(state()?.plan?.steps.flatMap(step => step.scope)).toEqual(['a.ts', 'b.ts'])
})

it.each(['legacy', 'edited'] as const)('recovers missing findings only for an exact older verdict on explicit retry (%s)', async variant => {
  let retry = false
  const { card, project, start, state, engine, core, calls } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) return leadPlan()
    if (task.instruction.includes('<<<VERDICT>>>')) return retry ? verdict : block('VERDICT', {
      decision: 'rework', summary: 'missing case', evidence: ['b.ts needs a fix'],
      issues: [{ step: 'b', file: 'b.ts', description: 'test a missing version' }],
    })
    if (!task.instruction.includes('<<<STEP_REPORT>>>')) return handoff
    writeFileSync(join(cwd, task.instruction.includes('worker-a') ? 'a.ts' : 'b.ts'), retry ? 'repaired' : 'initial')
    return report
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'never', worktree: 'auto', reviewRework: 'manual' })
  await start()
  expect(state()?.reason).toBe('rework_exhausted')
  const old = '主审要求返工 missing case\nb.ts needs a fix'
  const feedback = variant === 'legacy' ? old : 'updated feedback'
  engine.store.put(card.id, { ...state()!, feedback, note: feedback })
  engine.store.record(card.id, 'VERDICT', { decision: 'rework', summary: 'missing case',
    evidence: ['b.ts needs a fix'], issues: ['wrong group'] }, 'unrelated')
  retry = true
  calls.length = 0
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  const step = calls.find(t => t.instruction.includes('<<<STEP_REPORT>>>') && t.instruction.includes('worker-b'))
  expect(step?.instruction).toContain(variant === 'legacy' ? 'test a missing version' : 'updated feedback')
  expect(step?.instruction).not.toContain('wrong group')
  if (variant === 'edited') expect(step?.instruction).not.toContain('test a missing version')
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
})

it('does not accept an edit or a commit made during a read-only verdict', async () => {
  const { project, engine, state, start, path, core, card } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) return leadPlan()
    if (task.instruction.includes('<<<STEP_REPORT>>>')) {
      writeFileSync(join(cwd, task.instruction.includes('worker-a') ? 'a.ts' : 'b.ts'), 'changed')
      return report
    }
    if (task.instruction.includes('<<<VERDICT>>>')) {
      expect(cwd).not.toBe(path)
      writeFileSync(join(cwd, 'b.ts'), 'not allowed')
      git(cwd, 'add', '.')
      git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-m', 'unexpected')
      return verdict
    }
    return handoff
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'never' })
  const original = head(path)
  await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'read-only-guard', gitIsolation: 'none' })
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('blocked')
  expect(state()?.note).toContain('只读')
  expect(head(path)).toBe(original)
  expect(readFileSync(join(path, 'b.ts'), 'utf8')).toBe('changed')
  expect(acceptance(core, card.id)).toBeUndefined()
})

it.each(['sibling', 'mixed'] as const)('rechecks a direct batch after a paused sibling fixes its test (%s)', async mode => {
  const test = 'tests/databaseUrl.test.js'
  const { core, project, path, engine, state, calls } = setup((task, cwd) => {
    if (task.instruction.includes('edit a.ts')) {
      writeFileSync(join(cwd, 'a.ts'), 'db change')
      writeFileSync(join(cwd, test), "require('node:test')('db configuration', () => { throw Error('missing rejection') })")
    } else writeFileSync(join(cwd, 'b.ts'), 'cors change')
    return handoff
  })
  mkdirSync(join(path, 'tests'))
  writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { test: 'node --test --test-reporter=spec' } }))
  if (mode === 'mixed') writeFileSync(join(path, 'tests/other.test.js'), "throw Error('other failure')")
  git(path, 'add', '.')
  git(path, 'commit', '-m', 'run tests')
  const members = reviewIssues(core, project.id)
  const [owner, sibling] = [members[0]!, members[1]!]
  engine.config.save(project.id, undefined, { maxRework: 0 })
  const batch = core.workflow.startReviewFixes(project.id, {
    requestId: 'sibling-verification', members, mode: 'direct', currentBranch: 'main', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  expect(calls).toHaveLength(2)
  expect(state(owner.id)?.phase).toBe('awaiting_answer')
  if (mode === 'mixed') {
    expect(state(sibling.id)?.phase).toBe('blocked')
    expect(state(sibling.id)?.waitingForTests).toBeUndefined()
    return
  }
  expect(state(sibling.id)?.phase, state(sibling.id)?.note).toBe('waiting')
  expect(state(sibling.id)?.note).toContain('#' + owner.cardNumber)
  expect(state(sibling.id)?.waitingForTests).toEqual({ owners: [owner.id], files: [test] })
  expect(state(sibling.id)?.failures).toEqual([])
  expect(engine.store.latest(sibling.id, 'rework')).toBeUndefined()
  expect(acceptance(core, batch.id)).toBeUndefined()
  writeFileSync(join(path, test), "require('node:test')('db configuration', () => {})")
  engine.act(owner.id, 'answer', state(owner.id)!.question!.split('\n')[1]!)
  await core.workflow.waitForIdle()
  expect(calls).toHaveLength(2)
  expect(state(sibling.id)?.waitingForTests).toBeUndefined()
  expect(state(sibling.id)?.phase, state(sibling.id)?.note).toBe('in_acceptance')
  expect(state(batch.id)?.phase).toBe('in_acceptance')
  const verified = engine.store.history(sibling.id).filter(item => item.kind === 'verification')
  expect(verified.map(item => item.payload)).toEqual(expect.arrayContaining([
    expect.objectContaining({ level: 'L2', exitCode: 1, failedTests: [test] }),
    expect.objectContaining({ level: 'L2', exitCode: 0 }),
    expect.objectContaining({ level: 'L3', exitCode: 0 }),
  ]))
}, 15000)

it('pauses later batch members on request, explaining the exact cause', async () => {
  const { core, project, engine, state, calls } = setup(() => 'invalid')
  const members = reviewIssues(core, project.id)
  engine.config.save(project.id, undefined, { batchFailure: 'pause' })
  core.workflow.startReviewFixes(project.id, { requestId: 'pause-policy', members, mode: 'shared', adapterType: 'test-cli' })
  await core.workflow.waitForIdle()
  expect(state(members[0]!.id)?.phase).toBe('blocked')
  expect(state(members[1]!.id)?.phase).toBe('waiting')
  expect(state(members[1]!.id)?.note).toContain('#' + members[0]!.cardNumber)
  expect(calls).toHaveLength(2)
})

it('targets #20 precisely within the selected batch, validates IDs and clears parent acceptance until rechecked', async () => {
  const pause = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let rework = false
  const ids: string[] = []
  const { core, project, engine, state, path } = setup(async (task, cwd) => {
    if (rework) {
      ids.push(task.cardId)
      pause.resolve()
      await resume.promise
    }
    writeFileSync(join(cwd, task.title.includes('a.ts') ? 'a.ts' : 'b.ts'), rework ? 'revised' : 'changed')
    return handoff
  })
  const source = core.projects.globalBoard().cards.find(c => c.type === 'project')!
  const first = core.cards.create({ type: 'bug', projectId: project.id, title: 'edit a.ts', sourceCardId: source.id })
  // Ensure the scenario uses #2 and #20, even where board numbering includes the project card.
  core.database.prepare('UPDATE cards SET card_number=302 WHERE project_id=? AND card_number=2').run(project.id)
  core.database.prepare('UPDATE cards SET card_number=2 WHERE id=?').run(first.id)
  const second = core.cards.create({ type: 'bug', projectId: project.id, title: 'edit b.ts', sourceCardId: source.id })
  core.database.prepare('UPDATE cards SET card_number=20 WHERE id=?').run(second.id)
  const members = [engine.store.card(first.id), engine.store.card(second.id)]
  const parent = core.workflow.startReviewFixes(project.id, { requestId: 'numbers', members, mode: 'shared', adapterType: 'test-cli' })
  await core.workflow.waitForIdle()
  const review = acceptance(core, parent.id)
  const otherPath = mkdtempSync(join(tmpdir(), 'zk-other-'))
  cleanup.push(() => rmSync(otherPath, { recursive: true, force: true }))
  const other = core.projects.create({ name: 'Other', path: otherPath })
  const wrong = core.cards.create({ type: 'bug', projectId: other.id, title: 'unrelated' })
  expect(() => core.workflow.reject(review.id, 'wrong', 'fix', { targetCardId: wrong.id })).toThrow('返工对象')
  expect(state(parent.id)?.phase).toBe('in_acceptance')
  rework = true
  core.workflow.reject(review.id, 'numbers-reject', '#20 需要继续处理，a.ts 仅用作对照')
  await pause.promise
  expect(state(parent.id)?.phase).toBe('reworking')
  expect(state(first.id)?.phase).toBe('verified')
  resume.resolve()
  await core.workflow.waitForIdle()
  expect(ids).toEqual([second.id])
  expect(state(parent.id)?.phase).toBe('in_acceptance')
  expect(engine.store.latest(parent.id, 'rejection')).toMatchObject({ projectId: project.id, parentId: parent.id, ownerId: second.id })
})

it.each(['review', 'block', 'made-up', 'wrong-line'] as const)('holds empty review fixes unless there is independent file evidence (%s)', async policy => {
  let reviewed = 0
  const { core, project, engine, state } = setup(task => {
    if (task.instruction.includes('<<<VERDICT>>>')) {
      reviewed++
      const location = policy === 'made-up' ? 'missing.ts:1' : policy === 'wrong-line' ? 'a.ts:9999' : 'a.ts:1'
      return block('VERDICT', { decision: 'pass', summary: '已修复', evidence: [location + ' 内容与要求一致'] })
    }
    return handoff
  })
  const member = reviewIssues(core, project.id)[0]!
  engine.config.save(project.id, undefined, { noChange: policy === 'block' ? 'block' : 'review' })
  core.workflow.startReviewFixes(project.id, { requestId: 'empty', members: [member], mode: 'shared', adapterType: 'test-cli' })
  await core.workflow.waitForIdle()
  expect(state(member.id)?.phase, state(member.id)?.note).toBe(policy === 'review' ? 'in_acceptance' : 'blocked')
  expect(reviewed).toBe(policy === 'block' ? 0 : 1)
})

it('plans the shared API test before either direct review fix and includes the new configuration test', async () => {
  const api = 'src/backend/__tests__/api.test.js'
  const dbTest = 'src/backend/__tests__/databaseUrl.test.js'
  const { core, project, path, engine, state, calls } = setup((task, cwd) => {
    const source = task.instruction.includes('edit src/backend/app.js') ? 'app' : 'db'
    expect(task.instruction).toContain(api)
    writeFileSync(join(cwd, 'src/backend', source + '.js'), 'export const updated = true')
    writeFileSync(join(cwd, api), readFileSync(join(cwd, api), 'utf8') + '\n// ' + source)
    if (source === 'db') writeFileSync(join(cwd, dbTest), 'import "../db.js"')
    return handoff
  })
  mkdirSync(join(path, 'src/backend/__tests__'), { recursive: true })
  writeFileSync(join(path, 'src/backend/app.js'), 'export const createApp = () => {}')
  writeFileSync(join(path, 'src/backend/db.js'), 'export const prisma = {}')
  writeFileSync(join(path, api), "const {createApp} = await import('../app.js')\nconst {prisma} = await import('../db.js')")
  const inventory = 'src/backend/__tests__/inventory.test.js'
  writeFileSync(join(path, inventory), "import { prisma } from '../db.js'")
  git(path, 'add', 'src')
  git(path, 'commit', '-m', 'shared API test')
  const sourceCardId = reviewIssues(core, project.id)[0]!.sourceCardId!
  const members = ['app', 'db'].map((name, index) => core.cards.create({ projectId: project.id, sourceCardId,
    type: 'bug', title: 'edit src/backend/' + name + '.js',
    acceptanceCriteria: index ? '测试凭据改为独立环境注入且不进入源码。' : '增加允许与拒绝来源的响应头测试。' }))
  const batch = core.workflow.startReviewFixes(project.id, {
    requestId: 'direct-api', members, mode: 'direct', currentBranch: 'main', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  expect(calls).toHaveLength(2)
  for (const member of members) {
    expect(state(member.id)?.phase, state(member.id)?.note).toBe('in_acceptance')
    expect(engine.store.latest(member.id, 'test_scope_request')).toBeUndefined()
    expect(state(member.id)?.plan?.steps[0]?.scope).toContain(api)
    expect(state(member.id)?.plan?.steps[0]?.scope).not.toContain(inventory)
  }
  const initial = engine.store.latest<{steps:{scope:string[],testCandidates?:string[]}[]}>(members[1]!.id, 'plan')!.steps[0]!
  expect(initial.scope).toEqual(['src/backend/db.js'])
  expect(initial.testCandidates).toEqual([api, inventory])
  expect(state(members[1]!.id)?.plan?.steps[0]?.scope).toContain(dbTest)
  expect(readFileSync(join(path, api), 'utf8')).toContain('// app\n// db')
  expect(state(batch.id)?.phase).toBe('in_acceptance')
})

it.each(['related', 'named', 'ask'] as const)('scopes a module integration test that uses the application entry point (%s)', async testScope => {
  const dir = 'apps/api/src/modules/sync'
  const source = dir + '/service.ts'
  const test = dir + '/sync.integration.test.ts'
  const { core, project, path, engine, state } = setup((_, cwd) => {
    writeFileSync(join(cwd, test), 'const app = await import("../../app.js")\n// concurrent writes')
    return handoff
  })
  mkdirSync(join(path, dir), { recursive: true })
  writeFileSync(join(path, source), 'export const queue = []')
  writeFileSync(join(path, test), 'const app = await import("../../app.js")')
  git(path, 'add', 'apps')
  git(path, 'commit', '-m', 'sync module')
  const sourceCardId = reviewIssues(core, project.id)[0]!.sourceCardId!
  const card = core.cards.create({ projectId: project.id, sourceCardId, type: 'bug',
    title: '核对 ' + source, acceptanceCriteria: '补充同一用户并行写入测试' })
  engine.config.save(project.id, undefined, { testScope })
  core.workflow.startReviewFixes(project.id, {
    requestId: 'sync-suite', members: [card], mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  const flow = state(card.id)!
  expect(flow.plan?.steps[0]?.scope).toEqual(testScope === 'related' ? [source, test] : [source])
  expect(flow.phase, flow.note).toBe(testScope === 'related' ? 'in_acceptance' : 'awaiting_answer')
})

it.each(['related', 'named', 'new', 'ask', 'strict', 'unlinked', 'sensitive'] as const)(
  'uses only pre-existing direct imports allowed by the current policy (%s)', async policy => {
    const file = 'tests/api.test.ts'
    const source = "import { app } from '../a.ts'"
    const { core, project, path, engine, state } = setup((_, cwd) => {
      writeFileSync(join(cwd, 'a.ts'), 'changed')
      writeFileSync(join(cwd, file), source + '\n// new test')
      return handoff
    })
    mkdirSync(join(path, 'tests'))
    writeFileSync(join(path, file), policy === 'unlinked' ? '// ' + source : source)
    git(path, 'add', 'tests')
    git(path, 'commit', '-m', 'integration test')
    const sourceCardId = reviewIssues(core, project.id)[0]!.sourceCardId!
    const card = core.cards.create({ projectId: project.id, sourceCardId, type: 'bug',
      title: 'edit a.ts', acceptanceCriteria: '补充回归测试' })
    const testScope = policy === 'unlinked' || policy === 'sensitive' ? 'related' : policy
    engine.config.save(project.id, undefined, { testScope, maxRework: 0, sensitive: policy === 'sensitive' ? [file] : [] })
    core.workflow.startReviewFixes(project.id, {
      requestId: 'scope-guard', members: [card], mode: 'direct', currentBranch: 'main', adapterType: 'test-cli',
    })
    await core.workflow.waitForIdle()
    const flow = state(card.id)!
    expect(flow.plan?.steps[0]?.scope).toEqual(policy === 'related' ? ['a.ts', file] : ['a.ts'])
    expect(flow.phase, flow.note).toBe(policy === 'related' ? 'in_acceptance' :
      policy === 'strict' || policy === 'sensitive' ? 'blocked' : 'awaiting_answer')
  },
)

it.each(['related','named','new','ask','strict'] as const)('plans related regression tests according to the configured scope (%s)', async testScope => {
  const file = 'tests/drag.mjs'
  const { core, project, path, engine, state, calls } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'src/drag.ts'), 'fixed')
    writeFileSync(join(cwd, file), 'more tests')
    return handoff
  })
  mkdirSync(join(path, 'src'))
  mkdirSync(join(path, 'tests'))
  writeFileSync(join(path, 'src/drag.ts'), 'before')
  writeFileSync(join(path, file), 'existing tests')
  writeFileSync(join(path, 'tests/other.mjs'), 'unrelated')
  git(path, 'add', 'src', 'tests')
  git(path, 'commit', '-m', 'source and tests')
  const sourceCardId = reviewIssues(core, project.id)[0]!.sourceCardId!
  const card = core.cards.create({ projectId: project.id, sourceCardId, type: 'bug',
    title: 'edit src/drag.ts', acceptanceCriteria: '新增回归测试' })
  engine.config.save(project.id, undefined, { testScope })
  core.workflow.startReviewFixes(project.id, {
    requestId: 'test-scope', members: [card], mode: 'shared', adapterType: 'test-cli',
  })
  await core.workflow.waitForIdle()
  const flow = state(card.id)!
  const planned = testScope === 'related' || testScope === 'named'
  expect(flow.plan?.steps[0]?.scope).toEqual(planned ? ['src/drag.ts', file] : ['src/drag.ts'])
  expect(flow.phase, flow.note).toBe(planned ? 'in_acceptance' : testScope === 'strict' ? 'blocked' : 'awaiting_answer')
  if (testScope === 'ask' || testScope === 'new') {
    expect(calls).toHaveLength(1)
    engine.act(card.id, 'answer', flow.question!.split('\n')[1]!)
    await core.workflow.waitForIdle()
    expect(state(card.id)?.phase).toBe('in_acceptance')
    expect(calls).toHaveLength(1)
  }
})

it.each(['delegate','ask'] as const)('routes the constrained worker verification request back to the same step (%s)', async verificationQuestions => {
  let asked = false
  const { core, engine, state, card, start, calls, project, path } = setup((task, cwd) => {
    if (asked) {
      expect(task.instruction).toContain('unit-check-ok')
      expect(task.instruction).toContain('type-ok')
      expect(task.instruction).toContain('tests/api.test.ts')
      return handoff
    }
    writeFileSync(join(cwd, 'a.ts'), 'fixed')
    asked = true
    return block('QUESTION', { kind: 'implementation', question: '当前运行仍为 none 档位，禁止执行命令，且没有终端工具。能否由验收器运行 npm run typecheck:api 和 npm test -- tests/api.test.ts 并回传结果？', options: [], blocking: true })
  })
  engine.config.save(project.id, undefined, { verificationQuestions, selfCheck: 'none' })
  writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: {
    'typecheck:api': 'node -e "console.log(\'type-ok\')"',
    test: 'node -e "console.log(\'unit-check-ok\', process.argv[1])"',
  }}))
  mkdirSync(join(path, 'tests'))
  writeFileSync(join(path, 'tests/api.test.ts'), 'test')
  git(path, 'add', 'package.json', 'tests')
  git(path, 'commit', '-m', 'test scripts')
  await start()
  if (verificationQuestions === 'ask') {
    const flow = state()!
    expect(flow.phase, flow.note).toBe('awaiting_answer')
    expect(flow.question).toContain('验收器')
    expect(flow.question).not.toContain('none')
    expect(engine.store.latest(card.id, 'delegated_check')).toBeUndefined()
    engine.act(card.id, 'answer', flow.question!.split('\n')[1]!)
    await core.workflow.waitForIdle()
  }
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(calls.length).toBe(2)
  expect(engine.store.latest(card.id, 'delegated_check')).toMatchObject({ step: 'solo', passed: true })
})

it.each(['verified','restart','modified'] as const)('resumes a checked step only on a matching worktree and policy (%s)', async option => {
  const steps: string[] = []
  let fail = true
  const { project, engine, state, path, core, card } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) return leadPlan()
    if (task.instruction.includes('<<<STEP_REPORT>>>')) {
      const key = task.instruction.includes('worker-a') ? 'a' : 'b'
      steps.push(key)
      if (key === 'b' && fail) throw new Error('worker interrupted')
      writeFileSync(join(cwd, key + '.ts'), 'changed')
      return report
    }
    if (task.instruction.includes('<<<VERDICT>>>')) return verdict
    return handoff
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'never', resumeSteps: option === 'restart' ? option : 'verified' })
  await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'resume', gitIsolation: 'none' })
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('blocked')
  expect(state()?.done).toEqual(['a'])
  const first = state()?.started
  if (option === 'modified') writeFileSync(join(path,'a.ts'), 'changed by hand')
  fail = false
  engine.act(card.id,'retry')
  await core.workflow.waitForIdle()
  expect(steps).toEqual(option === 'verified' ? ['a','b','b'] : ['a','b','a','b'])
  expect(state()?.started).toBe(first)
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
})

it('counts elapsed processing across rounds independently of time spent waiting for a user', async () => {
  const { card, project, core, start, state, engine } = setup()
  await start()
  const old = state()!
  const now = Date.now()
  old.started = now - 500_000
  old.roundStarted = now - 40_000
  engine.store.put(card.id,old)
  core.database.prepare('UPDATE collaboration_runs SET started_at=?,ended_at=? WHERE card_id=?')
    .run(now-400_000,now-380_000,card.id)
  core.database.prepare("INSERT INTO collaboration_runs(id,card_id,fingerprint,status,started_at,ended_at) VALUES (?,?,'new','completed',?,?)")
    .run('another',card.id,now-20_000,now-13_000)
  for (const timeBudget of ['round','cumulative'] as const) {
    engine.config.save(project.id,undefined,{ timeBudget, timeoutMinutes: 1 })
    expect(core.workflow.executionBudget(card.id)).toMatchObject({
      roundMs: 7000, totalMs: 27000, remainingMs: timeBudget === 'round' ? 53000 : 33000, limitMs: 60000,
    })
  }
})

it('pins a clean review commit as the starting point and keeps the selected branch as merge target', async () => {
  const { core, project, engine, state, path } = setup((task, cwd) => {
    if (task.title.includes('edit a.ts')) {
      expect(readFileSync(join(cwd, 'a.ts'), 'utf8')).toBe('const a=1')
      writeFileSync(join(cwd, 'a.ts'), 'repaired')
      return handoff
    }
    return block('PROJECT_REVIEW', { overview: 'reviewed', bugs: [{ title: 'edit a.ts', body: 'see a.ts' }] })
  })
  const original = head(path)
  core.workflow.reviewProject(project.id, 'review-with-version')
  await core.workflow.waitForIdle()
  const member = core.repository.listGlobalCards().find(c => c.title === 'edit a.ts')!
  expect(member.reviewFixCheck?.review).toMatchObject({ branch: 'main', head: original, dirty: false })
  writeFileSync(join(path, 'a.ts'), 'newer')
  git(path, 'commit', '-am', 'main moves')
  const parent = core.workflow.startReviewFixes(project.id, { requestId: 'pinned', members: [member], adapterType: 'test-cli', mode: 'shared', startFrom: 'review' })
  await core.workflow.waitForIdle()
  expect(state(member.id)?.phase, state(member.id)?.note).toBe('in_acceptance')
  expect(state(parent.id)?.target).toBe('main')
  expect(engine.store.latest(member.id, 'checkout')).toMatchObject({ base: original, files: ['a.ts'], target: 'main' })
  expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('newer')
})

it('does not pin a dirty review as a clean commit, or use an unrelated review branch implicitly', () => {
  const { core, project, engine, path } = setup()
  const member = reviewIssues(core, project.id)[0]!
  const input = { requestId: 'other-base', members: [member], adapterType:'test-cli',mode:'shared' as const, startFrom:'review' as const }
  engine.store.record(member.id,'review_revision',{ branch:'main', head:head(path), dirty:true })
  expect(() => core.workflow.startReviewFixes(project.id,input)).toThrow(/干净/)
  git(path,'switch','-c','elsewhere')
  writeFileSync(join(path, 'a.ts'), 'newer')
  git(path,'commit','-am','different branch')
  engine.store.record(member.id,'review_revision',{ branch:'elsewhere', head:head(path), dirty:false })
  git(path,'switch','main')
  expect(() => core.workflow.startReviewFixes(project.id,input)).toThrow(/合并目标/)
  expect(core.repository.getCard(member.id)?.parentCardId).toBeNull()
})

it.each(['defer','immediate','unfinished'] as const)('rechecks type errors belonging to a later planned step (%s)', async option => {
  const steps: string[] = []
  const { project, path, start, card, engine, state } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) return leadPlan()
    if (task.instruction.includes('<<<VERDICT>>>')) return verdict
    if (!task.instruction.includes('<<<STEP_REPORT>>>')) return handoff
    const key = task.instruction.includes('worker-a') ? 'a' : 'b'
    steps.push(key)
    if (key === 'b') expect(task.instruction).toContain('TS2345')
    writeFileSync(join(cwd, key + '.ts'), option === 'unfinished' ? 'invalid' : 'changed')
    return report
  })
  writeFileSync(join(path, 'check.cjs'), [
    "if (require('node:fs').readFileSync('b.ts','utf8') !== 'changed') {",
    " console.log('b.ts(8,16): error TS2345: update caller'); process.exit(1)",
    "}",
  ].join('\n'))
  writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { typecheck: 'node check.cjs' } }))
  git(path, 'add', '.')
  git(path, 'commit', '-m', 'typecheck')
  engine.config.save(project.id,undefined,{ mode:'Lead', approval:'never', maxRework:0, stepChecks:option === 'immediate' ? option : 'defer' })
  await start()
  expect(steps).toEqual(option === 'immediate' ? ['a'] : ['a','b'])
  expect(state()?.phase, state()?.note).toBe(option === 'defer' ? 'in_acceptance':'blocked')
  if (option !== 'immediate') expect(engine.store.latest(card.id,'deferred_check')).toMatchObject({ targets:['b'] })
})

it('recognizes a related Android regression test but leaves other modules outside the plan', async () => {
  const main = 'app/src/main/java/demo/SyncTransferVerifier.kt'
  const file = 'app/src/test/java/demo/SyncTransferVerifierTest.kt'
  const { core, project, path, state } = setup((_,cwd) => {
    writeFileSync(join(cwd, main), 'changed')
    writeFileSync(join(cwd, file), 'tests')
    return handoff
  })
  for (const name of [main, file, 'lib/src/test/java/demo/SyncTransferVerifierTest.kt']) {
    mkdirSync(join(path,name,'..'),{recursive:true})
    writeFileSync(join(path,name),'old')
  }
  git(path,'add','.')
  git(path,'commit','-m','android')
  const sourceCardId = reviewIssues(core, project.id)[0]!.sourceCardId!
  const member = core.cards.create({ type:'bug', title:'edit '+main, projectId:project.id, sourceCardId, acceptanceCriteria:'补充回归测试' })
  core.workflow.startReviewFixes(project.id,{ mode:'shared', members:[member], adapterType:'test-cli', requestId:'android' })
  await core.workflow.waitForIdle()
  expect(state(member.id)?.plan?.steps[0]?.scope).toEqual([main,file])
  expect(state(member.id)?.phase).toBe('in_acceptance')
})

it.each(['changed','lease','direct'] as const)('refreshes isolated dependencies only after authorized lock changes (%s)', async option => {
  const { core, engine, project, path, state } = setup((_task, cwd) => {
    const lock = join(cwd, 'package-lock.json')
    writeFileSync(lock, readFileSync(lock, 'utf8') + '\n')
    return handoff
  })
  writeFileSync(join(path,'package.json'), JSON.stringify({ name:'lock-example',version:'1.0.0' }))
  writeFileSync(join(path,'package-lock.json'), JSON.stringify({ name:'lock-example', version:'1.0.0', lockfileVersion:3,
    packages: { '': { name:'lock-example', version:'1.0.0' } } }))
  git(path,'add','.')
  git(path,'commit','-m','locked')
  const card = core.cards.create({ type:'task', projectId:project.id, title:'update package-lock.json' })
  engine.config.save(project.id,undefined, { mode:'Solo', worktree:'auto', approval:'never', install:true,
    refreshLock: option === 'lease' ? 'lease' : 'changed' })
  await core.workflow.move(card.id, { toColumnKey:'dev', requestId:'lock-' + option,
    ...(option === 'direct' ? {gitIsolation:'none' as const} : {}) })
  await core.workflow.waitForIdle()
  expect(state(card.id)?.phase, state(card.id)?.note).toBe('in_acceptance')
  const installs = engine.store.history(card.id).filter(item => item.kind === 'install')
  expect(installs).toHaveLength(option === 'direct' ? 0 : option === 'changed' ? 2 : 1)
})

async function deliveryFixture() {
  const fixture = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'delivery')
    return handoff
  })
  const { engine, project, path, start, core, card } = fixture
  const initial = head(path)
  engine.config.save(project.id, undefined, { poolSize: 1, worktree: 'auto' })
  await start()
  const review = acceptance(core, card.id)
  const plan = await core.workflow.deliveryPlan(review.id)
  if (plan?.kind !== 'branch') throw new Error('expected a branch')
  return { ...fixture, review, initial, plan, choice: plan.choice }
}

it('keeps a trial separate from approval and invalidates it when criteria or policy change', async () => {
  const { core, review, choice, card, state, plan, initial, path } = await deliveryFixture()
  const input = { method:'external' as const, version:plan.trial!.version, note:'Smoke checked on another machine' }
  const pass = () => core.workflow.approve(review.id, 'untried', choice)
  expect(pass).toThrow(/试用/)
  expect(() => core.workflow.recordTrial(review.id, { ...input, note:'  ' })).toThrow(/外部试用/)
  expect(() => core.workflow.recordTrial(review.id, { ...input, version:choice.sourceOid })).toThrow(/变化/)
  core.workflow.recordTrial(review.id,input)
  expect((await core.workflow.deliveryPlan(review.id))?.trial?.receipt).toMatchObject(input)
  expect(state()?.phase).toBe('in_acceptance')
  expect(core.repository.getCard(card.id)?.columnKey).toBe('test')
  expect(core.repository.getCard(review.id)?.archivedAt).toBeNull()
  expect(head(path)).toBe(initial)
  core.settings.update({acceptancePolicy:'launcher'})
  expect(pass).toThrow(/试用/)
  expect(() => core.workflow.recordTrial(review.id,input)).toThrow(/看板启动/)
  core.settings.update({acceptancePolicy:'guided'})
  core.cards.addChecklistItem(review.id,'Check an additional acceptance criterion')
  expect((await core.workflow.deliveryPlan(review.id))?.trial?.receipt).toBeUndefined()
  expect(pass).toThrow(/试用/)
  expect(head(path)).toBe(initial)
})

it('shows the missing recorded target instead of suggesting a different base or a fast-forward', async () => {
  const { core, review, choice, path } = await deliveryFixture()
  git(path, 'branch', '-m', 'main', 'renamed')
  const snapshot = await projectOverview(core, new AbortController().signal)
  const source = snapshot.projects[0]!.repos[0]!.workspaces.find(w => w.branch === choice.source)
  expect(source).toMatchObject({ base: 'main', ahead:null, behind:null, issue:expect.stringContaining('本地目标分支不存在') })
  await expect(core.workflow.deliveryPlan(review.id)).rejects.toThrow(/分支不存在/)
})

it('previews the exact local delivery and defers it through recovery until explicit fast-forward', async () => {
  const { core, review, initial, card, choice, plan, engine, state, project, path } = await deliveryFixture()
  expect(plan).toMatchObject({ current: 'main', ahead: 1, behind: 0, files: 1, hold: null, error: null, pending: 0 })
  expect(choice).toMatchObject({ target: 'main', targetOid: initial, timing: 'on-acceptance', method: 'rebase-merge', cleanup: 'keep' })
  expect(() => core.workflow.confirmMerge(card.id, choice)).toThrow(/验收/)
  core.settings.update({ branchMerge: { timing: 'manual', method: 'ff-only', cleanup: 'keep' } })
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'deferred')
  await core.workflow.waitForIdle()
  expect(state()).toMatchObject({ phase: 'awaiting_merge', approvedHead: choice.sourceOid })
  expect(core.repository.getCard(card.id)?.columnKey).toBe('release')
  expect(head(path)).toBe(initial)
  expect(() => core.workflow.releaseProject(project.id, 'early')).toThrow(/尚未合并/)
  engine.recover()
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('awaiting_merge')
  const next = await core.workflow.deliveryPlan(card.id)
  if (next?.kind !== 'branch') throw new Error('missing deferred plan')
  expect(next.choice).toMatchObject({ timing: 'manual', method: 'ff-only' })
  core.workflow.confirmMerge(card.id, next.choice)
  expect(() => core.workflow.confirmMerge(card.id, next.choice)).toThrow()
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
  expect(head(path)).toBe(choice.sourceOid)
  expect(head(path, choice.source)).toBe(choice.sourceOid)
  expect(core.workflow.releaseProject(project.id, 'late')).toHaveLength(1)
})

it('refuses forged or stale merge choices before acceptance and before the later merge', async () => {
  const { core, review, path, choice, card, state } = await deliveryFixture()
  for (const patch of [{ target: 'other' }, { sourceOid: 'HEAD' }, { targetOid: 'fake' }, { cleanup: true }, { method: 'force' }]) {
    expect(() => core.workflow.approve(review.id, 'bad', { ...choice, ...patch })).toThrow()
    expect(state()?.phase).toBe('in_acceptance')
    expect(core.repository.getCard(review.id)?.archivedAt).toBeNull()
  }
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'hold', { ...choice, timing: 'manual' })
  git(path, 'commit', '--allow-empty', '-m', 'updated target')
  expect(() => core.workflow.confirmMerge(card.id, choice)).toThrow(/变化/)
  const next = await core.workflow.deliveryPlan(card.id)
  if (next?.kind !== 'branch') throw new Error('plan disappeared')
  expect(next).toMatchObject({ ahead: 1, behind: 1 })
  expect(() => core.workflow.confirmMerge(card.id, { ...next.choice, method: 'ff-only' })).toThrow(/分叉/)
  expect(state()?.phase).toBe('awaiting_merge')
  core.workflow.confirmMerge(card.id, { ...next.choice, method: 'rebase-merge', cleanup: 'delete' })
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
  expect(git(path, 'rev-list', '--parents', '-1', 'main').split(' ')).toHaveLength(3)
  expect(() => head(path, choice.source)).toThrow()
  const summary = await projectOverview(core, new AbortController().signal)
  const rows = summary.projects[0]!.repos[0]!.workspaces
  expect(rows.some(row => row.issue || row.branch === choice.source)).toBe(false)
  expect(rows[0]?.cards.find(c => c.id === card.id)).toMatchObject({
    phase:'merged', mergedSource:choice.source, target:choice.target,
  })
  expect(rows[0]?.base).toBeNull()
})

it('holds delivery on a dirty primary directory without triggering a repair or losing files', async () => {
  const { core, review, initial, card, choice, state, path, calls } = await deliveryFixture()
  const count = calls.length
  writeFileSync(join(path, 'b.ts'), 'user work')
  expect(await core.workflow.deliveryPlan(review.id)).toMatchObject({ hold: expect.stringContaining('未提交') })
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'dirty', choice)
  await core.workflow.waitForIdle()
  expect(state()).toMatchObject({ phase: 'awaiting_merge', note: expect.stringContaining('未提交') })
  expect(core.repository.findCardsBySource(card.id, 'bug')).toHaveLength(0)
  expect(() => core.workflow.confirmMerge(card.id, choice)).toThrow(/未提交/)
  expect(calls).toHaveLength(count)
  expect(head(path)).toBe(initial)
  expect(readFileSync(join(path, 'b.ts'), 'utf8')).toBe('user work')
  writeFileSync(join(path, 'b.ts'), 'const b=1')
  core.workflow.confirmMerge(card.id, choice)
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
})

it('records the direct branch without offering to merge and detects an unexpected switch', async () => {
  const { core, path, card, state } = setup((_task, cwd) => {
    writeFileSync(join(cwd, 'a.ts'), 'direct')
    return handoff
  })
  await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'direct', gitIsolation: 'none' })
  await core.workflow.waitForIdle()
  const review = acceptance(core, card.id)
  expect(await core.workflow.deliveryPlan(review.id)).toMatchObject({ kind: 'direct', branch: 'main', error: null, manualChecks: true,
    launch:{ path }, trial:{ branch:'main', mode:'direct', path, policy:'guided' } })
  git(path, 'switch', '-c', 'new')
  expect(() => core.workflow.approve(review.id, 'wrong')).toThrow(/切回/)
  expect(state()?.phase).toBe('in_acceptance')
  git(path, 'switch', 'main')
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'direct-ok')
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('merged')
})

it('keeps the source ref intact if the target already contains the approved work', async () => {
  const { core, path, choice, state, card, review } = await deliveryFixture()
  git(path, 'merge', '--ff-only', choice.source)
  git(path, 'commit', '--allow-empty', '-m', 'later target work')
  const target = head(path)
  const plan = await core.workflow.deliveryPlan(review.id)
  if (plan?.kind !== 'branch') throw new Error('no branch')
  expect(plan).toMatchObject({ ahead: 0, behind: 1, files: 0, hold: null })
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'already-delivered', plan.choice)
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
  expect(head(path)).toBe(target)
  expect(head(path, choice.source)).toBe(choice.sourceOid)
  expect(core.repository.getCard(card.id)?.columnKey).toBe('release')
})

it('reports occupied branches and pending Git operations without starting a merge', async () => {
  const { core, path, choice, state, review, card } = await deliveryFixture()
  const other = join(path, '.zephyr', 'other-tree')
  git(path, 'switch', '-c', 'unrelated')
  git(path, 'worktree', 'add', other, 'main')
  expect(await core.workflow.deliveryPlan(review.id)).toMatchObject({ hold: expect.stringContaining('目标分支已在其他工作树') })
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'occupied', choice)
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('awaiting_merge')
  expect(() => core.workflow.confirmMerge(card.id, choice)).toThrow(/其他工作树/)
  git(path, 'worktree', 'remove', other)
  git(path, 'worktree', 'add', other, choice.source)
  expect(() => core.workflow.confirmMerge(card.id, choice)).toThrow(/源分支正在其他工作树/)
  git(path, 'worktree', 'remove', other)
  const pending = join(path, '.git', 'MERGE_HEAD')
  writeFileSync(pending, choice.sourceOid + '\n')
  expect(() => core.workflow.confirmMerge(card.id, choice)).toThrow(/进行的 Git 操作/)
  expect(readFileSync(pending, 'utf8').trim()).toBe(choice.sourceOid)
  rmSync(pending)
  core.workflow.confirmMerge(card.id, { ...choice, method: 'ff-only' })
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
  expect(head(path, 'main')).toBe(choice.sourceOid)
  expect(git(path, 'branch', '--show-current')).toBe('unrelated')
  expect(head(path)).toBe(choice.targetOid)
})

it('rechecks target revisions after verification and waits for fresh confirmation', async () => {
  const { core, engine, path, choice, state, review, card, calls } = await deliveryFixture()
  const count = calls.length
  const merge = engine.pool.git.mergeBranch.bind(engine.pool.git)
  vi.spyOn(engine.pool.git, 'mergeBranch').mockImplementationOnce((...args) => {
    expect(engine.isMerging(path)).toBe(true)
    git(path, 'commit', '--allow-empty', '-m', 'concurrent edit')
    return merge(...args)
  })
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'raced', choice)
  await core.workflow.waitForIdle()
  expect(engine.isMerging(path)).toBe(false)
  expect(state()).toMatchObject({ phase:'awaiting_merge', note:expect.stringContaining('验证期间更新') })
  expect(git(path, 'log', '-1', '--format=%s')).toBe('concurrent edit')
  expect(calls).toHaveLength(count)
  expect(() => core.workflow.confirmMerge(card.id, choice)).toThrow(/变化/)
  const plan = await core.workflow.deliveryPlan(card.id)
  if (plan?.kind !== 'branch') throw new Error('no branch')
  core.workflow.confirmMerge(card.id, plan.choice)
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
})

it.each([false, true])('renews a changed source only for the displayed fast-forward revision (previously accepted %s)', async passed => {
  const { core, engine, review, card, choice, path, state } = await deliveryFixture()
  await recordTestTrial(core.workflow, review.id)
  if (passed) core.workflow.approve(review.id, 'manual', { ...choice, timing: 'manual' })
  const id = passed ? card.id : review.id
  git(path, 'switch', choice.source)
  git(path, 'commit', '--allow-empty', '-m', 'further edits')
  const updated = head(path)
  git(path, 'switch', 'main')
  const plan = await core.workflow.deliveryPlan(id)
  expect(plan).toMatchObject({ previousOid: choice.sourceOid, choice:{sourceOid:updated}, error:expect.stringContaining('重新发起验收') })
  await expect(core.workflow.reopenAcceptance(id, choice.sourceOid, choice.targetOid)).rejects.toThrow(/刷新/)
  await expect(core.workflow.reopenAcceptance(id, choice.targetOid, updated)).rejects.toThrow(/刷新/)
  expect(state()?.phase).toBe(passed ? 'awaiting_merge' : 'in_acceptance')
  await core.workflow.reopenAcceptance(id, choice.sourceOid, updated)
  expect(state()).toMatchObject({ phase: 'in_acceptance', head: updated })
  expect(state()?.approvedHead).toBeUndefined()
  expect(engine.store.state(card.id)?.mergeChoice).toBeUndefined()
  expect(acceptance(core, card.id).id).toBe(review.id)
  expect(core.repository.getCard(card.id)?.columnKey).toBe('test')
  expect(head(path)).toBe(choice.targetOid)
  expect((await core.workflow.deliveryPlan(review.id))?.trial?.receipt).toBeUndefined()
  expect(() => core.workflow.approve(review.id,'untried revision',{...choice,sourceOid:updated})).toThrow(/试用/)
  expect(() => core.workflow.approve(review.id, 'stale', choice)).toThrow(/变化/)
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'again', {...choice, sourceOid:updated, method:'ff-only'})
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
  expect(head(path)).toBe(updated)
})

it('does not offer renewal on a rewritten source that drops the reviewed work', async () => {
  const { core, review, choice, path, state } = await deliveryFixture()
  await recordTestTrial(core.workflow,review.id)
  git(path, 'branch', '-f', choice.source, choice.target)
  expect(() => core.workflow.approve(review.id,'stale ref')).toThrow(/重新发起验收/)
  expect(core.repository.getCard(review.id)?.archivedAt).toBeNull()
  const plan = await core.workflow.deliveryPlan(review.id)
  expect(plan).toMatchObject({ error: expect.stringContaining('恢复原验收版本') })
  expect(plan).not.toHaveProperty('previousOid')
  await expect(core.workflow.reopenAcceptance(review.id, choice.sourceOid, choice.targetOid)).rejects.toThrow()
  expect(state()).toMatchObject({ phase:'in_acceptance', head:choice.sourceOid })
})

it('merges into a different local target without touching the current branch, index or user files', async () => {
  const { core, path, choice, state, review } = await deliveryFixture()
  git(path, 'switch', '-c', 'feature/foldersync')
  writeFileSync(join(path, 'a.ts'), 'staged data')
  git(path, 'add', 'a.ts')
  writeFileSync(join(path, 'a.ts'), 'unsaved user changes')
  writeFileSync(join(path, 'side.txt'), 'untracked')
  const index = git(path, 'write-tree')
  const trees = git(path, 'worktree', 'list', '--porcelain')
  expect(await core.workflow.deliveryPlan(review.id)).toMatchObject({ current:'feature/foldersync', hold:null })
  await recordTestTrial(core.workflow, review.id)
  core.workflow.approve(review.id, 'isolated-target', { ...choice, method:'ff-only', cleanup:'delete' })
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('merged')
  expect(head(path, 'main')).toBe(choice.sourceOid)
  expect(() => head(path, choice.source)).toThrow()
  expect(git(path, 'worktree', 'list', '--porcelain')).toBe(trees)
  expect(git(path, 'branch', '--show-current')).toBe('feature/foldersync')
  expect(head(path)).toBe(choice.targetOid)
  expect(git(path, 'write-tree')).toBe(index)
  expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('unsaved user changes')
  expect(readFileSync(join(path, 'side.txt'), 'utf8')).toBe('untracked')
})

it.each(['continue','pause'] as const)('uses read-only planning for unlocated siblings according to %s policy', async policy => {
  const planned: string[] = []
  const wrote: string[] = []
  const { core, engine, project, state } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) {
      expect(task.permissionMode).toBe('read-only')
      const file = task.instruction.includes('同一处修改') ? 'a.ts' : 'b.ts'
      planned.push(file)
      return block('RUN_PLAN', { contract: {}, steps: [
        { key: 's1', role: 'backend', instruction: 'validate', scope: [file], dependsOn: [], parallel: false },
      ] })
    }
    if (task.instruction.includes('edit a.ts')) {
      writeFileSync(join(cwd, 'a.ts'), 'incomplete')
      return 'invalid'
    }
    if (task.instruction.includes('同一处修改')) wrote.push('overlap')
    else wrote.push('independent')
    writeFileSync(join(cwd, 'b.ts'), 'fixed')
    return handoff
  })
  engine.config.save(project.id, undefined, { batchFailure: policy, mode: 'Solo', worktree: 'auto' })
  const first = reviewIssues(core, project.id)[0]!
  const other = (title: string) => core.cards.create({
    projectId: project.id, type: 'bug', sourceCardId: first.sourceCardId!, title, body: title, acceptanceCriteria: '校验通过',
  })
  const overlap = other('同一处修改')
  const independent = other('另一项修复')
  core.workflow.startReviewFixes(project.id, { requestId: 'missing-scope', mode: 'shared',
    members: [first, overlap, independent], adapterType: 'test-cli' })
  await core.workflow.waitForIdle()
  expect(state(first.id)?.phase).toBe('blocked')
  expect(state(overlap.id)?.phase, state(overlap.id)?.note).toBe('waiting')
  expect(state(independent.id)?.phase, state(independent.id)?.note).toBe(policy === 'continue' ? 'verified' : 'waiting')
  expect(planned).toEqual(policy === 'continue' ? ['a.ts','b.ts'] : [])
  expect(wrote).toEqual(policy === 'continue' ? ['independent'] : [])
})

it.each([false, true])('finishes a shared checkpoint before a later overlapping approval (intervening commit: %s)', async advanced => {
  const planning = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let writes = 0
  const { core, engine, project, state, path } = setup(async (task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) {
      expect(task.permissionMode).toBe('read-only')
      planning.resolve()
      await resume.promise
      return block('RUN_PLAN', { contract: {}, steps: [
        { key: 's1', role: 'backend', instruction: '另一个模块', scope: ['a.ts', 'b.ts'], dependsOn: [], parallel: false },
      ] })
    }
    if (task.instruction.includes('edit c.ts')) {
      writeFileSync(join(cwd, 'c.ts'), 'another fix')
      return handoff
    }
    writes++
    writeFileSync(join(cwd, 'a.ts'), 'working')
    return handoff
  })
  const ready = join(path, '.git', 'ready')
  writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }))
  writeFileSync(join(path, 'c.ts'), 'original')
  writeFileSync(join(path, 'check.cjs'), `const fs = require('node:fs')
    if (fs.readFileSync('a.ts', 'utf8') === 'working' && !fs.existsSync(${JSON.stringify(ready)})) {
      console.error("缺少 TEST_DATABASE_URL")
      process.exit(1)
    }`)
  git(path, 'add', 'package.json', 'check.cjs', 'c.ts')
  git(path, 'commit', '-m', 'requires a test environment')
  const sourceCardId = core.repository.getBoard(project.id)!.cards.find(c => c.type === 'project')!.id
  const make = (title: string) => core.cards.create({
    projectId: project.id, type: 'bug', sourceCardId, title, body: title, acceptanceCriteria: '验证通过',
  })
  const first = make('修复返回值')
  const independent = advanced ? [make('edit c.ts')] : []
  const next = make('另一处请求')
  engine.config.save(project.id, undefined, { sensitive: ['b.ts'], approval: 'conditional', mode: 'Solo', minMemoryMB: 0 })
  const parent = core.workflow.startReviewFixes(project.id, { requestId: 'retry-priority', mode: 'shared',
    members: [first, ...independent, next], adapterType: 'test-cli' })
  await planning.promise
  expect(state(first.id), state(first.id)?.note).toMatchObject({
    phase: 'blocked', reason: 'environment', wip: expect.any(String), checkpoint: { writes: ['a.ts'], done: ['solo'] },
  })
  writeFileSync(ready, 'available')
  engine.act(first.id, 'retry')
  resume.resolve()
  await core.workflow.waitForIdle()
  expect(state(first.id)?.phase, state(first.id)?.note).toBe('verified')
  expect(state(next.id)?.phase, state(next.id)?.note).toBe('awaiting_approval')
  if (advanced) expect(git(path, 'show', state(first.id)!.branch! + ':c.ts')).toBe('another fix')
  expect(writes).toBe(1)
  expect(acceptance(core, parent.id)).toBeUndefined()
  expect(git(path, 'show', state(first.id)!.branch! + ':a.ts')).toBe('working')
  expect(readFileSync(join(path, 'a.ts'), 'utf8')).toBe('const a=1')
})

it.each(['revise', 'blocked', 'manual'] as const)('checks the total file limit without widening scopes (%s)', async mode => {
  let planned = 0
  const { core, project, engine, state, card, start, calls } = setup(task => {
    expect(task.permissionMode).toBe('read-only')
    planned++
    const extra = mode === 'revise' && planned > 1 ? [] : ['b.ts']
    return block('RUN_PLAN', { contract: {}, steps: [
      { key: 'one', role: 'backend', instruction: 'first', scope: ['a.ts'], dependsOn: [], parallel: false },
      { key: 'two', role: 'test', instruction: 'then', scope: extra.length ? extra : ['a.ts', 'a.ts'], dependsOn: ['one'], parallel: false },
    ] })
  })
  engine.config.save(project.id, undefined, {
    maxFiles: 1, approval: 'always', mode: 'Lead', reviewRework: mode === 'manual' ? 'manual' : 'auto',
  })
  await start()
  expect(calls[0]?.instruction).toContain('最多修改 1 个文件')
  expect(planned).toBe(mode === 'manual' ? 1 : 2)
  if (mode === 'revise') {
    expect(state()?.phase, state()?.note).toBe('awaiting_approval')
    expect(state()?.plan?.steps.flatMap(s => s.scope)).toEqual(['a.ts', 'a.ts'])
  } else {
    expect(state()).toMatchObject({ phase: 'blocked', reason: 'scope_limit', note: expect.stringContaining('2 个文件') })
    expect(engine.store.latest(card.id, 'scope_limit')).toMatchObject({ files: ['a.ts', 'b.ts'], limit: 1 })
    engine.config.save(project.id, card.id, { maxFiles: 2 })
    expect(engine.config.get(project.id).maxFiles).toBe(1)
    engine.act(card.id, 'retry')
    await core.workflow.waitForIdle()
    expect(state()?.phase, state()?.note).toBe('awaiting_approval')
    expect(state()?.plan?.steps.flatMap(s => s.scope)).toEqual(['a.ts','b.ts'])
  }
  expect(calls.every(task => task.permissionMode === 'read-only')).toBe(true)
})

it.each(['recheck', 'reserve', 'source', 'direct', 'sensitive'] as const)(
  'serializes a shared test only for untouched pending plans and retires old approvals (%s)', async variant => {
    const file = variant === 'source' ? 'shared.ts' : 'shared.test.ts'
    let firstPlans = 0
    let writes = 0
    const { path, core, engine, project, state } = setup((task, cwd) => {
      if (task.instruction.includes('<<<RUN_PLAN>>>')) {
        const first = task.instruction.includes('edit a.ts')
        if (first) firstPlans++
        return block('RUN_PLAN', {
          steps: [{ key: 's', role: 'backend', instruction: 'test', dependsOn: [],
            scope: first && firstPlans > 1 ? [file] : [first ? 'a.ts' : 'b.ts', file] }],
          contract: {},
        })
      }
      if (task.instruction.includes('<<<STEP_REPORT>>>')) {
        writes++
        writeFileSync(join(cwd, file), 'other fix')
        return report
      }
      if (task.instruction.includes('<<<VERDICT>>>')) return verdict
      return handoff
    })
    writeFileSync(join(path, file), 'baseline')
    git(path, 'add', file)
    git(path, 'commit', '-m', 'common suite')
    const members = reviewIssues(core, project.id)
    const first = members[0]!.id
    const second = members[1]!.id
    engine.config.save(project.id, undefined, {
      mode: 'Lead', sensitive: variant === 'sensitive' ? ['a.ts', file] : ['a.ts'], maxModules: 8,
      pendingTestFiles: variant === 'reserve' ? 'reserve' : 'recheck', approval: 'conditional',
    })
    core.workflow.startReviewFixes(project.id, { requestId: 'review-shared-test', adapterType: 'test-cli', members,
      ...(variant === 'direct' ? { mode: 'direct' as const, currentBranch: 'main' } : { mode: 'shared' as const }) })
    await core.workflow.waitForIdle()
    expect(state(first)?.phase, state(first)?.note).toBe('awaiting_approval')
    const allowed = variant === 'recheck'
    expect(state(second)?.phase, state(second)?.note).toBe(allowed ? 'verified' : 'waiting')
    expect(writes).toBe(allowed ? 1 : 0)
    if (allowed) {
      engine.act(first, 'approve')
      await core.workflow.waitForIdle()
      expect(firstPlans).toBe(2)
      expect(state(first)).toMatchObject({ phase: 'awaiting_approval', approvalStale: true, note: expect.stringContaining('重新核对') })
      expect(writes).toBe(1)
    }
  })

it.each(['structured', 'old question', 'recovery', 'edited', 'overlap', 'reserve'] as const)(
  'asks for plan approval before adding documents to a shared review (%s)', async variant => {
    const docs = ['AGENTS.md', 'docs/api.md', 'docs/DATABASE_TABLES.md', 'docs/new-docs/FieldsDoc/12-fields.md']
    const request = { kind: 'implementation', blocking: true, options: ['同意', '另设步骤'],
      question: '主审要求同步接口契约。是否授权扩展修改范围，更新 AGENTS.md、docs/api.md、docs/DATABASE_TABLES.md 和 docs/new-docs/FieldsDoc/12-fields.md？' }
    let writes = 0
    const { path, core, engine, project, state } = setup((task, cwd) => {
      if (task.instruction.includes('<<<RUN_PLAN>>>')) {
        const first = task.instruction.includes('edit a.ts')
        const scope = first
          ? ['a.ts', 'shared.test.ts', variant === 'overlap' ? 'docs/**' : 'AGENTS.md']
          : ['b.ts', 'shared.test.ts']
        return block('RUN_PLAN', { contract: {}, steps: [{ key: 's2', role: 'backend', instruction: 'repair',
          dependsOn: [], scope }] })
      }
      if (task.instruction.includes('<<<STEP_REPORT>>>')) {
        writes++
        if (writes === 1) {
          writeFileSync(join(cwd, 'b.ts'), 'first change')
          writeFileSync(join(cwd, 'shared.test.ts'), 'test')
          return block('QUESTION', variant === 'structured' ? { ...request, question: '文档需要同步。', scopeFiles: docs } :
            variant === 'recovery' ? { ...request, kind: 'requirement' } : request)
        }
        expect(readFileSync(join(cwd, 'b.ts'), 'utf8')).toBe('first change')
        if (variant !== 'edited') writeFileSync(join(cwd, 'AGENTS.md'), 'synchronized')
        else writeFileSync(join(cwd, 'b.ts'), 'revised')
        return report
      }
      if (task.instruction.includes('<<<VERDICT>>>')) return verdict
      return handoff
    })
    writeFileSync(join(path, 'AGENTS.md'), 'old')
    git(path, 'add', 'AGENTS.md')
    git(path, 'commit', '-m', 'instructions')
    const members = reviewIssues(core, project.id)
    const first = members[0]!.id, second = members[1]!.id
    engine.config.save(project.id, undefined, { mode: 'Lead', sensitive: ['a.ts', 'AGENTS.md'], maxModules: 8,
      pendingTestFiles: 'recheck', approval: 'conditional', batchFailure: 'continue' })
    core.workflow.startReviewFixes(project.id, { requestId: 'docs-scope', adapterType: 'test-cli', members, mode: 'shared' })
    await core.workflow.waitForIdle()
    if (variant === 'recovery') {
      const old = state(second)!
      expect(old.phase).toBe('awaiting_answer')
      engine.store.record(second, 'QUESTION', request, old.group)
      engine.recover()
      await core.workflow.waitForIdle()
      expect(state(second)?.wip).toBe(old.wip)
    }
    const pending = state(second)!
    expect(pending, pending.note).toMatchObject({ phase: 'awaiting_approval', wip: expect.any(String),
      scopeReview: pending.group, writeScope: ['b.ts', 'shared.test.ts'],
      plan: { steps: [{ scope: ['b.ts', 'shared.test.ts', ...docs] }], sensitiveFiles: ['AGENTS.md'] } })
    expect(pending.approved).toBeFalsy()
    expect(pending.question).toBeUndefined()
    expect(writes).toBe(1)
    expect(() => engine.act(second, 'answer', '同意')).toThrow()
    if (variant === 'reserve') engine.config.save(project.id, undefined,
      { ...engine.config.get(project.id), pendingTestFiles: 'reserve' })
    const edited = variant === 'edited' ? [{ ...pending.plan!.steps[0]!, scope: pending.writeScope! }] : undefined
    engine.act(second, 'approve', '', edited)
    expect(state(second)?.writeScope?.includes('AGENTS.md')).toBe(variant !== 'edited')
    await core.workflow.waitForIdle()
    expect(state(first)?.phase).toBe('awaiting_approval')
    const held = variant === 'overlap' || variant === 'reserve'
    expect(state(second)?.phase, state(second)?.note).toBe(held ? 'waiting' : 'verified')
    if (held) expect(state(second)?.note).toContain(variant === 'overlap' ? 'docs/api.md' : 'shared.test.ts')
    expect(writes).toBe(held ? 1 : 2)
    expect(readFileSync(join(path, 'AGENTS.md'), 'utf8')).toBe('old')
  })

it.each([false, true])('revalidates earlier steps after a documentation request (edited: %s)', async edited => {
  let first = 0, second = 0
  const { core, engine, project, card, start, state } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) return leadPlan()
    if (task.instruction.includes('<<<VERDICT>>>')) return verdict
    if (!task.instruction.includes('<<<STEP_REPORT>>>')) return handoff
    if (task.instruction.includes('worker-a')) {
      writeFileSync(join(cwd, 'a.ts'), 'change ' + ++first)
    } else if (++second === 1) {
      writeFileSync(join(cwd, 'b.ts'), 'b')
      return block('QUESTION', { kind: 'implementation', question: '请补充文档。', options: [],
        scopeFiles: ['AGENTS.md'], blocking: true })
    } else writeFileSync(join(cwd, 'AGENTS.md'), 'documented')
    return report
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'never', worktree: 'auto' })
  await start()
  expect(state(), state()?.note).toMatchObject({ phase: 'awaiting_approval', done: ['a'] })
  const steps = state()!.plan!.steps
  if (edited) steps[0]!.instruction = 'worker-a revised'
  engine.act(card.id, 'approve', '', edited ? steps : undefined)
  await core.workflow.waitForIdle()
  expect(state()?.phase, state()?.note).toBe('in_acceptance')
  expect(first).toBe(edited ? 2 : 1)
  expect(second).toBe(2)
  expect(engine.store.latest(card.id, 'resumed_steps')).toMatchObject({ reused: edited ? [] : ['a'] })
})

it('keeps ambiguous, stale or invalid documentation requests as questions through recovery', async () => {
  const q = { kind: 'requirement', blocking: true, question: '需要调整文档吗？', options: ['是', '否'] }
  const { core, engine, project, card, start, state } = setup((task, cwd) => {
    if (task.instruction.includes('<<<RUN_PLAN>>>')) return leadPlan()
    writeFileSync(join(cwd, 'a.ts'), 'change')
    return block('QUESTION', q)
  })
  engine.config.save(project.id, undefined, { mode: 'Lead', approval: 'never', maxFiles: 3 })
  await start()
  const original = state()!
  expect(original).toMatchObject({ phase: 'awaiting_answer', wip: expect.any(String) })
  for (const extra of [
    {}, { kind: 'requirement', scopeFiles: ['AGENTS.md'] }, { scopeFiles: ['docs/*.md'] },
    { scopeFiles: ['AGENTS.md', 'docs/api.md'] }, { scopeFiles: ['../README.md'] },
    { scopeFiles: ['.git/README.md'] }, { scopeFiles: ['docs/api.md', 'b.ts'] },
    { scopeFiles: ['docs/api.md'], question: '另一个问题' }, { scopeFiles: ['docs/api.md'], blocking: false },
  ]) {
    engine.store.record(card.id, 'QUESTION', { ...q, kind: 'implementation', ...extra }, original.group)
    engine.recover()
    await core.workflow.waitForIdle()
    expect(state()).toEqual(original)
    expect(engine.store.latest(card.id, 'scope_review')).toBeUndefined()
  }
})

it.each(['recheck', 'reserve', 'unwritten', 'parked'] as const)(
  'retries review work only on its recorded shared test while a plan awaits approval (%s)', async variant => {
    const file = 'shared.test.ts'
    let writes = 0
    const { path, core, engine, project, state } = setup((task, cwd) => {
      if (task.instruction.includes('<<<RUN_PLAN>>>')) {
        const source = task.instruction.includes('edit a.ts') ? 'a.ts' : 'b.ts'
        const next = variant === 'reserve' ? ['c.ts', 'b.ts'] : ['c.ts']
        return block('RUN_PLAN', { contract: {}, steps: [{ key: 's', role: 'backend', instruction: 'repair',
          dependsOn: [], scope: task.instruction.includes('edit c.ts') ? next : [source, file] }] })
      }
      if (task.instruction.includes('<<<STEP_REPORT>>>')) {
        writes++
        writeFileSync(join(cwd, 'b.ts'), 'change ' + writes)
        if (variant !== 'unwritten') writeFileSync(join(cwd, file), 'test ' + writes)
        return report
      }
      if (task.instruction.includes('<<<VERDICT>>>')) return writes > 1 ? verdict : block('VERDICT', {
        decision: 'rework', summary: 'missing case', evidence: ['b.ts needs a fix'],
        issues: [{ step: 's', file: 'b.ts', description: 'handle missing inputs' }],
      })
      return handoff
    })
    writeFileSync(join(path, file), 'baseline')
    git(path, 'add', file)
    git(path, 'commit', '-m', 'common suite')
    const members = reviewIssues(core, project.id)
    const first = members[0]!.id, second = members[1]!.id
    if (variant === 'parked' || variant === 'reserve') members.push(core.cards.create({ projectId: project.id, type: 'bug',
      sourceCardId: members[0]!.sourceCardId!, title: 'edit c.ts', acceptanceCriteria: 'verify c.ts' }))
    engine.config.save(project.id, undefined, { mode: 'Lead', sensitive: ['a.ts', 'c.ts'], maxModules: 8,
      pendingTestFiles: 'recheck', approval: 'conditional', reviewRework: 'manual' })
    core.workflow.startReviewFixes(project.id, { requestId: 'review-retry-test', adapterType: 'test-cli', members, mode: 'shared' })
    await core.workflow.waitForIdle()
    expect(state(second), state(second)?.note).toMatchObject({ phase: 'blocked', reason: 'rework_exhausted',
      wip: expect.any(String), done: [] })
    expect(state(second)?.checkpoint?.writes.includes(file)).toBe(variant !== 'unwritten')
    if (variant === 'parked') {
      expect(state(members[2]!.id)?.phase).toBe('awaiting_approval')
      expect(engine.store.latest(second, 'parked_wip')).toBeTruthy()
    }
    if (variant === 'reserve') engine.config.save(project.id, undefined,
      { ...engine.config.get(project.id), pendingTestFiles: 'reserve' })
    engine.act(second, 'retry')
    await core.workflow.waitForIdle()
    expect(state(first)?.phase).toBe('awaiting_approval')
    const allowed = variant === 'recheck' || variant === 'parked'
    expect(engine.store.latest(second, 'locate_error')).toBeFalsy()
    expect(state(second)?.phase, state(second)?.note).toBe(allowed ? 'verified' : 'waiting')
    if (variant === 'reserve') expect(state(members[2]!.id)).toMatchObject({
      phase: 'waiting', note: expect.stringContaining('共用 b.ts'),
    })
    expect(writes).toBe(allowed ? 2 : 1)
    expect(readFileSync(join(path, file), 'utf8')).toBe('baseline')
  })

it.each(['scheduled', 'failing', 'missing', 'incomplete', 'unrelated', 'worker'] as const)(
  'keeps a worker verification note separate from actual unfinished work (%s)', async variant => {
    const file = 'shopping.test.js'
    const note = '按本步骤要求未自测，待验收器执行 node --test ' + (variant === 'unrelated' ? 'other.test.js' : file) + '。'
    const { project, path, start, state, card, engine, calls } = setup((task, cwd) => {
      if (task.instruction.includes('<<<RUN_PLAN>>>')) return block('RUN_PLAN', {
        contract: {}, steps: [{ key: 's', role: 'test', scope: [file], instruction: 'add regression', dependsOn: [] }],
      })
      if (task.instruction.includes('<<<VERDICT>>>')) return verdict
      if (!task.instruction.includes('<<<STEP_REPORT>>>')) return handoff
      writeFileSync(join(cwd, file), variant === 'failing' ? 'throw Error("missing value")' : 'require("node:assert").ok(true)')
      return block('STEP_REPORT', {
        changedFiles: [file], deviations: [], assumptions: [],
        unfinished: variant === 'incomplete' ? [note, '尚未覆盖异常输入'] : [note], summary: '已增加用例',
      })
    })
    if (variant !== 'missing') {
      writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { test: 'node --test --test-concurrency=1' } }))
      git(path, 'add', 'package.json')
      git(path, 'commit', '-m', 'configure tests')
    }
    engine.config.save(project.id, undefined, {
      mode: 'Lead', approval: 'never', maxRework: 0, worktree: 'auto', selfCheck: variant === 'worker' ? 'light' : 'none',
    })
    await start()
    if (variant === 'scheduled' || variant === 'failing') {
      expect(engine.store.latest(card.id, 'step_handoff'), state()?.note).toMatchObject({
        report: { unfinished: [], verificationPending: [note] },
      })
      const checks = engine.store.history(card.id).filter(a => a.kind === 'verification').map(a => a.payload)
      expect(checks).toContainEqual(expect.objectContaining({
        level: 'L2', exitCode: variant === 'scheduled' ? 0 : 1,
      }))
      if (variant === 'scheduled') expect(checks).toContainEqual(expect.objectContaining({ level: 'L3', exitCode: 0 }))
      expect(engine.store.latest(card.id, 'repair')).toBeFalsy()
      expect(calls.filter(t => t.instruction.includes('<<<STEP_REPORT>>>'))).toHaveLength(1)
    } else {
      expect(state()?.note).toContain(variant === 'incomplete' ? '尚未覆盖异常输入' : note)
    }
    expect(state()?.phase).toBe(variant === 'scheduled' ? 'in_acceptance' : 'blocked')
  },
)

it('enforces the total file limit for a single worker and an edited approval', async () => {
  const { core, engine, card, project, start, state, calls } = setup()
  engine.store.record(card.id, 'targets', ['a.ts', 'b.ts'])
  engine.config.save(project.id, undefined, { maxFiles: 1, approval: 'always', mode: 'Solo', worktree: 'auto' })
  await start()
  expect(state()).toMatchObject({ phase: 'blocked', reason: 'scope_limit', note: expect.stringContaining('2 个文件') })
  expect(calls).toHaveLength(0)
  engine.config.save(project.id, card.id, { maxFiles: 2 })
  engine.act(card.id, 'retry')
  await core.workflow.waitForIdle()
  expect(state()?.phase).toBe('awaiting_approval')
  const step = state()!.plan!.steps[0]!
  expect(() => engine.act(card.id, 'approve', '', [{ ...step, scope: ['a.ts', 'b.ts', 'c.ts'] }])).toThrow('单卡文件上限')
  expect(state()?.phase).toBe('awaiting_approval')
  expect(calls).toHaveLength(0)
})

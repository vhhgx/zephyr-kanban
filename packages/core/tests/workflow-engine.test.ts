import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createKanbanCore,
  type AgentAdapter,
  type AgentContext,
  type AgentEventHandler,
  type AgentResult,
  type AgentSessionHandle,
  type AgentTask,
} from '../src/index.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

class FakeAdapter implements AgentAdapter {
  readonly permissionModes = ['read-only', 'workspace-write'] as const
  readonly defaultPermissionMode = 'workspace-write'
  runs = 0
  resumes = 0
  readonly prompts: string[] = []
  failResume = false
  failRun = false
  exitCode = 0
  stopped = false

  constructor(readonly type: string = 'fake') {}

  async run(task: AgentTask, _cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    if (this.failRun) throw new Error('run failed')
    this.runs += 1
    this.prompts.push(context.prompt)
    const sessionId = `session-${this.runs}`
    onEvent({ type: 'session', sessionId })
    const summary = task.instruction.includes('TASKS_JSON')
      ? '<<<TASKS_JSON>>>[{"title":"API task","body":"Implement endpoint","acceptanceCriteria":"Tests pass"}]<<<END_TASKS_JSON>>>'
      : task.instruction.includes('PROJECT_REVIEW')
        ? '<<<PROJECT_REVIEW>>>{"overview":"Atlas service overview","bugs":[{"title":"Unsafe cache","body":"Cache can race","acceptanceCriteria":"Race test passes"}]}<<<END_PROJECT_REVIEW>>>'
        : task.instruction.includes('REQUIREMENT_DOC')
          ? '<<<REQUIREMENT_DOC>>>{"body":"# Audit export\\n\\nExport signed records.","acceptanceCriteria":"Downloads a valid file"}<<<END_REQUIREMENT_DOC>>>'
      : 'Development complete'
    return {
      sessionId,
      completed: Promise.resolve({
        summary,
        exitCode: this.exitCode,
        inputTokens: 100,
        outputTokens: 20,
        tokenEstimated: false,
      }),
    }
  }

  async resume(_sessionId: string, task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler) {
    this.resumes += 1
    if (this.failResume) throw new Error('resume failed')
    return this.run(task, cwd, context, onEvent)
  }

  async stop(): Promise<void> { this.stopped = true }
}

class DeferredAdapter implements AgentAdapter {
  readonly type = 'deferred'
  stopped = false
  private resolveResult: ((result: AgentResult) => void) | null = null

  async run(_task: AgentTask, _cwd: string, _context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    onEvent({ type: 'session', sessionId: 'deferred-session' })
    return {
      sessionId: 'deferred-session',
      completed: new Promise(resolve => { this.resolveResult = resolve }),
    }
  }

  async resume(_sessionId: string, task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler) {
    return await this.run(task, cwd, context, onEvent)
  }

  async stop(): Promise<void> { this.stopped = true }

  complete(): void {
    this.resolveResult?.({ summary: 'Late success', exitCode: 0, inputTokens: 10, outputTokens: 2, tokenEstimated: false })
  }
}

class BlockingAdapter implements AgentAdapter {
  readonly type = 'blocking'
  stopped = false
  readonly runs: AgentTask[] = []
  private readonly resolvers: ((result: AgentResult) => void)[] = []

  async run(task: AgentTask, _cwd: string, _context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    const sessionId = `blocking-session-${this.runs.length + 1}`
    this.runs.push(task)
    onEvent({ type: 'session', sessionId })
    return {
      sessionId,
      completed: new Promise(resolve => { this.resolvers.push(resolve) }),
    }
  }

  async resume(_sessionId: string, task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler) {
    return await this.run(task, cwd, context, onEvent)
  }

  async stop(): Promise<void> { this.stopped = true }

  completeOldest(result: Partial<AgentResult> = {}): void {
    this.resolvers.shift()?.({
      summary: 'Done',
      exitCode: 0,
      inputTokens: 10,
      outputTokens: 2,
      tokenEstimated: false,
      ...result,
    })
  }
}

function blockingFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'zephyr-queue-'))
  directories.push(directory)
  const core = createKanbanCore(':memory:', { defaultAdapter: 'blocking' })
  const adapter = new BlockingAdapter()
  core.workflow.registerAdapter(adapter)
  const project = core.projects.create({ name: 'Queue', path: directory })
  core.knowledge.initialize(project.id)
  return { core, adapter, project }
}

async function eventually(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  expect(condition()).toBe(true)
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'zephyr-workflow-'))
  directories.push(directory)
  let id = 0
  const core = createKanbanCore(':memory:', {
    defaultAdapter: 'fake',
    id: () => `id-${++id}`,
    now: (() => { let now = 1_000; return () => ++now })(),
  })
  const adapter = new FakeAdapter()
  core.workflow.registerAdapter(adapter)
  const project = core.projects.create({ name: 'Atlas', path: directory })
  core.knowledge.initialize(project.id)
  return { core, adapter, project }
}

describe('WorkflowEngine', () => {
  it('runs development once and creates one acceptance card', async () => {
    const { core, adapter, project } = fixture()
    const card = core.cards.create({
      projectId: project.id,
      type: 'task',
      title: 'Implement API',
      acceptanceCriteria: 'All tests pass',
    })

    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'move-1' })
    await core.workflow.waitForIdle()
    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'move-1' })

    expect(adapter.runs).toBe(1)
    expect(core.repository.getCard(card.id)).toMatchObject({ columnKey: 'test', sessionId: 'session-1' })
    expect(core.repository.findCardsBySource(card.id, 'acceptance')).toHaveLength(1)
    expect(core.workflow.executions(card.id)[0]).toMatchObject({ status: 'succeeded', inputTokens: 100 })
    expect(core.database.prepare('SELECT COUNT(*) AS count FROM triggers WHERE action = ?').get('run_development'))
      .toEqual({ count: 1 })
    core.close()
  })

  it('uses an agent result to split an approved requirement into tasks', async () => {
    const { core, project } = fixture()
    const requirement = core.cards.create({
      projectId: project.id,
      type: 'requirement',
      title: 'Add audit export',
      body: 'Export the audit ledger.',
      columnKey: 'review',
    })

    core.workflow.approve(requirement.id, 'approve-1')
    await core.workflow.waitForIdle()

    expect(core.repository.getCard(requirement.id)?.columnKey).toBe('ready')
    expect(core.repository.findCardsBySource(requirement.id, 'task')).toEqual([
      expect.objectContaining({ title: 'API task', columnKey: 'ready' }),
    ])
    core.close()
  })

  it('drafts a discussed requirement and moves it into document review', async () => {
    const { core, project } = fixture()
    const requirement = core.cards.create({ projectId: project.id, type: 'requirement', title: 'Audit export' })
    core.comments.add(requirement.id, 'Export JSON and retain signatures')

    core.workflow.continue(requirement.id, 'draft-request')
    await core.workflow.waitForIdle()

    expect(core.repository.getCard(requirement.id)).toMatchObject({
      columnKey: 'review',
      body: expect.stringContaining('Audit export'),
      acceptanceCriteria: 'Downloads a valid file',
    })
    core.close()
  })

  it('converts a backlog requirement into a document review card and archives the source', () => {
    const { core, project } = fixture()
    const requirement = core.cards.create({
      projectId: project.id,
      type: 'requirement',
      title: 'Audit export',
      body: 'Export JSON and retain signatures',
      columnKey: 'backlog',
    })

    const converted = core.workflow.convertRequirementToDocument(requirement.id, 'convert-1')

    expect(converted.reviewCard).toMatchObject({
      columnKey: 'review',
      reviewKind: 'document',
      sourceCardId: requirement.id,
    })
    expect(core.repository.getCard(requirement.id)).toMatchObject({
      columnKey: 'backlog',
      archivedAt: expect.any(Number),
    })
    expect(() => core.workflow.convertRequirementToDocument(requirement.id, 'convert-2'))
      .toThrow('Archived requirements cannot be converted')
    core.close()
  })

  it('reviews a project, updates the project card and creates defect cards', async () => {
    const { core, project } = fixture()

    core.workflow.reviewProject(project.id, 'project-review')
    await core.workflow.waitForIdle()

    const board = core.projects.board(project.id)
    expect(board.cards.find(card => card.type === 'project')?.body).toBe('Atlas service overview')
    expect(board.cards).toContainEqual(expect.objectContaining({ type: 'bug', title: 'Unsafe cache', columnKey: 'ready' }))
    expect(board.cards).toContainEqual(expect.objectContaining({ reviewKind: 'knowledge_change', columnKey: 'review' }))
    core.close()
  })

  it('persists a stable structured scope for project review', async () => {
    const { core, adapter, project } = fixture()

    const trigger = core.workflow.reviewProject(project.id, 'scoped-project-review', {
      adapterType: 'fake',
      reviewScope: ['tests', 'bugs'],
    })
    await core.workflow.waitForIdle()

    expect(trigger.reviewScope).toEqual(['bugs', 'tests'])
    expect(core.repository.getTriggerByIdempotencyKey('scoped-project-review')).toMatchObject({
      adapterType: 'fake',
      reviewScope: ['bugs', 'tests'],
    })
    expect(adapter.prompts[0]).toContain('Review scope: bugs, tests.')
    expect(adapter.prompts[0]).toContain('Find concrete bugs')
    expect(adapter.prompts[0]).toContain('Review automated tests')
    expect(adapter.prompts[0]).not.toContain('Describe the project purpose')
    core.close()
  })

  it('does not overwrite project state when project review fails', async () => {
    const { core, adapter, project } = fixture()
    adapter.exitCode = 2
    const projectCard = core.projects.board(project.id).cards.find(card => card.type === 'project')!

    core.workflow.reviewProject(project.id, 'failed-project-review', { reviewScope: ['bugs'] })
    await core.workflow.waitForIdle()

    expect(core.repository.getCard(projectCard.id)?.body).toBe(project.path)
    expect(core.repository.findCardsBySource(projectCard.id, 'bug')).toHaveLength(0)
    expect(core.repository.getTriggerByIdempotencyKey('failed-project-review')).toMatchObject({ status: 'failed' })
    expect(core.workflow.executions(projectCard.id)[0]).toMatchObject({ status: 'failed', exitCode: 2 })
    core.close()
  })

  it('moves accepted source work to release with its acceptance card', async () => {
    const { core, project } = fixture()
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Ship endpoint' })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop' })
    await core.workflow.waitForIdle()
    const acceptance = core.repository.findCardsBySource(task.id, 'acceptance')[0]!

    core.workflow.approve(acceptance.id, 'accept')

    expect(core.repository.getCard(task.id)?.columnKey).toBe('release')
    expect(core.repository.getCard(acceptance.id)?.columnKey).toBe('release')
    core.close()
  })

  it('returns rejected acceptance work to development and resumes its session', async () => {
    const { core, adapter, project } = fixture()
    const task = core.cards.create({ projectId: project.id, type: 'bug', title: 'Repair endpoint' })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop' })
    await core.workflow.waitForIdle()
    const acceptance = core.repository.findCardsBySource(task.id, 'acceptance')[0]!

    core.workflow.reject(acceptance.id, 'reject', 'The error state is incomplete')
    await core.workflow.waitForIdle()

    expect(adapter.resumes).toBeGreaterThan(0)
    expect(core.comments.list(task.id)[0]?.body).toBe('The error state is incomplete')
    expect(core.repository.getCard(task.id)?.columnKey).toBe('test')
    expect(core.repository.getCard(acceptance.id)?.columnKey).toBe('test')
    core.close()
  })

  it('records rejected acceptance feedback without resuming development when execution is not allowed', async () => {
    const { core, adapter, project } = fixture()
    const task = core.cards.create({ projectId: project.id, type: 'bug', title: 'Repair endpoint' })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop' })
    await core.workflow.waitForIdle()
    const acceptance = core.repository.findCardsBySource(task.id, 'acceptance')[0]!

    core.workflow.reject(acceptance.id, 'reject-without-resume', 'Record feedback only', { resumeDevelopment: false })
    await core.workflow.waitForIdle()

    expect(adapter.resumes).toBe(0)
    expect(core.comments.list(task.id)).toHaveLength(0)
    expect(core.repository.getCard(task.id)?.columnKey).toBe('test')
    expect(core.repository.getCard(acceptance.id)?.columnKey).toBe('dev')
    expect(core.workflow.executions(task.id)).toHaveLength(1)
    core.close()
  })

  it('starts a distinct development trigger for every rejected acceptance round', async () => {
    const { core, adapter, project } = fixture()
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Iterate endpoint' })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop-round-1' })
    await core.workflow.waitForIdle()
    const acceptance = core.repository.findCardsBySource(task.id, 'acceptance')[0]!

    core.workflow.reject(acceptance.id, 'reject-round-1', 'First revision')
    await core.workflow.waitForIdle()
    core.workflow.reject(acceptance.id, 'reject-round-2', 'Second revision')
    await core.workflow.waitForIdle()

    expect(adapter.resumes).toBe(2)
    expect(core.workflow.executions(task.id)).toHaveLength(3)
    expect(core.repository.getCard(task.id)?.columnKey).toBe('test')
    expect(core.repository.getCard(acceptance.id)?.columnKey).toBe('test')
    expect(core.database.prepare("SELECT COUNT(*) AS count FROM triggers WHERE action = 'run_development'").get())
      .toEqual({ count: 3 })
    core.close()
  })

  it('does not resume a session owned by another adapter', async () => {
    const { core, project } = fixture()
    const alternate = new FakeAdapter('alternate')
    core.workflow.registerAdapter(alternate)
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Switch agent' })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop-with-fake' })
    await core.workflow.waitForIdle()

    core.workflow.continue(task.id, 'continue-with-alternate', { adapterType: 'alternate', permissionMode: 'read-only' })
    await core.workflow.waitForIdle()

    expect(alternate.runs).toBe(1)
    expect(alternate.resumes).toBe(0)
    expect(core.repository.getCard(task.id)).toMatchObject({ sessionAdapterType: 'alternate' })
    core.close()
  })

  it('keeps using the card session adapter when a later instruction omits Agent options', async () => {
    const { core, adapter, project } = fixture()
    const alternate = new FakeAdapter('alternate')
    core.workflow.registerAdapter(alternate)
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Keep agent ownership' })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop-default' })
    await core.workflow.waitForIdle()
    core.workflow.continue(task.id, 'switch-agent', { adapterType: 'alternate', permissionMode: 'read-only' })
    await core.workflow.waitForIdle()

    core.workflow.continue(task.id, 'continue-current-agent')
    await core.workflow.waitForIdle()

    expect(adapter.resumes).toBe(0)
    expect(alternate.runs).toBe(2)
    expect(alternate.resumes).toBe(1)
    expect(core.repository.getCard(task.id)).toMatchObject({ sessionAdapterType: 'alternate' })
    core.close()
  })

  it('rejects permission modes not declared by the selected adapter', () => {
    const { core, project } = fixture()
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Permission validation' })

    expect(() => core.workflow.continue(task.id, 'bad-permission', {
      adapterType: 'fake',
      permissionMode: 'danger-full-access',
    })).toThrow('permission mode is not available')
    core.close()
  })

  it('lets the defaultAdapter setting override the injected default adapter', async () => {
    const { core, adapter, project } = fixture()
    const alternate = new FakeAdapter('alternate')
    core.workflow.registerAdapter(alternate)

    core.settings.update({ defaultAdapter: 'alternate' })
    expect(core.workflow.defaultAdapterType()).toBe('alternate')

    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Use configured default' })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop-with-settings-default' })
    await core.workflow.waitForIdle()

    expect(alternate.runs).toBe(1)
    expect(adapter.runs).toBe(0)

    // 设置指向未注册的 adapter 时回退到注入的启动默认值
    core.settings.update({ defaultAdapter: 'missing-adapter' })
    expect(core.workflow.defaultAdapterType()).toBe('fake')
    core.settings.update({ defaultAdapter: null })
    expect(core.workflow.defaultAdapterType()).toBe('fake')
    core.close()
  })

  it('validates the defaultAdapter setting value', () => {
    const { core } = fixture()
    expect(() => core.settings.update({ defaultAdapter: 'bad adapter!' })).toThrow('adapter')
    core.close()
  })

  it('falls back to a new session when resume admission fails', async () => {
    const { core, adapter, project } = fixture()
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Continue task' })
    core.repository.updateCardExecution(task.id, 'old-session', 'old context', 2_000, 'fake')
    adapter.failResume = true

    core.workflow.continue(task.id, 'continue-request')
    await core.workflow.waitForIdle()

    expect(adapter.resumes).toBe(1)
    expect(adapter.runs).toBe(1)
    expect(core.workflow.executions(task.id)[0]?.status).toBe('succeeded')
    core.close()
  })

  it('records failed triggers when no adapter is configured', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-no-adapter-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'No adapter', path: directory })
    core.knowledge.initialize(project.id)
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Cannot run' })

    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'move' })
    await core.workflow.waitForIdle()

    expect(core.database.prepare('SELECT status, last_error FROM triggers').get()).toMatchObject({
      status: 'failed',
      last_error: 'No Agent adapter is configured',
    })
    core.close()
  })

  it('claims a replayed transition trigger only once while execution is still starting', async () => {
    const { core, adapter, project } = fixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Concurrent move' })

    await Promise.all([
      core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'same-move' }),
      core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'same-move' }),
    ])
    await core.workflow.waitForIdle()

    expect(adapter.runs).toBe(1)
    expect(core.database.prepare('SELECT attempt_count FROM triggers WHERE action = ?').get('run_development'))
      .toEqual({ attempt_count: 1 })
    core.close()
  })

  it('uses persisted target-column trigger configuration', async () => {
    const { core, adapter, project } = fixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Manual development' })
    core.database.prepare(`UPDATE columns SET has_trigger = 0, trigger_action_json = NULL WHERE project_id = ? AND key = 'dev'`)
      .run(project.id)

    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'manual-dev' })
    await core.workflow.waitForIdle()

    expect(adapter.runs).toBe(0)
    expect(core.repository.getCard(card.id)?.columnKey).toBe('dev')
    core.close()
  })

  it('does not let a late successful result overwrite user cancellation', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-cancel-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:', { defaultAdapter: 'deferred' })
    const adapter = new DeferredAdapter()
    core.workflow.registerAdapter(adapter)
    const project = core.projects.create({ name: 'Cancel', path: directory })
    core.knowledge.initialize(project.id)
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Long task' })

    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'start-long-task' })
    await Promise.resolve()
    await Promise.resolve()
    await core.workflow.stop(card.id)
    adapter.complete()
    await core.workflow.waitForIdle()

    expect(adapter.stopped).toBe(true)
    expect(core.workflow.executions(card.id)[0]?.status).toBe('cancelled')
    expect(core.database.prepare('SELECT status FROM triggers WHERE card_id = ?').get(card.id)).toEqual({ status: 'cancelled' })
    expect(core.repository.getCard(card.id)?.columnKey).toBe('dev')
    core.close()
  })

  it('finishes the development and acceptance flow after resuming an open execution', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-recovery-'))
    directories.push(directory)
    const databaseFile = join(directory, 'kanban.db')
    const first = createKanbanCore(databaseFile)
    const project = first.projects.create({ name: 'Recovery', path: directory })
    first.knowledge.initialize(project.id)
    const card = first.cards.create({ projectId: project.id, type: 'task', title: 'Resume task' })
    first.repository.updateCardColumn(card.id, 'dev', 1024, 2_000)
    first.repository.updateCardExecution(card.id, 'old-session', 'frozen prompt', 2_001)
    first.repository.insertExecution({
      id: 'open-execution', cardId: card.id, sessionId: 'old-session', adapterType: 'fake', status: 'running',
      promptSnapshot: 'frozen prompt', resultSummary: null, exitCode: null, inputTokens: null, outputTokens: null,
      tokenEstimated: true, startedAt: 2_001, endedAt: null,
    })
    first.close()

    const second = createKanbanCore(databaseFile, { defaultAdapter: 'fake' })
    second.workflow.registerAdapter(new FakeAdapter())
    second.workflow.recover()
    await second.workflow.waitForIdle()

    expect(second.workflow.executions(card.id)[0]?.status).toBe('succeeded')
    expect(second.repository.getCard(card.id)?.columnKey).toBe('test')
    expect(second.repository.findCardsBySource(card.id, 'acceptance')).toHaveLength(1)
    second.close()
  })

  it('replays saved successful output to finish trigger side effects after restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-replay-'))
    directories.push(directory)
    const databaseFile = join(directory, 'kanban.db')
    const first = createKanbanCore(databaseFile)
    const project = first.projects.create({ name: 'Replay', path: directory })
    const projectCard = first.projects.board(project.id).cards.find(card => card.type === 'project')!
    first.repository.insertTrigger({
      id: 'review-trigger',
      cardId: projectCard.id,
      transitionId: null,
      action: 'review_project',
      idempotencyKey: 'replay-review',
      actionFingerprint: 'fingerprint',
      adapterType: 'fake',
      permissionMode: 'read-only',
      reviewScope: ['architecture', 'bugs'],
      status: 'claimed',
      attemptCount: 1,
      leaseUntil: Date.now() + 60_000,
      lastError: null,
      createdAt: 1_000,
      updatedAt: 1_001,
    })
    first.repository.insertExecution({
      id: 'saved-review',
      cardId: projectCard.id,
      triggerId: 'review-trigger',
      sessionId: 'saved-session',
      adapterType: 'fake',
      status: 'succeeded',
      promptSnapshot: 'saved prompt',
      resultSummary: '<<<PROJECT_REVIEW>>>{"overview":"Recovered overview","bugs":[{"title":"Recovered bug"}]}<<<END_PROJECT_REVIEW>>>',
      exitCode: 0,
      inputTokens: 12,
      outputTokens: 8,
      tokenEstimated: false,
      startedAt: 1_002,
      endedAt: 1_003,
    })
    first.close()

    const second = createKanbanCore(databaseFile, { defaultAdapter: 'fake' })
    const adapter = new FakeAdapter()
    second.workflow.registerAdapter(adapter)
    second.workflow.recover()
    await second.workflow.waitForIdle()

    expect(adapter.runs).toBe(0)
    expect(second.repository.getTrigger('review-trigger')?.status).toBe('succeeded')
    expect(second.repository.getCard(projectCard.id)?.body).toBe('Recovered overview')
    expect(second.repository.findCardsBySource(projectCard.id, 'bug')).toEqual([
      expect.objectContaining({ title: 'Recovered bug' }),
    ])
    second.close()
  })

  it('queues a second development trigger until the project execution settles', async () => {
    const { core, adapter, project } = blockingFixture()
    const first = core.cards.create({ projectId: project.id, type: 'task', title: 'First task' })
    const second = core.cards.create({ projectId: project.id, type: 'task', title: 'Second task' })

    await core.workflow.move(first.id, { toColumnKey: 'dev', requestId: 'dev-first' })
    expect(adapter.runs).toHaveLength(1)
    expect(core.workflow.executions(first.id)[0]?.status).toBe('running')

    await core.workflow.move(second.id, { toColumnKey: 'dev', requestId: 'dev-second' })
    expect(adapter.runs).toHaveLength(1)
    expect(core.workflow.executions(second.id)).toHaveLength(0)
    expect(core.database.prepare(
      "SELECT status FROM triggers WHERE card_id = ? AND action = 'run_development'",
    ).get(second.id)).toEqual({ status: 'pending' })
    expect(core.projects.globalBoard().cardActivity[second.id])
      .toEqual({ running: false, queued: true, queuePosition: 1, failed: false })

    adapter.completeOldest()
    await eventually(() => adapter.runs.length === 2)

    expect(core.repository.getCard(first.id)?.columnKey).toBe('test')
    expect(core.workflow.executions(first.id)[0]?.status).toBe('succeeded')
    expect(core.workflow.executions(second.id)[0]?.status).toBe('running')

    adapter.completeOldest()
    await core.workflow.waitForIdle()

    expect(core.repository.getCard(second.id)?.columnKey).toBe('test')
    expect(core.workflow.executions(second.id)[0]?.status).toBe('succeeded')
    core.close()
  })

  it('advances the project queue when the active execution fails', async () => {
    const { core, adapter, project } = blockingFixture()
    const first = core.cards.create({ projectId: project.id, type: 'task', title: 'Failing task' })
    const second = core.cards.create({ projectId: project.id, type: 'task', title: 'Queued task' })

    await core.workflow.move(first.id, { toColumnKey: 'dev', requestId: 'dev-failing' })
    await core.workflow.move(second.id, { toColumnKey: 'dev', requestId: 'dev-queued' })
    expect(adapter.runs).toHaveLength(1)

    adapter.completeOldest({ exitCode: 1, summary: 'Build broke' })
    await eventually(() => adapter.runs.length === 2)

    expect(core.workflow.executions(first.id)[0]?.status).toBe('failed')
    expect(core.database.prepare(
      "SELECT status FROM triggers WHERE card_id = ? AND action = 'run_development'",
    ).get(first.id)).toEqual({ status: 'failed' })
    expect(core.repository.getCard(first.id)?.columnKey).toBe('dev')
    expect(core.workflow.executions(second.id)[0]?.status).toBe('running')

    adapter.completeOldest()
    // 第一张卡的失败开发触发器会按重试配额（attempt_count < 3）在项目空闲时
    // 自动重试两轮；把这两轮也跑完（仍失败），队列才真正空闲
    await eventually(() => adapter.runs.length === 3)
    adapter.completeOldest({ exitCode: 1, summary: 'Build broke' })
    await eventually(() => adapter.runs.length === 4)
    adapter.completeOldest({ exitCode: 1, summary: 'Build broke' })
    await core.workflow.waitForIdle()
    expect(core.workflow.executions(second.id)[0]?.status).toBe('succeeded')
    expect(core.database.prepare(
      "SELECT status, attempt_count FROM triggers WHERE card_id = ? AND action = 'run_development'",
    ).get(first.id)).toEqual({ status: 'failed', attempt_count: 3 })
    core.close()
  })

  it('cancels queued development triggers so they never run', async () => {
    const { core, adapter, project } = blockingFixture()
    const first = core.cards.create({ projectId: project.id, type: 'task', title: 'Running task' })
    const second = core.cards.create({ projectId: project.id, type: 'task', title: 'Cancelled task' })

    await core.workflow.move(first.id, { toColumnKey: 'dev', requestId: 'dev-running' })
    await core.workflow.move(second.id, { toColumnKey: 'dev', requestId: 'dev-cancelled' })
    expect(adapter.runs).toHaveLength(1)

    expect(core.workflow.cancelQueued(second.id)).toBe(1)
    expect(core.database.prepare(
      "SELECT status FROM triggers WHERE card_id = ? AND action = 'run_development'",
    ).get(second.id)).toEqual({ status: 'cancelled' })
    expect(core.projects.globalBoard().cardActivity[second.id]).toBeUndefined()

    adapter.completeOldest()
    await core.workflow.waitForIdle()
    // 被取消的排队任务不推进、不执行，卡片退回待开发
    expect(adapter.runs).toHaveLength(1)
    expect(core.workflow.executions(second.id)).toHaveLength(0)
    expect(core.repository.getCard(second.id)?.columnKey).toBe('ready')
    expect(core.workflow.executions(first.id)[0]?.status).toBe('succeeded')
    core.close()
  })

  it('runs development for different projects concurrently', async () => {
    const { core, adapter, project } = blockingFixture()
    const other = core.projects.create({ name: 'Other', path: `${project.path}-other` })
    core.knowledge.initialize(other.id)
    const first = core.cards.create({ projectId: project.id, type: 'task', title: 'Project one task' })
    const second = core.cards.create({ projectId: other.id, type: 'task', title: 'Project two task' })

    await core.workflow.move(first.id, { toColumnKey: 'dev', requestId: 'dev-project-one' })
    await core.workflow.move(second.id, { toColumnKey: 'dev', requestId: 'dev-project-two' })

    expect(adapter.runs).toHaveLength(2)
    expect(core.workflow.executions(first.id)[0]?.status).toBe('running')
    expect(core.workflow.executions(second.id)[0]?.status).toBe('running')

    adapter.completeOldest()
    adapter.completeOldest()
    await core.workflow.waitForIdle()

    expect(core.repository.getCard(first.id)?.columnKey).toBe('test')
    expect(core.repository.getCard(second.id)?.columnKey).toBe('test')
    core.close()
  })
})

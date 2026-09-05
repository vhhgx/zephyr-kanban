import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createKanbanCore,
  type AgentAdapter,
  type AgentContext,
  type AgentEventHandler,
  type AgentSessionHandle,
  type AgentTask,
} from '../src/index.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

class FakeAdapter implements AgentAdapter {
  readonly type = 'fake'
  runs = 0
  resumes = 0
  readonly prompts: string[] = []
  failResume = false
  failRun = false
  stopped = false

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
        exitCode: 0,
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

  it('falls back to a new session when resume admission fails', async () => {
    const { core, adapter, project } = fixture()
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Continue task' })
    core.repository.updateCardExecution(task.id, 'old-session', 'old context', 2_000)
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
})

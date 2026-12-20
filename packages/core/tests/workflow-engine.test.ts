import { recordTestTrial } from './trial-helpers.js'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createKanbanCore as createRawKanbanCore,
  type AgentAdapter,
  type AgentContext,
  type AgentEventHandler,
  type AgentResult,
  type AgentSessionHandle,
  type AgentTask,
} from '../src/index.js'

/** 本测试文件专门验证单 Agent 状态机行为；显式关闭默认开启的编排模式以隔离单 Agent 路径。 */
function createKanbanCore(...args: Parameters<typeof createRawKanbanCore>): ReturnType<typeof createRawKanbanCore> {
  const core = createRawKanbanCore(...args)
  core.settings.update({ orchestrationEnabled: false })
  return core
}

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
  readonly cwds: string[] = []
  failResume = false
  failRun = false
  exitCode = 0
  stopped = false
  /** 让调用方按用例覆写一次 summary（例如验证「文档没写版本号」的分支）。 */
  summaryOverride: string | null = null

  constructor(readonly type: string = 'fake') {}

  /** 模拟 agent 的执行改动：run 时往 cwd 写一个文件（自动提交测试用）。 */
  touchFileInRun: string | null = null

  async run(task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
    if (this.failRun) throw new Error('run failed')
    this.runs += 1
    this.cwds.push(cwd)
    this.prompts.push(context.prompt)
    if (this.touchFileInRun !== null) writeFileSync(join(cwd, this.touchFileInRun), `change ${this.runs}\n`)
    const sessionId = `session-${this.runs}`
    onEvent({ type: 'session', sessionId })
    const summary = this.summaryOverride ?? (task.instruction.includes('TASKS_JSON')
      ? '<<<TASKS_JSON>>>[{"title":"API task","body":"Implement endpoint","acceptanceCriteria":"Tests pass","version":"1.6"}]<<<END_TASKS_JSON>>>'
      : task.instruction.includes('PROJECT_REVIEW')
        ? '<<<PROJECT_REVIEW>>>{"overview":"Atlas service overview","bugs":[{"title":"Unsafe cache","body":"Cache can race","acceptanceCriteria":"Race test passes"}]}<<<END_PROJECT_REVIEW>>>'
        : task.instruction.includes('REQUIREMENT_DOC')
          ? '<<<REQUIREMENT_DOC>>>{"body":"# Audit export\\n\\nExport signed records.","acceptanceCriteria":"Downloads a valid file"}<<<END_REQUIREMENT_DOC>>>'
      : 'Development complete'
    )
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
    // 文档里写了「1.6」：归一化成 1.6.0、自动建版本容器、拆分卡归入其中。
    const versions = core.repository.listGlobalCards().filter(card => card.type === 'version')
    expect(versions).toEqual([expect.objectContaining({ title: '1.6.0', columnKey: 'release' })])
    const task = core.repository.findCardsBySource(requirement.id, 'task')[0]
    expect(task?.versionCardId).toBe(versions[0]?.id)
    core.close()
  })

  it('keeps the task split working when the document states no version', async () => {
    const { core, adapter, project } = fixture()
    adapter.summaryOverride = '<<<TASKS_JSON>>>[{"title":"API task","body":"Implement endpoint","acceptanceCriteria":"Tests pass"}]<<<END_TASKS_JSON>>>'
    const requirement = core.cards.create({
      projectId: project.id,
      type: 'requirement',
      title: 'Add audit export',
      body: 'Export the audit ledger.',
      columnKey: 'review',
    })

    core.workflow.approve(requirement.id, 'approve-2')
    await core.workflow.waitForIdle()

    expect(core.repository.findCardsBySource(requirement.id, 'task')[0]?.versionCardId).toBeNull()
    expect(core.repository.listGlobalCards().some(card => card.type === 'version')).toBe(false)
    core.close()
  })

  it('persists the agent-produced checklist on split tasks and feeds progress from it', async () => {
    const { core, adapter, project } = fixture()
    adapter.summaryOverride = '<<<TASKS_JSON>>>[{"title":"API task","body":"Implement endpoint","acceptanceCriteria":"Tests pass","checklist":["创建路由","编写分页逻辑","补测试"]}]<<<END_TASKS_JSON>>>'
    const requirement = core.cards.create({
      projectId: project.id,
      type: 'requirement',
      title: 'Add audit export',
      body: 'Export the audit ledger.',
      columnKey: 'review',
    })

    core.workflow.approve(requirement.id, 'approve-checklist')
    await core.workflow.waitForIdle()

    // 拆出的任务卡带上了 agent 产出的 checklist。
    const task = core.repository.findCardsBySource(requirement.id, 'task')[0]!
    expect(core.cards.checklist(task.id).map(item => item.title)).toEqual(['创建路由', '编写分页逻辑', '补测试'])

    // task 卡进度按自身 checklist 勾选率计算。
    core.cards.updateChecklistItem(task.id, core.cards.checklist(task.id)[0]!.id, { completed: true })
    const progress = core.repository.listGlobalCards().find(card => card.id === task.id)?.taskProgress
    expect(progress).toMatchObject({ total: 3, completed: 1, percent: 33 })
    core.close()
  })

  it('aggregates feature progress from child task checklists with a column fallback', () => {
    const { core, project } = fixture()
    const feature = core.cards.create({ projectId: project.id, type: 'feature', title: 'Feature', columnKey: 'dev' })
    // 有 checklist 的子任务：按勾选率（2/3）。
    const withChecklist = core.cards.create({ projectId: project.id, type: 'task', title: 'With list', parentCardId: feature.id, columnKey: 'dev' })
    core.cards.addChecklistItem(withChecklist.id, '步骤一')
    core.cards.addChecklistItem(withChecklist.id, '步骤二')
    core.cards.addChecklistItem(withChecklist.id, '步骤三')
    // 无 checklist 的子任务：按列位置折算成一项（release 算完成）。
    core.cards.create({ projectId: project.id, type: 'task', title: 'Done by column', parentCardId: feature.id, columnKey: 'release' })
    core.cards.updateChecklistItem(withChecklist.id, core.cards.checklist(withChecklist.id)[0]!.id, { completed: true })
    core.cards.updateChecklistItem(withChecklist.id, core.cards.checklist(withChecklist.id)[1]!.id, { completed: true })

    const progress = core.repository.listGlobalCards().find(card => card.id === feature.id)?.taskProgress
    // 总项 3 + 1（折算），完成 2 + 1（折算）→ 3/4 = 75%。
    expect(progress).toMatchObject({ total: 4, completed: 3, percent: 75 })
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

    expect(core.projects.list()[0]?.lastReviewedAt).toBeUndefined()
    core.workflow.reviewProject(project.id, 'project-review')
    await core.workflow.waitForIdle()
    expect(core.projects.globalBoard().projects[0]?.lastReviewedAt).toEqual(expect.any(Number))

    const board = core.projects.board(project.id)
    expect(board.cards.find(card => card.type === 'project')?.body).toBe('Atlas service overview')
    expect(board.cards).toContainEqual(expect.objectContaining({ type: 'bug', title: 'Unsafe cache', columnKey: 'ready' }))
    expect(board.cards).toContainEqual(expect.objectContaining({ reviewKind: 'knowledge_change', columnKey: 'review' }))
    core.close()
  })

  it('keeps one pending overview by default and respects project overrides without dropping review results', async () => {
    const { core, project, adapter } = fixture()
    const config = core.workflow.collaboration.config
    const proposals = () => core.projects.board(project.id).cards.filter(card =>
      card.reviewKind === 'knowledge_change' && card.columnKey === 'review')
    const review = async (overview: string) => {
      adapter.summaryOverride = '<<<PROJECT_REVIEW>>>' + JSON.stringify({ overview, bugs: [{ title: overview }] }) + '<<<END_PROJECT_REVIEW>>>'
      core.workflow.reviewProject(project.id, 'review-' + overview)
      await core.workflow.waitForIdle()
      const board = core.projects.board(project.id)
      expect(board.cards.find(c => c.type === 'project')?.body).toBe(overview)
      expect(board.cards.some(c => c.type === 'bug' && c.title === overview)).toBe(true)
    }
    try {
      await review('first')
      const first = proposals()[0]!
      await review('second')
      expect(proposals()).toEqual([first])
      config.save(undefined, undefined, { reviewOverview: 'off' })
      config.save(project.id, undefined, { reviewOverview: 'each' })
      await review('third')
      expect(proposals()).toHaveLength(2)
      config.save(project.id, undefined, {})
      await review('fourth')
      expect(proposals()).toHaveLength(2)
      expect(core.knowledge.memoryWrite(project.id, { type: 'finding', title: 'manual', content: 'explicit', targetFile: 'OVERVIEW.md' }).status).toBe('proposed')
      expect(proposals()).toHaveLength(3)
      expect(proposals()).toContainEqual(first)
      expect(core.knowledge.read(project.id, 'OVERVIEW.md')).not.toContain('explicit')
    } finally { core.close() }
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
    expect(adapter.prompts[0]).toContain('缺陷与风险')
    expect(adapter.prompts[0]).toContain('测试与交付基线')
    expect(adapter.prompts[0]).not.toContain('项目用途与架构')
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
    expect(core.projects.globalBoard().projects[0]?.lastReviewedAt).toBeUndefined()
    expect(core.workflow.executions(projectCard.id)[0]).toMatchObject({ status: 'failed', exitCode: 2 })
    core.close()
  })

  it('moves accepted source work to release and archives its acceptance card', async () => {
    const { core, project } = fixture()
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Ship endpoint' })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop' })
    await core.workflow.waitForIdle()
    const acceptance = core.repository.findCardsBySource(task.id, 'acceptance')[0]!

    await recordTestTrial(core.workflow, acceptance.id)
    core.workflow.approve(acceptance.id, 'accept')

    // 功能卡进待发布；验收卡是流程脚手架，通过即软归档，不再占用待发布列。
    expect(core.repository.getCard(task.id)?.columnKey).toBe('release')
    expect(core.repository.getCard(acceptance.id)?.archivedAt).not.toBeNull()
    // 结论沉淀到功能卡：动态 + 评论各一条，读单卡即可看到完整链路。
    expect(core.repository.listCardChanges(task.id, 'acceptance.passed')[0]?.after)
      .toMatchObject({ acceptanceCardId:acceptance.id, method:'external' })
    expect(core.comments.list(task.id)[0]?.body).toContain('[验收通过]')
    core.close()
  })

  it('invalidates trials on unversioned projects when content changes, including same-size writes', async () => {
    const { core, project } = fixture()
    const file = join(project.path, 'page.html')
    writeFileSync(file,'draft')
    const task = core.cards.create({ projectId: project.id, type:'bug', title:'Fix link', columnKey:'test' })
    const { id } = core.cards.create({ projectId:project.id, sourceCardId:task.id, type:'acceptance', title:'Test link' })
    const trial = async () => (await core.workflow.deliveryPlan(id))!.trial!
    expect(await trial()).toMatchObject({ mode:'direct', branch:null, head:null, path:project.path })
    await recordTestTrial(core.workflow,id)
    expect((await trial()).receipt).toBeDefined()
    writeFileSync(file,'final')
    expect((await trial()).receipt).toBeUndefined()
    expect(() => core.workflow.approve(id,'stale')).toThrow(/试用/)
    core.close()
  })

  it('uses local edits from the original worktree and falls back to the source commit only after removal', async () => {
    const { core, project } = fixture()
    const cwd = project.path
    execSync('git init -b main && git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd, stdio:'ignore' })
    const task = core.cards.create({ projectId:project.id, type:'bug', title:'Fix UI', columnKey:'test' })
    const { id } = core.cards.create({ projectId:project.id, sourceCardId:task.id, type:'acceptance', title:'Test UI' })
    const tree = join(cwd,'.zephyr','worktrees','old')
    execSync('git worktree add -b old .zephyr/worktrees/old main', { cwd, stdio:'ignore' })
    core.repository.setCardGitBranch(task.id,'old',1001)
    core.repository.setCardWorktreePath(task.id,tree,1002)
    const trial = async () => (await core.workflow.deliveryPlan(id))!.trial!
    const first = await trial()
    expect(first).toMatchObject({ mode:'worktree', branch:'old', path:tree })
    await recordTestTrial(core.workflow,id)
    const draft = join(tree,'draft.txt')
    writeFileSync(draft,'draft')
    expect((await trial()).receipt).toBeUndefined()
    rmSync(draft)
    execSync('git worktree remove .zephyr/worktrees/old', { cwd, stdio:'ignore' })
    expect(await trial()).toMatchObject({ mode:'branch', branch:'old', head:first.head })
    expect((await trial()).receipt).toBeUndefined()
    execSync('git init -b old .zephyr/worktrees/old', { cwd, stdio:'ignore' })
    await expect(trial()).rejects.toThrow(/核对工作树/)
    core.close()
  })

  it('only routes a source in test to its acceptance, including manual moves without orchestration', async () => {
    const { core, project } = fixture()
    const source = core.cards.create({ projectId: project.id, type:'bug', title:'Manual fix', columnKey:'dev' })
    await core.workflow.move(source.id, { toColumnKey:'test', requestId:'test' })
    await core.workflow.waitForIdle()
    const review = core.repository.findCardsBySource(source.id, 'acceptance')[0]!
    const link = () => core.repository.overviewCards(project.id).find(c => c.id === source.id)?.acceptanceId
    expect(link()).toBe(review.id)
    await core.workflow.move(source.id, { toColumnKey:'release', requestId:'release' })
    expect(link()).toBeNull()
    expect(core.repository.getCard(review.id)?.inactiveAcceptance).toBe(true)
    await core.workflow.move(source.id, { toColumnKey:'test', requestId:'retest' })
    expect(link()).toBe(review.id)
    core.cards.archive(source.id)
    expect(core.repository.getCard(review.id)?.inactiveAcceptance).toBe(true)
    expect(() => core.workflow.approve(review.id, 'stale')).toThrow(/失效/)
    core.close()
  })

  it('seeds the acceptance card checklist from the source acceptance criteria', async () => {
    const { core, project } = fixture()
    const task = core.cards.create({
      projectId: project.id,
      type: 'task',
      title: 'Ship endpoint',
      acceptanceCriteria: '- 列表接口返回分页字段\n- 权限隔离生效\n- 未引入明显回归',
    })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop' })
    await core.workflow.waitForIdle()
    const acceptance = core.repository.findCardsBySource(task.id, 'acceptance')[0]!

    // 验收标准按行拆成原生 checklist 条目，剥离列表前缀，全部未勾选。
    expect(core.cards.checklist(acceptance.id).map(item => item.title)).toEqual([
      '列表接口返回分页字段',
      '权限隔离生效',
      '未引入明显回归',
    ])
    expect(core.cards.checklist(acceptance.id).every(item => !item.completed)).toBe(true)
    core.close()
  })

  it('rebuilds the checklist on rework so stale checkmarks never carry over', async () => {
    const { core, adapter, project } = fixture()
    const task = core.cards.create({
      projectId: project.id,
      type: 'task',
      title: 'Ship endpoint',
      acceptanceCriteria: '首轮标准 A\n首轮标准 B',
    })
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'develop' })
    await core.workflow.waitForIdle()
    const acceptance = core.repository.findCardsBySource(task.id, 'acceptance')[0]!
    // 勾掉一项再驳回：复用复活时清单必须重建，勾选状态不能残留。
    const first = core.cards.checklist(acceptance.id)[0]!
    core.cards.updateChecklistItem(acceptance.id, first.id, { completed: true })

    core.workflow.reject(acceptance.id, 'reject', 'Missing edge case handling')
    await core.workflow.waitForIdle()

    expect(adapter.resumes).toBeGreaterThan(0)
    const rebuilt = core.cards.checklist(acceptance.id)
    expect(rebuilt.map(item => item.title)).toEqual(['首轮标准 A', '首轮标准 B'])
    expect(rebuilt.every(item => !item.completed)).toBe(true)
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
    expect(core.comments.list(task.id)[0]?.body).toBe('[验收驳回] The error state is incomplete')
    expect(core.repository.getCard(task.id)?.columnKey).toBe('test')
    // 验收卡被驳回归档后，返工完成进待测试时复用同一张并复活，body 注入本轮返工重点。
    const revived = core.repository.getCard(acceptance.id)
    expect(revived?.archivedAt).toBeNull()
    expect(revived?.columnKey).toBe('test')
    expect(revived?.body).toContain('上一轮返工重点')
    expect(revived?.body).toContain('The error state is incomplete')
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

    // 低权限调用方只记录返工重点，不触发 Agent 执行；验收卡同样归档。
    expect(adapter.resumes).toBe(0)
    expect(core.comments.list(task.id)).toHaveLength(1)
    expect(core.repository.getCard(task.id)?.columnKey).toBe('test')
    expect(core.repository.getCard(acceptance.id)?.archivedAt).not.toBeNull()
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

  it('runs development inside a git worktree when isolation is requested and reuses it on rework', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-worktree-'))
    directories.push(directory)
    execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: directory, stdio: 'ignore' })
    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    const adapter = new FakeAdapter()
    core.workflow.registerAdapter(adapter)
    const project = core.projects.create({ name: 'Repo', path: directory })
    core.knowledge.initialize(project.id)
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Add export' })

    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'dev-worktree', gitIsolation: 'worktree' })
    await core.workflow.waitForIdle()

    const updated = core.repository.getCard(card.id)
    expect(updated?.gitBranch).toMatch(/^feat\/ZK-\d+/)
    expect(updated?.worktreePath).toContain(join('.zephyr', 'worktrees'))
    expect(adapter.cwds[0]).toBe(updated?.worktreePath)
    expect(existsSync(join(updated!.worktreePath!, '.git'))).toBe(true)

    // 返工/继续会话复用同一工作树，不新建
    core.workflow.continue(card.id, 'continue-worktree')
    await core.workflow.waitForIdle()
    expect(adapter.runs).toBe(2)
    expect(adapter.cwds[1]).toBe(updated?.worktreePath)
    core.close()
  })

  it('runs in the project directory when no isolation is requested', async () => {
    const { core, adapter, project } = fixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Plain task' })
    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'dev-plain' })
    await core.workflow.waitForIdle()
    expect(adapter.cwds[0]).toBe(project.path)
    expect(core.repository.getCard(card.id)?.gitBranch).toBeNull()
    core.close()
  })

  function gitLogCount(cwd: string): number {
    return Number(execSync('git rev-list --count HEAD', { cwd, encoding: 'utf8' }).trim())
  }

  function gitRepoFixture() {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-autocommit-'))
    directories.push(directory)
    execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: directory, stdio: 'ignore' })
    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    const adapter = new FakeAdapter()
    adapter.touchFileInRun = 'implemented.txt'
    core.workflow.registerAdapter(adapter)
    const project = core.projects.create({ name: 'Repo', path: directory })
    core.knowledge.initialize(project.id)
    return { core, adapter, project, directory }
  }

  it('auto-commits after a successful worktree-isolated execution', async () => {
    const { core, project, directory } = gitRepoFixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Add export' })

    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'dev-autocommit', gitIsolation: 'worktree' })
    await core.workflow.waitForIdle()

    const worktreePath = core.repository.getCard(card.id)?.worktreePath
    expect(worktreePath).not.toBeNull()
    // 执行目录里出现了一次自动提交，且工作区已干净（含未跟踪文件的 implemented.txt 也入了提交）。
    expect(gitLogCount(worktreePath!)).toBe(2)
    expect(execSync('git status --porcelain', { cwd: worktreePath!, encoding: 'utf8' }).trim()).toBe('')
    expect(execSync('git log --format=%s -1', { cwd: worktreePath!, encoding: 'utf8' }).trim()).toMatch(/^feat\(ZK-\d+\): Add export$/)
    expect(core.comments.list(card.id).some(comment => comment.body.startsWith('[自动提交]'))).toBe(true)
    // 主干不受影响：提交发生在工作树分支上。
    expect(gitLogCount(directory)).toBe(1)
    core.close()
  })

  it('does not auto-commit non-isolated executions unless the setting is enabled', async () => {
    const { core, adapter, project, directory } = gitRepoFixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Direct change' })

    // 默认关：非隔离执行不自动提交，改动留在工作区。
    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'dev-no-autocommit' })
    await core.workflow.waitForIdle()
    expect(adapter.cwds[0]).toBe(directory)
    expect(gitLogCount(directory)).toBe(1)
    expect(execSync('git status --porcelain', { cwd: directory, encoding: 'utf8' }).trim()).not.toBe('')

    // 打开开关：下一张卡的非隔离执行会自动提交。
    core.settings.update({ gitAutoCommitNonWorktree: true })
    const second = core.cards.create({ projectId: project.id, type: 'task', title: 'Second change' })
    await core.workflow.move(second.id, { toColumnKey: 'dev', requestId: 'dev-autocommit-on' })
    await core.workflow.waitForIdle()
    expect(gitLogCount(directory)).toBe(2)
    // 自动提交了 agent 的改动（implemented.txt），但 kanban 私有目录 .zephyr/ 保持未跟踪、不入提交。
    expect(execSync('git status --porcelain', { cwd: directory, encoding: 'utf8' }).trim()).toBe('?? .zephyr/')
    expect(execSync('git log --format=%s -1', { cwd: directory, encoding: 'utf8' }).trim()).toContain('Second change')
    core.close()
  })

  it('shares one worktree across tasks of the same feature when granularity is feature', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-granularity-'))
    directories.push(directory)
    execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: directory, stdio: 'ignore' })
    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    const adapter = new FakeAdapter()
    core.workflow.registerAdapter(adapter)
    const project = core.projects.create({ name: 'Repo', path: directory })
    core.knowledge.initialize(project.id)
    const feature = core.cards.create({ projectId: project.id, type: 'feature', title: 'Export suite' })
    // 子任务跟随父卡不能独立移动，通过 continue 触发执行（等价于功能卡调度/返工路径）
    const taskA = core.cards.create({ projectId: project.id, type: 'task', title: 'Task A', parentCardId: feature.id })
    const taskB = core.cards.create({ projectId: project.id, type: 'task', title: 'Task B', parentCardId: feature.id })
    core.settings.update({ gitSplitGranularity: 'feature' })

    core.workflow.continue(taskA.id, 'continue-a', { gitIsolation: 'worktree' })
    await core.workflow.waitForIdle()
    core.workflow.continue(taskB.id, 'continue-b', { gitIsolation: 'worktree' })
    await core.workflow.waitForIdle()

    // 分支意图落在功能卡上，两个任务共享同一工作树
    const featureCard = core.repository.getCard(feature.id)
    expect(featureCard?.gitBranch).toMatch(/^feat\/ZK-\d+/)
    expect(core.repository.getCard(taskA.id)?.gitBranch).toBeNull()
    expect(core.repository.getCard(taskB.id)?.gitBranch).toBeNull()
    expect(adapter.cwds[0]).toBe(featureCard?.worktreePath)
    expect(adapter.cwds[1]).toBe(featureCard?.worktreePath)
    core.close()
  })

  it('rebuilds the worktree when the directory was deleted externally but the branch survives', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-rebuild-'))
    directories.push(directory)
    execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: directory, stdio: 'ignore' })
    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    const adapter = new FakeAdapter()
    core.workflow.registerAdapter(adapter)
    const project = core.projects.create({ name: 'Repo', path: directory })
    core.knowledge.initialize(project.id)
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Rebuildable' })

    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'dev-first', gitIsolation: 'worktree' })
    await core.workflow.waitForIdle()
    const worktreePath = core.repository.getCard(card.id)?.worktreePath
    expect(worktreePath).not.toBeNull()

    // 外部删除工作树目录（分支仍在）→ 继续执行时自动重建，不再永久卡死
    execSync(`git worktree remove --force ${JSON.stringify(worktreePath!)}`, { cwd: directory, stdio: 'ignore' })
    core.workflow.continue(card.id, 'continue-after-delete')
    await core.workflow.waitForIdle()

    expect(adapter.cwds[1]).toBe(worktreePath)
    expect(existsSync(join(worktreePath!, '.git'))).toBe(true)
    core.close()
  })

  it('runs a multi-model review batch and only creates defect cards from the arbiter result', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-review-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:', { defaultAdapter: 'auditA' })
    const calls: string[] = []
    const reviewReport = (overview: string, title: string, sources: string[]): string =>
      `<<<PROJECT_REVIEW>>>${JSON.stringify({ overview, bugs: [{ title, body: '证据', acceptanceCriteria: '已验证', priority: 'high', sources }] })}<<<END_PROJECT_REVIEW>>>`

    class ReviewAdapter implements AgentAdapter {
      constructor(readonly type: string, private readonly summary: string) {}
      async run(_task: AgentTask, _cwd: string, _context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
        calls.push(this.type)
        onEvent({ type: 'session', sessionId: `${this.type}-session` })
        return {
          sessionId: `${this.type}-session`,
          completed: Promise.resolve({ summary: this.summary, exitCode: 0, inputTokens: 5, outputTokens: 5, tokenEstimated: false }),
        }
      }
      async resume(sessionId: string, task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler) {
        return await this.run(task, cwd, context, onEvent)
      }
      async stop(): Promise<void> {}
    }
    core.workflow.registerAdapter(new ReviewAdapter('auditA', reviewReport('A 概览', 'A 独有缺陷', ['auditA'])))
    core.workflow.registerAdapter(new ReviewAdapter('auditB', reviewReport('B 概览', 'B 独有缺陷', ['auditB'])))
    core.workflow.registerAdapter(new ReviewAdapter('arbiter', reviewReport('仲裁概览', '综合缺陷', ['auditA', 'auditB'])))

    const project = core.projects.create({ name: 'Review', path: directory })
    core.knowledge.initialize(project.id)
    const projectCard = core.repository.getBoard(project.id)!.cards.find(card => card.type === 'project')!

    core.workflow.reviewProject(project.id, 'review-batch', { adapterTypes: ['auditA', 'auditB'], arbiterAdapter: 'arbiter' })
    await core.workflow.waitForIdle()

    // 只有仲裁结果裂变缺陷卡，审计模型的独立结论不直接落卡
    const defects = core.repository.findCardsBySource(projectCard.id, 'bug')
    expect(defects.map(card => card.title)).toEqual(['综合缺陷'])
    expect(defects[0]?.tags).toEqual(expect.arrayContaining(['交叉审查', '共识×2 auditA+auditB']))
    expect(calls).toEqual(['auditA', 'auditB', 'arbiter'])

    const executions = core.workflow.executions(projectCard.id)
    expect(executions.filter(execution => execution.reviewRole === 'audit')).toHaveLength(2)
    expect(executions.filter(execution => execution.reviewRole === 'arbiter')).toHaveLength(1)
    expect(new Set(executions.map(execution => execution.reviewBatchId)).size).toBe(1)
    core.close()
  })

  it('does not attach cross-review or consensus tags on single-model review even if the model outputs sources', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-single-review-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const summary = `<<<PROJECT_REVIEW>>>${JSON.stringify({
      overview: '单模型概览',
      bugs: [{ title: '单模型缺陷', body: '证据', acceptanceCriteria: '已验证', priority: 'medium', sources: ['codex', 'kimi'] }],
    })}<<<END_PROJECT_REVIEW>>>`

    class SingleReviewAdapter implements AgentAdapter {
      readonly type = 'command-code'
      async run(_task: AgentTask, _cwd: string, _context: AgentContext, onEvent: AgentEventHandler): Promise<AgentSessionHandle> {
        onEvent({ type: 'session', sessionId: 'single-session' })
        return {
          sessionId: 'single-session',
          completed: Promise.resolve({ summary, exitCode: 0, inputTokens: 5, outputTokens: 5, tokenEstimated: false }),
        }
      }
      async resume(sessionId: string, task: AgentTask, cwd: string, context: AgentContext, onEvent: AgentEventHandler) {
        return await this.run(task, cwd, context, onEvent)
      }
      async stop(): Promise<void> {}
    }

    core.workflow.registerAdapter(new SingleReviewAdapter())
    const project = core.projects.create({ name: 'SingleReview', path: directory })
    core.knowledge.initialize(project.id)
    const projectCard = core.repository.getBoard(project.id)!.cards.find(card => card.type === 'project')!

    core.workflow.reviewProject(project.id, 'single-review', { adapterType: 'command-code' })
    await core.workflow.waitForIdle()

    const defects = core.repository.findCardsBySource(projectCard.id, 'bug')
    expect(defects).toHaveLength(1)
    expect(defects[0]?.tags).toEqual([])
    core.close()
  })

  it('approving a plain document review archives it without fanning out feature cards', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-doc-approve-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Docs', path: directory })
    core.knowledge.initialize(project.id)

    // 普通文档审阅（远程/导入入口，sourceCardId 为空）：批准只归档，不裂变功能卡
    const detail = core.documents.startReviewFromContent(project.id, 'readme.md', '# 发布说明\n\n## 安装\n\n## 使用\n')
    core.workflow.approve(detail.review.cardId, 'approve-plain-doc')
    expect(core.repository.findCardsBySource(detail.review.cardId, 'feature')).toHaveLength(0)
    expect(core.repository.getCard(detail.review.cardId)?.columnKey).toBe('done')

    // 需求转文档来源：批准后仍按章节裂变功能卡
    const requirement = core.cards.create({ projectId: project.id, type: 'requirement', title: '导出审计日志', body: '正文' })
    const converted = core.workflow.convertRequirementToDocument(requirement.id, 'convert-1')
    const convertedReview = core.repository.getDocumentReviewByCard(converted.reviewCard.id)!
    core.documents.refreshWithContent(convertedReview.id, '## F-01 导出接口\n- T-01 实现导出\n\n## F-02 权限校验\n')
    core.workflow.approve(converted.reviewCard.id, 'approve-requirement-doc')
    const features = core.repository.findCardsBySource(converted.reviewCard.id, 'feature')
    expect(features.length).toBeGreaterThan(0)
    core.close()
  })

  it('re-review does not recreate existing defects and revives done cards reported again', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-rereview-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:', { defaultAdapter: 'auditA' })
    const report = (title: string, sources: string[]) =>
      `<<<PROJECT_REVIEW>>>${JSON.stringify({ overview: '概览', bugs: [{ title, body: '证据', acceptanceCriteria: '已验证', priority: 'high', sources }] })}<<<END_PROJECT_REVIEW>>>`
    const makeAdapter = (type: string, summary: string) => ({
      type,
      async run(_t: any, _c: any, _ctx: any, onEvent: any) {
        onEvent({ type: 'session', sessionId: `${type}-s` })
        return { sessionId: `${type}-s`, completed: Promise.resolve({ summary, exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: false }) }
      },
      async resume(_s: any, t: any, c: any, ctx: any, e: any) { return await this.run(t, c, ctx, e) },
      async stop() {},
    }) as AgentAdapter
    core.workflow.registerAdapter(makeAdapter('auditA', report('认证绕过风险', ['auditA'])))
    core.workflow.registerAdapter(makeAdapter('auditB', report('认证绕过风险', ['auditB'])))
    core.workflow.registerAdapter(makeAdapter('arbiter', report('认证绕过风险（措辞微调）', ['auditA', 'auditB'])))

    const project = core.projects.create({ name: 'Re', path: directory })
    core.knowledge.initialize(project.id)
    const projectCard = core.repository.getBoard(project.id)!.cards.find(card => card.type === 'project')!

    // 首轮审查产出一张缺陷卡
    core.workflow.reviewProject(project.id, 'review-1', { adapterTypes: ['auditA', 'auditB'], arbiterAdapter: 'arbiter' })
    await core.workflow.waitForIdle()
    const firstBugs = core.repository.findCardsBySource(projectCard.id, 'bug')
    expect(firstBugs).toHaveLength(1)

    // 复审：措辞微调的同一缺陷 → 不新建、更新旧卡标签
    core.workflow.reviewProject(project.id, 'review-2', { adapterTypes: ['auditA', 'auditB'], arbiterAdapter: 'arbiter' })
    await core.workflow.waitForIdle()
    expect(core.repository.findCardsBySource(projectCard.id, 'bug')).toHaveLength(1)
    expect(firstBugs[0]?.reviewBatchId).not.toBeNull()

    // 把缺陷卡移到 done 后再被复审报告 → 复活回待开发
    core.repository.updateCardColumn(firstBugs[0]!.id, 'done', 0, this ? 0 : 0)
    core.workflow.reviewProject(project.id, 'review-3', { adapterTypes: ['auditA', 'auditB'], arbiterAdapter: 'arbiter' })
    await core.workflow.waitForIdle()
    const revived = core.repository.getCard(firstBugs[0]!.id)
    expect(revived?.columnKey).toBe('ready')
    expect(core.repository.listComments(firstBugs[0]!.id).some(c => c.body.includes('复现'))).toBe(true)
    core.close()
  })

  it('falls back to the single successful audit when the other model fails', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-review-degraded-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:', { defaultAdapter: 'ok' })
    const reviewReport = `<<<PROJECT_REVIEW>>>${JSON.stringify({ overview: '唯一概览', bugs: [{ title: '唯一缺陷', body: 'b', acceptanceCriteria: 'a', priority: 'low' }] })}<<<END_PROJECT_REVIEW>>>`

    core.workflow.registerAdapter({
      type: 'ok',
      async run(_task, _cwd, _context, onEvent) {
        onEvent({ type: 'session', sessionId: 'ok-session' })
        return { sessionId: 'ok-session', completed: Promise.resolve({ summary: reviewReport, exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: false }) }
      },
      async resume(_sessionId, task, cwd, context, onEvent) { return await this.run(task, cwd, context, onEvent) },
      async stop() {},
    })
    core.workflow.registerAdapter({
      type: 'broken',
      async run() { throw new Error('CLI 未安装') },
      async resume() { throw new Error('CLI 未安装') },
      async stop() {},
    })

    const project = core.projects.create({ name: 'Degraded', path: directory })
    core.knowledge.initialize(project.id)
    const projectCard = core.repository.getBoard(project.id)!.cards.find(card => card.type === 'project')!

    core.workflow.reviewProject(project.id, 'review-degraded', { adapterTypes: ['ok', 'broken'], arbiterAdapter: 'ok' })
    await core.workflow.waitForIdle()

    expect(core.repository.findCardsBySource(projectCard.id, 'bug').map(card => card.title)).toEqual(['唯一缺陷'])
    core.close()
  })

  it('merges the worktree branch into the dev branch and removes the worktree after acceptance', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-retention-'))
    directories.push(directory)
    execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: directory, stdio: 'ignore' })
    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    const adapter = new FakeAdapter()
    core.workflow.registerAdapter(adapter)
    core.settings.update({ worktreeRetention: 'merge-and-delete' })
    const project = core.projects.create({ name: 'Retention', path: directory })
    core.knowledge.initialize(project.id)
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Mergeable work' })

    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'dev-retention', gitIsolation: 'worktree' })
    await core.workflow.waitForIdle()
    const worktreePath = core.repository.getCard(task.id)!.worktreePath!
    const branch = core.repository.getCard(task.id)!.gitBranch!
    // 模拟 Agent 在工作树里产生提交
    writeFileSync(join(worktreePath, 'feature.txt'), 'done\n')
    execSync(`git -c user.email=test@example.com -c user.name=test add -A && git -c user.email=test@example.com -c user.name=test commit -m "feat: done"`, { cwd: worktreePath, stdio: 'ignore' })

    const acceptance = core.repository.findCardsBySource(task.id, 'acceptance')[0]!
    await recordTestTrial(core.workflow, acceptance.id)
    core.workflow.approve(acceptance.id, 'approve-retention')
    await core.workflow.waitForIdle()

    // 分支合入 main、工作树删除、卡片 Git 字段清空
    expect(execSync('git log --oneline main', { cwd: directory, encoding: 'utf8' })).toContain('feat: done')
    expect(existsSync(join(worktreePath, '.git'))).toBe(false)
    const updated = core.repository.getCard(task.id)
    expect(updated?.gitBranch).toBeNull()
    expect(updated?.worktreePath).toBeNull()
    expect(branch).toMatch(/^feat\/ZK-/)
    core.close()
  })

  it('keeps the worktree when retention is keep or the merge would conflict', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-retention-keep-'))
    directories.push(directory)
    execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
    writeFileSync(join(directory, 'shared.txt'), 'base\n')
    execSync('git add -A && git -c user.email=test@example.com -c user.name=test commit -m init', { cwd: directory, stdio: 'ignore' })
    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    core.workflow.registerAdapter(new FakeAdapter())
    core.settings.update({ worktreeRetention: 'merge-and-delete' })
    const project = core.projects.create({ name: 'Conflict', path: directory })
    core.knowledge.initialize(project.id)
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Conflicting work' })

    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'dev-conflict', gitIsolation: 'worktree' })
    await core.workflow.waitForIdle()
    const worktreePath = core.repository.getCard(task.id)!.worktreePath!
    // 两侧改同一文件 → 合并必冲突
    writeFileSync(join(worktreePath, 'shared.txt'), 'worktree change\n')
    execSync('git -c user.email=test@example.com -c user.name=test commit -am "worktree"', { cwd: worktreePath, stdio: 'ignore' })
    writeFileSync(join(directory, 'shared.txt'), 'main change\n')
    execSync('git -c user.email=test@example.com -c user.name=test commit -am "main"', { cwd: directory, stdio: 'ignore' })

    const acceptance = core.repository.findCardsBySource(task.id, 'acceptance')[0]!
    await recordTestTrial(core.workflow, acceptance.id)
    core.workflow.approve(acceptance.id, 'approve-conflict')
    await core.workflow.waitForIdle()

    // 冲突时保留现场：工作树仍在、卡片仍记录分支，并留下系统评论
    expect(existsSync(join(worktreePath, '.git'))).toBe(true)
    expect(core.repository.getCard(task.id)?.gitBranch).not.toBeNull()
    expect(core.repository.listComments(task.id).some(comment => comment.body.includes('合并冲突'))).toBe(true)
    core.close()
  })

  it('switching CLI on retry cancels queued retries of the failed adapter', async () => {
    const { core, adapter, project } = fixture()
    const alternate = new FakeAdapter('alternate')
    core.workflow.registerAdapter(alternate)
    const task = core.cards.create({ projectId: project.id, type: 'task', title: 'Quota exhausted' })
    adapter.exitCode = 2
    await core.workflow.move(task.id, { toColumnKey: 'dev', requestId: 'dev-quota' })
    await core.workflow.waitForIdle()
    expect(core.workflow.executions(task.id)[0]?.status).toBe('failed')

    // 换 CLI 重试：旧 CLI 的失败触发器被取消，新 CLI 接管执行
    adapter.exitCode = 0
    core.workflow.continue(task.id, 'retry-with-alternate', { adapterType: 'alternate' })
    await core.workflow.waitForIdle()

    const devTriggers = core.database.prepare(
      "SELECT adapter_type, status FROM triggers WHERE card_id = ? AND action = 'run_development'",
    ).all(task.id) as { adapter_type: string | null; status: string }[]
    expect(devTriggers).toEqual([{ adapter_type: 'fake', status: 'cancelled' }])
    expect(alternate.runs).toBe(1)
    expect(core.workflow.executions(task.id)[0]?.status).toBe('succeeded')
    core.close()
  })

  it('develops a confirmed chat feature on demand, or just its tasks if split before launch', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-chat-features-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    try {
      const adapter = new FakeAdapter()
      core.workflow.registerAdapter(adapter)
      const project = core.projects.create({ name: 'Chat', path: directory })
      core.knowledge.initialize(project.id)
      const session = core.requirementSessions.create(project.id, '讨论')
      const message = core.requirementSessions.addMessage(session.id, 'assistant', '1. 搜索\n2. 导出')
      const { revision } = core.workflow.featureSource(session.id, message.id)
      const { created } = core.workflow.createSessionFeatures(session.id, message.id, {
        projectId: project.id, revision,
        features: ['搜索', '导出'].map((title, i) => ({
          key: 'row' + i, title, priority: 'none', body: '实现' + title, acceptanceCriteria: '验证' + title,
        })),
      })
      const single = created[0]!, parent = created[1]!
      const child = core.cards.create({ projectId: project.id, parentCardId: parent.id, type: 'task', title: '处理 CSV' })
      expect(core.repository.listUnsettledTriggers()).toHaveLength(0)
      const move = (id: string) => core.workflow.move(id, { toColumnKey: 'dev', gitIsolation: 'none', requestId: 'launch-' + id })
      await move(single.id)
      await core.workflow.waitForIdle()
      expect(adapter.prompts[0]).toContain('实现搜索')
      expect(adapter.prompts[0]).toContain('验证搜索')
      expect(core.workflow.executions(single.id)[0]?.status).toBe('succeeded')
      await move(parent.id)
      await core.workflow.waitForIdle()
      expect(core.workflow.executions(child.id)[0]?.status).toBe('succeeded')
      expect(core.workflow.executions(parent.id)).toHaveLength(0)
      await move(single.id)
      await core.workflow.waitForIdle()
      expect(adapter.cwds).toEqual([directory, directory])
    } finally {
      core.close()
    }
  })

  it('batch-develops all feature tasks inside the feature worktree when the feature card moves to dev', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-feature-batch-'))
    directories.push(directory)
    execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: directory, stdio: 'ignore' })
    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    const adapter = new FakeAdapter()
    core.workflow.registerAdapter(adapter)
    core.settings.update({ gitSplitGranularity: 'feature' })
    const project = core.projects.create({ name: 'Batch', path: directory })
    core.knowledge.initialize(project.id)
    const feature = core.cards.create({ projectId: project.id, type: 'feature', title: 'Batch suite' })
    core.cards.create({ projectId: project.id, type: 'task', title: '子任务一', parentCardId: feature.id })
    core.cards.create({ projectId: project.id, type: 'task', title: '子任务二', parentCardId: feature.id })

    await core.workflow.move(feature.id, { toColumnKey: 'dev', requestId: 'feature-batch', gitIsolation: 'worktree' })
    await core.workflow.waitForIdle()

    // 功能卡持有分支与工作树；两个子任务在同一工作树中执行
    const featureCard = core.repository.getCard(feature.id)!
    expect(featureCard.gitBranch).toMatch(/^feat\/ZK-/)
    expect(featureCard.worktreePath).not.toBeNull()
    expect(adapter.runs).toBe(2)
    expect(adapter.cwds[0]).toBe(featureCard.worktreePath)
    expect(adapter.cwds[1]).toBe(featureCard.worktreePath)
    // 子任务只共享锚点，不各自建分支
    for (const sub of core.repository.listSubtasks(feature.id)) {
      expect(sub.gitBranch).toBeNull()
    }
    core.close()
  })

  it('rejects an invalid branch name before it reaches the card', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-badbranch-'))
    directories.push(directory)
    execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: directory, stdio: 'ignore' })
    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    const adapter = new FakeAdapter()
    core.workflow.registerAdapter(adapter)
    const project = core.projects.create({ name: 'Repo', path: directory })
    core.knowledge.initialize(project.id)
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Bad branch' })

    expect(() => core.workflow.continue(card.id, 'bad-branch', { gitIsolation: 'worktree', gitBranch: 'bad name!' })).toThrow('分支名不合法')
    expect(core.repository.getCard(card.id)?.gitBranch).toBeNull()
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

  it('does not let a plain move out of the review column skip the approval side effects', async () => {
    const { core, project } = fixture()
    const requirement = core.cards.create({ projectId: project.id, type: 'requirement', title: 'Audit export' })
    await core.workflow.move(requirement.id, { toColumnKey: 'review', requestId: 'to-review' })

    // 直连 transitions（write scope）也走 workflow.move：到不了 done，也不再触发拆卡
    await expect(core.workflow.move(requirement.id, { toColumnKey: 'done', requestId: 'sneak-done' }))
      .rejects.toThrow('Cannot move card from review to done')
    await expect(core.workflow.move(requirement.id, { toColumnKey: 'ready', requestId: 'sneak-ready' }))
      .rejects.toThrow('Cannot move card from review to ready')
    expect(core.repository.getCard(requirement.id)?.columnKey).toBe('review')
    expect(core.repository.findCardsBySource(requirement.id, 'task')).toHaveLength(0)

    // 审批动作仍然放行，并且照常拆卡
    core.workflow.approve(requirement.id, 'approve-requirement')
    await core.workflow.waitForIdle()
    expect(core.repository.getCard(requirement.id)?.columnKey).toBe('ready')
    expect(core.repository.findCardsBySource(requirement.id, 'task')).toHaveLength(1)
    core.close()
  })

  it('replays an acceptance approval for the same request id instead of duplicating side effects', async () => {
    const { core, project } = fixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Ship export', acceptanceCriteria: 'Tests pass' })
    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'dev-1' })
    await core.workflow.waitForIdle()
    const acceptance = core.repository.findCardsBySource(card.id, 'acceptance')[0]!
    expect(acceptance.columnKey).toBe('test')

    await recordTestTrial(core.workflow, acceptance.id)
    const first = core.workflow.approve(acceptance.id, 'approve-once')
    expect(first.replayed).toBe(false)
    const second = core.workflow.approve(acceptance.id, 'approve-once')

    // 同 requestId 重放：不再重复落评论与验收事件，且明确标记为回放
    expect(second.replayed).toBe(true)
    expect(core.repository.listComments(card.id).filter(comment => comment.body.startsWith('[验收通过]'))).toHaveLength(1)
    expect(core.repository.listCardChanges(card.id).filter(change => change.action === 'acceptance.passed')).toHaveLength(1)
    expect(core.repository.getCard(card.id)?.columnKey).toBe('release')
    core.close()
  })

  it('replays an acceptance rejection for the same request id instead of duplicating feedback', async () => {
    const { core, project } = fixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Ship export', acceptanceCriteria: 'Tests pass' })
    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'dev-1' })
    await core.workflow.waitForIdle()
    const acceptance = core.repository.findCardsBySource(card.id, 'acceptance')[0]!

    core.workflow.reject(acceptance.id, 'reject-once', '返工：导出列缺失', { resumeDevelopment: false })
    core.workflow.reject(acceptance.id, 'reject-once', '返工：导出列缺失', { resumeDevelopment: false })
    await core.workflow.waitForIdle()

    expect(core.repository.listComments(card.id).filter(comment => comment.body.startsWith('[验收驳回]'))).toHaveLength(1)
    expect(core.repository.listCardChanges(card.id).filter(change => change.action === 'acceptance.rejected')).toHaveLength(1)
    core.close()
  })

  it('releases only the cards that belong to no version container', async () => {
    const { core, project } = fixture()
    const loose = core.cards.create({ projectId: project.id, type: 'task', title: 'Loose release' })
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '1.4.0' })
    const member = core.cards.create({ projectId: project.id, type: 'task', title: 'Batched release', versionCardId: version.id })

    // 三张卡都在待发布列
    for (const id of [loose.id, member.id]) {
      core.repository.updateCardColumn(id, 'release', 10, 2_000)
    }

    const released = core.workflow.releaseProject(project.id, 'release-loose')
    expect(released.map(card => card.id)).toEqual([loose.id])
    expect(core.repository.getCard(version.id)?.columnKey).toBe('release')
    expect(core.repository.getCard(member.id)?.columnKey).toBe('release')
    core.close()
  })

  it('refuses to release or approve on a paused project', async () => {
    const { core, project } = fixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Paused release' })
    core.repository.updateCardColumn(card.id, 'release', 10, 2_000)
    core.projects.setStatus(project.id, 'paused')

    expect(() => core.workflow.releaseProject(project.id, 'paused-release')).toThrow('Project is not active')

    const acceptance = core.cards.create({ projectId: project.id, type: 'acceptance', title: '验收：暂停项目', columnKey: 'test' })
    expect(() => core.workflow.approve(acceptance.id, 'paused-approve')).toThrow('Project is not active')
    core.close()
  })

  it('cancels failed development triggers that would otherwise be auto-retried', async () => {
    // 不注册任何 adapter：开发触发器必然失败，且仍在重试配额内
    const core = createKanbanCore(':memory:', { defaultAdapter: 'missing' })
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-cancel-failed-'))
    directories.push(directory)
    const project = core.projects.create({ name: 'Retry', path: directory })
    core.knowledge.initialize(project.id)
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Failing task' })

    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'dev-fail' })
    await core.workflow.waitForIdle()
    const failed = core.repository.listOpenTriggersForCard(card.id)
    expect(failed).toHaveLength(1)
    expect(failed[0]?.status).toBe('failed')

    // 用户取消：failed 触发器也要一并终结，否则项目一空闲就会被 advanceQueue 自动重跑
    expect(core.workflow.cancelQueued(card.id)).toBe(1)
    expect(core.repository.listOpenTriggersForCard(card.id)).toHaveLength(0)
    expect(core.repository.getCard(card.id)?.columnKey).toBe('ready')
    core.close()
  })

  it('freezes the worktree base on the trigger and rejects a reused key with a different base', async () => {
    const { core, project } = fixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Base plumbing' })

    // 执行时的缺省基线就是从触发器解析的，因此基线必须随触发器冻结（排队/恢复后仍在）。
    core.workflow.continue(card.id, 'continue-base', { gitBase: 'release/2.0' })
    await core.workflow.waitForIdle()
    expect(core.repository.getTriggerByIdempotencyKey('continue-base')).toMatchObject({ gitBase: 'release/2.0' })

    // 同一幂等键换另一条基线必须冲突：否则排队中的执行会被静默换基线，diff 范围跟着变。
    expect(() => core.workflow.continue(card.id, 'continue-base', { gitBase: 'main' }))
      .toThrow('Trigger key was reused for another action')
    core.close()
  })

  it('cuts the worktree from the requested base rather than the project dev branch', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-gitbase-'))
    directories.push(directory)
    execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m init', { cwd: directory, stdio: 'ignore' })
    execSync('git branch baseline', { cwd: directory, stdio: 'ignore' })
    execSync('git -c user.email=test@example.com -c user.name=test commit --allow-empty -m on-main', { cwd: directory, stdio: 'ignore' })
    const baselineTip = execSync('git rev-parse baseline', { cwd: directory, encoding: 'utf8' }).trim()
    const mainTip = execSync('git rev-parse main', { cwd: directory, encoding: 'utf8' }).trim()
    expect(baselineTip).not.toBe(mainTip)

    const core = createKanbanCore(':memory:', { defaultAdapter: 'fake' })
    const adapter = new FakeAdapter()
    core.workflow.registerAdapter(adapter)
    const project = core.projects.create({ name: 'Repo', path: directory })
    core.knowledge.initialize(project.id)
    // 开发主分支设为 main：显式基线必须覆盖它，否则断言会看到 mainTip
    core.projects.setDevBranch(project.id, 'main')
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Based worktree' })

    await core.workflow.move(card.id, { toColumnKey: 'dev', requestId: 'dev-base', gitIsolation: 'worktree', gitBase: 'baseline' })
    await core.workflow.waitForIdle()

    const worktreePath = core.repository.getCard(card.id)!.worktreePath!
    expect(execSync('git rev-parse HEAD', { cwd: worktreePath, encoding: 'utf8' }).trim()).toBe(baselineTip)
    // 触发器同时冻结了这条基线，供后续恢复/重试使用
    const devTransition = core.repository.listTransitions(card.id).find(transition => transition.toColumnKey === 'dev')!
    expect(core.repository.getTriggerByIdempotencyKey(`transition:${devTransition.id}:run_development`))
      .toMatchObject({ gitBase: 'baseline' })
    core.close()
  })

  it('digests a memo into a summary and a one-time checklist', async () => {
    const { core, adapter, project } = fixture()
    const memo = core.cards.create({ projectId: project.id, type: 'memo', title: '导出脚本备忘', columnKey: 'backlog' })

    adapter.summaryOverride = '<<<MEMO_DIGEST>>>{"summary":"记录导出脚本的待办","format":"checklist","items":["补导出脚本","加参数校验"]}<<<END_MEMO_DIGEST>>>'
    core.workflow.digestMemo(memo.id, 'memo-1')
    await core.workflow.waitForIdle()

    expect(core.repository.getCard(memo.id)).toMatchObject({ memoAnalysis: '记录导出脚本的待办', memoFormat: 'checklist' })
    expect(core.cards.checklist(memo.id).map(item => item.title)).toEqual(['补导出脚本', '加参数校验'])

    // 再分析一轮：已有清单不再追加，避免重复条目
    adapter.summaryOverride = '<<<MEMO_DIGEST>>>{"summary":"记录导出脚本的待办（补充）","format":"checklist","items":["又一条"]}<<<END_MEMO_DIGEST>>>'
    core.workflow.digestMemo(memo.id, 'memo-2')
    await core.workflow.waitForIdle()
    expect(core.cards.checklist(memo.id)).toHaveLength(2)
    expect(core.repository.getCard(memo.id)?.memoAnalysis).toBe('记录导出脚本的待办（补充）')
    core.close()
  })

  it('digests a memo as plain text and rejects digests outside the backlog column', async () => {
    const { core, adapter, project } = fixture()
    adapter.summaryOverride = '<<<MEMO_DIGEST>>>{"summary":"只是一段想法","format":"text"}<<<END_MEMO_DIGEST>>>'
    const memo = core.cards.create({ projectId: project.id, type: 'memo', title: '想法', columnKey: 'backlog' })

    core.workflow.digestMemo(memo.id, 'memo-text')
    await core.workflow.waitForIdle()
    expect(core.repository.getCard(memo.id)).toMatchObject({ memoAnalysis: '只是一段想法', memoFormat: 'text' })
    expect(core.cards.checklist(memo.id)).toHaveLength(0)

    // 已在其它列的备忘不再重复分析（校验发生在执行内，触发器以失败收场）
    core.repository.updateCardColumn(memo.id, 'ready', 0, 3_000)
    core.workflow.digestMemo(memo.id, 'memo-outside')
    await core.workflow.waitForIdle()
    expect(core.repository.listOpenTriggersForCard(memo.id).some(trigger => trigger.lastError?.includes('backlog memo card')))
      .toBe(true)
    expect(core.repository.getCard(memo.id)?.memoAnalysis).toBe('只是一段想法')
    core.close()
  })

  it('reports missing cards, projects and executions through domain errors', async () => {
    const { core, project } = fixture()
    // 卡片不存在与卡片没有活跃执行都不是「成功」，分别给出可读的领域错误
    await expect(core.workflow.stop('missing-card')).rejects.toThrow('Card has no active execution')
    expect(() => core.workflow.executions('missing-card')).toThrow('Card not found')
    expect(() => core.workflow.projectExecutions('missing-project')).toThrow('Project not found')
    expect(() => core.workflow.reviewProject('missing-project')).toThrow('Project not found')
    expect(() => core.workflow.releaseProject('missing-project', 'release-missing')).toThrow('Project not found')

    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'No execution' })
    await expect(core.workflow.stop(card.id)).rejects.toThrow('Card has no active execution')

    // 非版本容器卡不能按版本发布
    expect(() => core.workflow.releaseVersion(card.id, 'release-card')).toThrow('只能发布版本容器卡')
    core.close()
  })

  it('refuses approvals and reviews that the card state does not allow', async () => {
    const { core, project } = fixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Not awaiting review' })
    expect(() => core.workflow.approve(card.id, 'approve-early')).toThrow('Card is not awaiting approval')
    expect(() => core.workflow.reject(card.id, 'reject-early', '意见')).toThrow('Card is not awaiting review')

    const requirement = core.cards.create({ projectId: project.id, type: 'requirement', title: 'Export' })
    await core.workflow.move(requirement.id, { toColumnKey: 'review', requestId: 'to-review' })
    expect(() => core.workflow.reject(requirement.id, 'reject-blank', '   ')).toThrow('Rejection feedback is required')

    // 暂停项目不得发起审查
    core.projects.setStatus(project.id, 'paused')
    expect(() => core.workflow.reviewProject(project.id, 'paused-review')).toThrow('Project is not active')
    core.close()
  })

  it('validates release targets of version containers', async () => {
    const { core, project } = fixture()
    const version = core.cards.create({ projectId: project.id, type: 'version', title: '1.0.0' })
    core.workflow.releaseVersion(version.id, 'release-version')
    expect(core.repository.getCard(version.id)?.columnKey).toBe('done')
    // 已发布的容器不能再发布一次
    expect(() => core.workflow.releaseVersion(version.id, 'release-version-again')).toThrow('该版本不在待发布列')
    core.close()
  })

  it('records a trace when a shipped card is sent back from done', async () => {
    const { core, project } = fixture()
    const card = core.cards.create({ projectId: project.id, type: 'task', title: 'Back to backlog' })
    core.repository.updateCardColumn(card.id, 'done', 10, 2_000)

    // done → 需求池 是回退而非新进展：必须留痕，否则统计与回溯看不出「曾上线又被打回」
    await core.workflow.move(card.id, { toColumnKey: 'backlog', requestId: 'done-back' })
    expect(core.repository.listComments(card.id).map(comment => comment.body))
      .toContain('[已上线回流] 卡片从「已上线」退回「需求池」。')

    // 同 requestId 重放不重复留痕
    await core.workflow.move(card.id, { toColumnKey: 'backlog', requestId: 'done-back' })
    expect(core.repository.listComments(card.id).filter(comment => comment.body.startsWith('[已上线回流]'))).toHaveLength(1)

    // 普通前进（ready → dev）不留这条痕
    const forward = core.cards.create({ projectId: project.id, type: 'task', title: 'Forward' })
    await core.workflow.move(forward.id, { toColumnKey: 'dev', requestId: 'forward-dev' })
    await core.workflow.waitForIdle()
    expect(core.repository.listComments(forward.id).some(comment => comment.body.startsWith('[已上线回流]'))).toBe(false)
    core.close()
  })

  it('restores an archived defect card before refreshing it when re-reported', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-rereview-archive-'))
    directories.push(directory)
    const core = createKanbanCore(':memory:', { defaultAdapter: 'auditA' })
    const report = (title: string) =>
      `<<<PROJECT_REVIEW>>>${JSON.stringify({ overview: '概览', bugs: [{ title, body: '证据', acceptanceCriteria: '已验证', priority: 'high', sources: ['auditA', 'auditB'] }] })}<<<END_PROJECT_REVIEW>>>`
    const makeAdapter = (type: string, summary: string) => ({
      type,
      async run(_t: any, _c: any, _ctx: any, onEvent: any) {
        onEvent({ type: 'session', sessionId: `${type}-s` })
        return { sessionId: `${type}-s`, completed: Promise.resolve({ summary, exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: false }) }
      },
      async resume(_s: any, t: any, c: any, ctx: any, e: any) { return await this.run(t, c, ctx, e) },
      async stop() {},
    }) as AgentAdapter
    core.workflow.registerAdapter(makeAdapter('auditA', report('缓存竞争')))
    core.workflow.registerAdapter(makeAdapter('auditB', report('缓存竞争')))
    core.workflow.registerAdapter(makeAdapter('arbiter', report('缓存竞争')))

    const project = core.projects.create({ name: 'Re', path: directory })
    core.knowledge.initialize(project.id)
    const projectCard = core.repository.getBoard(project.id)!.cards.find(card => card.type === 'project')!
    core.workflow.reviewProject(project.id, 'review-1', { adapterTypes: ['auditA', 'auditB'], arbiterAdapter: 'arbiter' })
    await core.workflow.waitForIdle()
    const bug = core.repository.findCardsBySource(projectCard.id, 'bug')[0]!
    core.cards.archive(bug.id)

    // 归档卡再被报告：必须先 restore 再刷新（update 拒绝归档卡），并留下复活评论
    core.workflow.reviewProject(project.id, 'review-2', { adapterTypes: ['auditA', 'auditB'], arbiterAdapter: 'arbiter' })
    await core.workflow.waitForIdle()
    expect(core.repository.getCard(bug.id)).toMatchObject({ archivedAt: null, body: '证据' })
    expect(core.repository.listComments(bug.id).some(comment => comment.body.includes('复活'))).toBe(true)
    core.close()
  })

  it('re-orchestrates an interrupted review batch instead of degrading it to one audit report', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zephyr-batch-recover-'))
    directories.push(directory)
    const databaseFile = join(directory, 'kanban.sqlite')
    const reviewReport = (overview: string, title: string): string =>
      `<<<PROJECT_REVIEW>>>${JSON.stringify({ overview, bugs: [{ title, body: '证据', acceptanceCriteria: '已验证', priority: 'high', sources: ['auditA', 'auditB'] }] })}<<<END_PROJECT_REVIEW>>>`

    // 第一次运行：两个 audit 挂起不返回，模拟「批次跑到一半服务重启」
    const first = createKanbanCore(databaseFile, { defaultAdapter: 'auditA' })
    for (const type of ['auditA', 'auditB', 'arbiter']) {
      first.workflow.registerAdapter(Object.assign(new BlockingAdapter(), { type }))
    }
    const project = first.projects.create({ name: 'Batch', path: directory })
    first.knowledge.initialize(project.id)
    const projectCard = first.repository.getBoard(project.id)!.cards.find(card => card.type === 'project')!
    first.workflow.reviewProject(project.id, 'batch-1', { adapterTypes: ['auditA', 'auditB'], arbiterAdapter: 'arbiter' })
    await eventually(() => first.workflow.executions(projectCard.id).filter(e => e.status === 'running').length === 2)
    const openBefore = first.workflow.executions(projectCard.id).filter(e => e.status === 'running')
    expect(new Set(openBefore.map(e => e.reviewBatchId)).size).toBe(1)
    first.close()

    // 重启：恢复不得把同批次的第二条 audit 当成「重复执行」丢掉，而是整批重新编排
    const second = createKanbanCore(databaseFile, { defaultAdapter: 'auditA' })
    const adapterFor = (type: string, summary: string) => ({
      type,
      async run(_t: any, _c: any, _ctx: any, onEvent: any) {
        onEvent({ type: 'session', sessionId: `${type}-s` })
        return { sessionId: `${type}-s`, completed: Promise.resolve({ summary, exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: false }) }
      },
      async resume(_s: any, t: any, c: any, ctx: any, e: any) { return await this.run(t, c, ctx, e) },
      async stop() {},
    }) as AgentAdapter
    second.workflow.registerAdapter(adapterFor('auditA', reviewReport('A 概览', 'A 独有缺陷')))
    second.workflow.registerAdapter(adapterFor('auditB', reviewReport('B 概览', 'B 独有缺陷')))
    second.workflow.registerAdapter(adapterFor('arbiter', reviewReport('仲裁概览', '综合缺陷')))
    second.workflow.recover()
    await second.workflow.waitForIdle()

    const after = second.workflow.executions(projectCard.id)
    // 重启前的两条 open 执行被告知中断，而不是留下一条「还在跑」的假状态
    for (const execution of openBefore) {
      expect(after.find(item => item.id === execution.id)).toMatchObject({ status: 'interrupted' })
    }
    // 新批次完整跑过 audit + arbiter，缺陷卡仍只来自仲裁结果
    const freshBatchIds = new Set(after.filter(item => item.status === 'succeeded').map(item => item.reviewBatchId))
    expect(freshBatchIds.size).toBe(1)
    expect(after.some(item => item.reviewRole === 'arbiter' && item.status === 'succeeded')).toBe(true)
    expect(second.repository.findCardsBySource(projectCard.id, 'bug').map(card => card.title)).toEqual(['综合缺陷'])
    second.close()
  })
})

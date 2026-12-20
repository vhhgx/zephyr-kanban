import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createKanbanCore, git, type AgentAdapter, type AgentTask } from '../src/index.js'

const cleanup: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
})

function fixture() {
  const path = mkdtempSync(join(tmpdir(), 'zephyr-board-test-'))
  const core = createKanbanCore(join(path, 'test.db'), { defaultAdapter: 'demo' })
  cleanup.push(() => {
    core.close()
    rmSync(path, { recursive: true, force: true })
  })
  const answers: Array<string | (() => Promise<string>)> = []
  const run = vi.fn(async (task: AgentTask, cwd: string) => {
    expect(task.permissionMode).toBe('read-only')
    const item = answers.shift()
    if (!item) throw new Error('unexpected call ' + cwd)
    const completed = Promise.resolve(typeof item === 'function' ? item() : item).then((summary) => ({
      summary,
      exitCode: 0,
      inputTokens: 17,
      outputTokens: 23,
      tokenEstimated: false,
    }))
    return { sessionId: 'one-shot', completed }
  })
  const adapter: AgentAdapter = { type: 'demo', permissionModes: ['read-only'], run, resume: vi.fn(), stop: vi.fn() }
  core.workflow.registerAdapter(adapter)
  function reviewBug() {
    const dir = join(path, 'example')
    git(path, 'init', '-b', 'main', dir)
    writeFileSync(join(dir, 'app.ts'), 'return value.trim()')
    git(dir, 'add', '.')
    git(dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-m', 'original')
    const project = core.projects.create({ name: 'Calculator', path: dir })
    const projectCard = core.projects.board(project.id).cards[0]!
    const card = core.cards.create(
      {
        projectId: project.id,
        sourceCardId: projectCard.id,
        type: 'bug',
        title: '未处理空值',
        body: 'app.ts line 1',
        acceptanceCriteria: '不应抛错',
      },
      'agent',
    )
    return { card, dir, project }
  }
  return { ...core, answers, run, path, reviewBug }
}

it('keeps global cards projectless without a project, then reassigns with audit and number collision protection', async () => {
  const { cards, projects, comments, repository, workflow, path } = fixture()
  const req = cards.create({ type: 'requirement', projectId: null, title: '孤立需求' })
  const memo = cards.create({ type: 'memo', projectId: null, title: '备忘', columnKey: 'backlog' })
  expect(projects.globalBoard().cards).toHaveLength(2)
  expect(projects.list()).toHaveLength(0)
  expect(projects.globalBoard().revision).toBe(2)
  expect(memo.cardNumber).not.toBe(req.cardNumber)
  comments.add(req.id, '保留')
  await workflow.move(req.id, { toColumnKey: 'ready', requestId: 'intake' })
  await expect(workflow.move(req.id, { toColumnKey: 'dev', requestId: 'dev' })).rejects.toThrow()
  expect(() => workflow.continue(req.id, 'no-project')).toThrow('指定项目')
  const project = projects.create({ path, name: 'Music' })
  expect(projects.board(project.id).cards).toHaveLength(1)
  expect(() => cards.assign(req.id, project.id, -1)).toThrow('已变更')
  const assigned = cards.assign(req.id, project.id, repository.getCard(req.id)!.updatedAt)
  expect(assigned.id).toBe(req.id)
  expect(assigned.cardNumber).not.toBe(1)
  expect(cards.assign(req.id, null, assigned.updatedAt).projectId).toBeNull()
  expect(repository.listCardChanges(req.id).filter((c) => c.action === 'card.assigned')).toHaveLength(2)
  expect(comments.list(req.id)[0]!.body).toBe('保留')
  expect(cards.restore(cards.archive(req.id).id).projectId).toBeNull()
})

it('analyzes an unassigned work goal, reviews it, creates actionable Todos and never launches coding or release', async () => {
  const { cards, workflow, answers, run, repository, projects, path } = fixture()
  const goal = cards.create({ projectId: null, type: 'requirement', title: '双十一营销活动', mode: 'work' })
  const action = (id: string, kind: 'draft' | 'split') =>
    workflow.boardAction(id, kind, repository.getCard(id)!.updatedAt)
  answers.push('<<<WORK_DOC>>>{"body":"- [ ] 预算","acceptanceCriteria":"预算已审批"}<<<END_WORK_DOC>>>')
  const draft = await action(goal.id, 'draft')
  expect(draft.card.columnKey).toBe('review')
  expect(run.mock.calls[0]![1]).not.toBe(path)
  expect(run.mock.calls[0]![0].instruction).toContain('双十一营销活动')
  expect(() => workflow.approve(goal.id, 'no')).toThrow()
  answers.push(
    '<<<TASKS_JSON>>>[{"title":"申请预算","checklist":["财务审批"]},{"title":"发布活动"}]<<<END_TASKS_JSON>>>',
  )
  const { todos } = await action(goal.id, 'split')
  expect(todos).toHaveLength(2)
  await expect(action(goal.id, 'split')).rejects.toThrow()
  await expect(workflow.move(goal.id, { requestId: 'early', toColumnKey: 'test' })).rejects.toThrow('先完成')
  expect(cards.checklist(todos![0]!.id)).toHaveLength(1)
  for (const todo of [...todos!, goal]) {
    expect(todo).toMatchObject({ projectId: null, mode: 'work' })
    for (const key of ['dev', 'test', 'release', 'done'] as const) {
      if (todo.id === goal.id && key === 'dev') continue
      const moved = await workflow.move(todo.id, { requestId: todo.id + key, toColumnKey: key })
      expect(moved.trigger).toBeNull()
    }
  }
  expect(run).toHaveBeenCalledTimes(2)
  expect(projects.globalBoard().cards.every((c) => c.columnKey === 'done')).toBe(true)
  expect(repository.listUnsettledTriggers()).toHaveLength(0)
})

it('rolls back malformed splits atomically and supports an explicit checklist without AI', async () => {
  const { cards, workflow, repository, projects, path, answers } = fixture()
  const p = projects.create({ name: '活动', path })
  const goal = cards.create({
    projectId: p.id,
    type: 'requirement',
    mode: 'work',
    title: '完成活动',
    body: '- [ ] 汇总数据\n- [ ] 复盘',
  })
  const { card } = await workflow.move(goal.id, { toColumnKey: 'review', requestId: 'manual' })
  answers.push('<<<TASKS_JSON>>>[{"title":"一"},{"title":""}]<<<END_TASKS_JSON>>>')
  await expect(workflow.boardAction(goal.id, 'split', card.updatedAt)).rejects.toThrow()
  expect(repository.findCardsBySource(goal.id)).toHaveLength(0)
  const { todos } = await workflow.boardAction(goal.id, 'checklist', card.updatedAt)
  expect(todos?.map((t) => t.title)).toEqual(['汇总数据', '复盘'])
  for (const key of ['dev', 'test', 'release'] as const) {
    await workflow.move(todos![0]!.id, { toColumnKey: key, requestId: key })
  }
  expect(workflow.releaseProject(p.id, 'dev-release')).toHaveLength(0)
  expect(repository.getCard(todos![0]!.id)?.columnKey).toBe('release')
})

const fixed =
  '<<<BUG_RECHECK>>>{"verdict":"fixed","reason":"保留空串","evidence":[{"file":"app.ts","line":1,"quote":"return value?.trim() ?? empty"}]}<<<END_BUG_RECHECK>>>'
it('checks a single review finding against uncommitted code, verifies evidence and sends only that bug to acceptance', async () => {
  const { reviewBug, workflow, repository, cards, answers, run, comments } = fixture()
  const { card, dir, project } = reviewBug()
  const other = cards.create({ projectId: project.id, type: 'bug', title: '另一个问题' })
  await expect(workflow.boardAction(other.id, 'recheck', other.updatedAt)).rejects.toThrow()
  writeFileSync(join(dir, 'app.ts'), 'return value?.trim() ?? empty')
  answers.push(fixed)
  const result = await workflow.boardAction(card.id, 'recheck', card.updatedAt)
  expect(result.card.columnKey).toBe('test')
  expect(run.mock.calls[0]![1]).toBe(dir)
  expect(run.mock.calls[0]![0].instruction).not.toContain(other.title)
  expect(repository.getCard(other.id)?.columnKey).toBe('ready')
  expect(repository.findCardsBySource(card.id, 'acceptance')).toHaveLength(1)
  expect(comments.list(card.id)[0]?.body).toContain('app.ts:1')
  expect(repository.listUnsettledTriggers()).toHaveLength(0)
})

it('keeps a bug pending on stale evidence, uncertain verdicts, concurrent edits and duplicate requests', async () => {
  const { reviewBug, workflow, answers, repository } = fixture()
  const { card, dir } = reviewBug()
  const run = () => workflow.boardAction(card.id, 'recheck', card.updatedAt)
  answers.push(
    fixed,
    '<<<BUG_RECHECK>>>{"verdict":"uncertain","reason":"待复现"}<<<END_BUG_RECHECK>>>',
    '<<<BUG_RECHECK>>>{"verdict":"open","reason":"仍会抛错"}<<<END_BUG_RECHECK>>>',
  )
  for (let i = 0; i < 3; i++) expect((await run()).card.columnKey).toBe('ready')
  const gate = Promise.withResolvers<string>()
  answers.push(() => gate.promise)
  const pending = run()
  await expect(run()).rejects.toThrow('执行')
  writeFileSync(join(dir, 'app.ts'), 'return value?.trim() ?? empty')
  gate.resolve(fixed)
  expect((await pending).card.columnKey).toBe('ready')
  expect(repository.findCardsBySource(card.id, 'acceptance')).toHaveLength(0)
})

it('reviews a stopped development bug in its own worktree and fails closed if that branch changes', async () => {
  const { reviewBug, cards, repository, workflow, answers, run } = fixture()
  const { card, dir } = reviewBug()
  cards.move(card.id, { toColumnKey: 'dev', requestId: 'direct' })
  const tree = join(dir, '..', 'fix-tree')
  git(dir, 'worktree', 'add', '-b', 'check-null', tree)
  repository.setCardGitBranch(card.id, 'check-null', Date.now())
  const bound = repository.setCardWorktreePath(card.id, tree, Date.now())
  git(tree, 'switch', '-c', 'unrelated')
  await expect(workflow.boardAction(card.id, 'recheck', bound.updatedAt)).rejects.toThrow('分支')
  expect(run).not.toHaveBeenCalled()
  git(tree, 'switch', 'check-null')
  writeFileSync(join(tree, 'app.ts'), 'return value?.trim() ?? empty')
  answers.push(fixed)
  const result = await workflow.boardAction(card.id, 'recheck', bound.updatedAt)
  expect(run.mock.calls[0]![1]).toBe(tree)
  expect(run.mock.calls[0]![0]).toMatchObject({
    selfCheck: 'light',
    permissionMode: 'read-only',
    boardAnalysis: 'recheck',
  })
  expect(result.card).toMatchObject({ columnKey: 'test', gitBranch: 'check-null', worktreePath: tree })
  const acceptance = repository.findCardsBySource(card.id, 'acceptance')
  expect(acceptance).toHaveLength(1)
  expect(acceptance[0]!.body).toContain('app.ts:1')
  expect(acceptance[0]!.body).toContain('check-null')
  expect(repository.listUnsettledTriggers()).toHaveLength(0)
})

it('rejects invalid evidence, late answers after a card edit and answers after cancellation', async () => {
  const { reviewBug, repository, workflow, answers, cards, comments } = fixture()
  const { card, dir } = reviewBug()
  writeFileSync(join(dir, 'app.ts'), 'return value?.trim() ?? empty')
  const check = () => workflow.boardAction(card.id, 'recheck', repository.getCard(card.id)!.updatedAt)
  answers.push(fixed.replace('app.ts', '../app.ts'))
  expect((await check()).card.columnKey).toBe('ready')
  expect(comments.list(card.id).at(-1)!.body).toContain('证据未通过')
  const a = Promise.withResolvers<string>()
  const b = Promise.withResolvers<string>()
  answers.push(
    () => a.promise,
    () => b.promise,
  )
  const pending = check()
  cards.update(card.id, { body: '必须同时覆盖数组' })
  a.resolve(fixed)
  await expect(pending).rejects.toThrow('卡片在处理期间已变化')
  const stopped = check()
  await Promise.resolve()
  await workflow.stop(card.id)
  b.resolve(fixed)
  await expect(stopped).rejects.toThrow('取消')
  expect(repository.getCard(card.id)?.columnKey).toBe('ready')
  expect(repository.findCardsBySource(card.id, 'acceptance')).toHaveLength(0)
  expect(repository.listOpenExecutions()).toHaveLength(0)
})

it('keeps branch ownership independent across two repositories in one project', () => {
  const { reviewBug, repository, system, cards, path } = fixture()
  const { card, project } = reviewBug()
  const dir = join(path, 'backend')
  git(path, 'init', '-b', 'main', dir)
  system.configure(project.id, 'saveRepo', { name: 'Backend', path: dir })
  const secondary = system.modules(project.id).find((m) => m.path === dir)!
  const other = cards.create({ projectId: project.id, type: 'task', title: 'Backend', repoScope: [secondary.id] })
  for (const item of [card, other]) repository.setCardGitBranch(item.id, 'fix', Date.now())
  expect(repository.clearCardGitByBranch(project.id, 'fix', Date.now(), secondary.repoId)).toBe(1)
  expect(repository.getCard(card.id)?.gitBranch).toBe('fix')
  expect(repository.getCard(other.id)?.gitBranch).toBeNull()
  expect(repository.clearCardGitByBranch(project.id, 'fix', Date.now())).toBe(1)
})

it('allows reassignment after failed read-only analysis but rejects a transfer during processing', async () => {
  const { cards, projects, path, workflow, answers, run, repository } = fixture()
  const project = projects.create({ name: '策划', path })
  const goal = cards.create({ projectId: null, type: 'requirement', title: '活动预算', mode: 'work' })
  await expect(workflow.move(goal.id, { requestId: 'empty', toColumnKey: 'review' })).rejects.toThrow('工作文档')
  const response = Promise.withResolvers<string>()
  answers.push(() => response.promise)
  const pending = workflow.boardAction(goal.id, 'draft', goal.updatedAt)
  expect(run.mock.calls[0]?.[0]).toMatchObject({ boardAnalysis: 'work', selfCheck: 'none' })
  expect(() => cards.assign(goal.id, project.id, goal.updatedAt)).toThrow('未进入执行')
  response.resolve('invalid')
  await expect(pending).rejects.toThrow('WORK_DOC')
  const assigned = cards.assign(goal.id, project.id, goal.updatedAt)
  expect(assigned.projectId).toBe(project.id)
  expect(assigned.updatedAt).toBeGreaterThan(goal.updatedAt)
  expect(repository.listExecutions(goal.id)[0]?.status).toBe('failed')
  expect(() => cards.assign(goal.id, null, goal.updatedAt)).toThrow('已变更')
})

it('keeps a module from intake through document review, feature and child task', () => {
  const { reviewBug, repository, system, workflow, cards, path } = fixture()
  const { project } = reviewBug()
  const dir = join(path, 'backend')
  git(path, 'init', '-b', 'backend', dir)
  system.configure(project.id, 'saveRepo', { name: 'Backend', path: dir })
  const backend = system.modules(project.id).find((m) => m.path === dir)!
  const input = {
    projectId: project.id,
    type: 'requirement' as const,
    title: '新接口',
    body: '## 读取信息\n- T-1: 校验参数',
  }
  const requirement = cards.create({ ...input, repoScope: [backend.id] })
  const { reviewCard } = workflow.convertRequirementToDocument(requirement.id, 'review')
  workflow.approve(reviewCard.id, 'approve')
  const feature = repository.findCardsBySource(reviewCard.id, 'feature')[0]!
  const task = repository.listSubtasks(feature.id)[0]!
  for (const card of [reviewCard, feature, task]) {
    expect(card.repoScope).toEqual([backend.id])
    expect(repository.projectForCard(card).path).toBe(dir)
  }
  const both = system.modules(project.id).map((m) => m.id)
  const cross = cards.create({ ...input, repoScope: both })
  const document = workflow.convertRequirementToDocument(cross.id, 'cross').reviewCard
  workflow.approve(document.id, 'approve-cross')
  const parent = repository.findCardsBySource(document.id, 'feature')[0]!
  expect(parent.repoScope).toEqual(both)
  expect(repository.listSubtasks(parent.id)).toHaveLength(0)
})

it('uses only the selected repository and detects edits of equal length during recheck', async () => {
  const { reviewBug, cards, repository, workflow, system, path, answers, run } = fixture()
  const { card, project } = reviewBug()
  const dir = join(path, 'api')
  git(path, 'init', '-b', 'api', dir)
  git(dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'initial')
  system.configure(project.id, 'saveRepo', { name: 'API', path: dir })
  const api = system.modules(project.id).find((m) => m.path === dir)!
  const bug = cards.update(card.id, { repoScope: [api.id] })
  const inspect = () => workflow.boardAction(bug.id, 'recheck', bug.updatedAt)
  writeFileSync(join(dir, 'app.ts'), 'return value?.trim() ?? other')
  const gate = Promise.withResolvers<string>()
  answers.push(() => gate.promise, fixed)
  const pending = inspect()
  expect(run.mock.calls[0]?.[1]).toBe(dir)
  writeFileSync(join(dir, 'app.ts'), 'return value?.trim() ?? empty')
  gate.resolve(fixed)
  expect((await pending).card.columnKey).toBe('ready')
  expect((await inspect()).card.columnKey).toBe('test')
  expect(repository.findCardsBySource(bug.id, 'acceptance')[0]?.repoScope).toEqual([api.id])
})

it('disallows auto permission for a recheck and does not silently choose another adapter', async () => {
  const { reviewBug, workflow, run } = fixture()
  const { card } = reviewBug()
  workflow.registerAdapter({ type: 'kimi', permissionModes: ['auto'], run, resume: vi.fn(), stop: vi.fn() })
  expect(workflow.adapterConfigurations()).toMatchObject([
    { type: 'demo', supportsBoardAnalysis: true },
    { type: 'kimi', supportsBoardAnalysis: false },
  ])
  await expect(workflow.boardAction(card.id, 'recheck', card.updatedAt, 'kimi')).rejects.toThrow('只读')
  expect(run).not.toHaveBeenCalled()
})

it('requires verified evidence to close an old write blocker and leaves real questions pending', async () => {
  const { reviewBug, workflow, cards, answers, repository } = fixture()
  const { card, dir } = reviewBug()
  const dev = cards.move(card.id, { toColumnKey: 'dev', requestId: 'dev' }).card
  const store = workflow.collaboration.store
  store.put(card.id, { phase: 'awaiting_answer', since: 1, question: '要支持哪些平台？' })
  expect(workflow.canRecheckBlocked(dev)).toBe(false)
  store.put(card.id, { phase: 'awaiting_answer', since: 2, question: 'apply_patch approval request failed' })
  const issue = { question: 'apply_patch approval request failed', options: [] }
  store.record(card.id, 'QUESTION', { ...issue, kind: 'requirement' })
  expect(workflow.canRecheckBlocked(dev)).toBe(false)
  store.record(card.id, 'QUESTION', { ...issue, kind: 'implementation' })
  const check = () => workflow.boardAction(card.id, 'recheck', repository.getCard(card.id)!.updatedAt)
  answers.push(fixed, fixed)
  expect((await check()).card.columnKey).toBe('dev')
  expect(store.state(card.id)?.phase).toBe('awaiting_answer')
  writeFileSync(join(dir, 'app.ts'), 'return value?.trim() ?? empty')
  expect((await check()).card.columnKey).toBe('test')
  expect(store.state(card.id)).toBeFalsy()
  expect(repository.listPendingAnswers()).toEqual([])
  expect(repository.findCardsBySource(card.id, 'acceptance')).toHaveLength(1)
})

it('rechecks a blocked finding only when a later conversation actually changes code', async () => {
  const { reviewBug, workflow, cards, repository } = fixture()
  const { card } = reviewBug()
  cards.move(card.id, { toColumnKey: 'dev', requestId: 'dev' })
  const store = workflow.collaboration.store
  store.put(card.id, { phase: 'blocked', since: 1, reason: 'write_permission' })
  const modes: string[] = []
  let edit = false
  const run: AgentAdapter['run'] = async (task, cwd) => {
    modes.push(task.permissionMode ?? '')
    if (edit && !task.boardAnalysis) writeFileSync(join(cwd, 'app.ts'), 'return value?.trim() ?? empty')
    return { sessionId: 's', completed: Promise.resolve({
      summary: task.boardAnalysis ? fixed : 'done', exitCode: 0, inputTokens: 1, outputTokens: 1, tokenEstimated: false,
    }) }
  }
  workflow.registerAdapter({ type: 'writer', permissionModes: ['read-only','workspace-write'], defaultPermissionMode: 'workspace-write',
    run, resume: (_id, ...args) => run(...args), stop: vi.fn() })
  const chat = async () => {
    workflow.continue(card.id, edit ? 'edit' : 'chat', { adapterType: 'writer', permissionMode: 'workspace-write' })
    await workflow.waitForIdle()
  }
  await chat()
  expect(store.state(card.id)?.phase).toBe('blocked')
  edit = true
  await chat()
  expect(modes).toEqual(['workspace-write', 'workspace-write', 'read-only'])
  expect(repository.getCard(card.id)?.columnKey).toBe('test')
  expect(repository.findCardsBySource(card.id, 'acceptance')).toHaveLength(1)
})

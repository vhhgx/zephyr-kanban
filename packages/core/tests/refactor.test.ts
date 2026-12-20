import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, it, expect, vi } from 'vitest'
import { createKanbanCore, git } from '../src/index.js'
import { integrationAction } from '../src/application/integration.js'
import {
  refactorAcceptance,
  refactorGate,
  refactorFindings,
  refactorAction,
  refactorCodemod,
  refactorVerify,
  conventionReview,
} from '../src/application/refactor.js'
import { inventoryMapping } from '../src/domain/system.js'
import type { Epic } from '../src/application/refactor-model.js'

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((f) => f()))
function setup() {
  const path = mkdtempSync(join(tmpdir(), 'zk-refactor-test-'))
  const core = createKanbanCore(':memory:')
  cleanup.push(() => {
    core.close()
    rmSync(path, { recursive: true, force: true })
  })
  const write = (name: string, data: string) => writeFileSync(join(path, name), data)
  const read = (name: string) => readFileSync(join(path, name), 'utf8')
  git(path, 'init', '-b', 'main')
  git(path, 'config', 'user.email', 'test@example.com')
  git(path, 'config', 'user.name', 'Tester')
  write('page.ts', "export const title = 'oldService'\n")
  write('page.spec.ts', "export const title = 'test'\n")
  write('AGENTS.md', '保留已有指令')
  git(path, 'add', '.')
  git(path, 'commit', '-m', 'baseline')
  const project = core.projects.create({ name: 'examples', path })
  const mod = core.system.modules(project.id)[0]!
  const run = async (action: string, input: Record<string, unknown> = {}): Promise<any> =>
    refactorAction(core, project.id, action, { moduleId: mod.id, ...input })
  const profile = async (fail = false) => {
    const stack = (await integrationAction(core, project.id, 'detect', { moduleId: mod.id })) as any
    stack.verify = {
      L1: [['node', '-e', 'process.exit(0)']],
      L2: [['node', '-e', fail ? 'process.exit(1)' : 'process.exit(0)']],
      L3: [],
    }
    const trial = (await integrationAction(core, project.id, 'trial', { moduleId: mod.id, profile: stack })) as any
    await integrationAction(core, project.id, 'adopt', { moduleId: mod.id, fingerprint: trial.fingerprint })
  }
  const begin = async (test = 'page.spec.ts') => {
    const epic: Epic = await run('start', {
      title: '迁移列表页',
      design: '旧接口改为新接口，展示不变',
      roles: ['admin', 'reader'],
      targets: [{ moduleId: mod.id, scope: ['page.ts'], lock: 'freeze', legacy: 'oldService' }],
      inventory: [
        { id: 'ORD-01', moduleId: mod.id, menu: '订单', action: '查询', page: 'page.ts', tests: test ? [test] : [] },
      ],
    })
    const approve = { epicId: epic.id, revision: epic.revision, confirmInventory: true, confirmDesign: true }
    const accepted: Epic = await run('approve', approve)
    const task = core.repository.getCard(accepted.batches.find((b) => b.kind === 'sample')!.tasks[0]!)!
    return { epic: accepted, approve, task, freeze: () => run('freeze', { epicId: epic.id, confirmCoverage: true }) }
  }
  return { core, path, mod, run, profile, write, read, begin, project }
}
it('proposes rules without writing until approved, preserves tools and ratchets after merge', async () => {
  const { core, run, path, write, read, project } = setup()
  const policy = {
    indent: 2,
    quote: 'single',
    semi: false,
    rules: [{ title: '统一请求', example: 'page.ts', level: 'hard', forbidden: 'unsafeRequest' }],
  }
  const trial = await run('conventions.trial', { policy })
  const card = await run('conventions.propose', { policy, revision: trial.revision })
  expect(card.reviewKind).toBe('knowledge_change')
  expect(existsSync(join(path, '.zephyr/conventions/rules.md'))).toBe(false)
  expect(conventionReview(core, card, true)).toBe(true)
  expect(read('AGENTS.md')).toContain('保留已有指令')
  const item = core.cards.create({ projectId: project.id, type: 'task', title: 'copy' })
  write('page.ts', "const name = 'unsafeRequest'\n")
  expect(refactorGate(core, item, 'verify', path)).toContain('违规增加')
  write('page.ts', "const name = 'allowed'\n")
  expect(refactorGate(core, item, 'merged', path)).toBeNull()
  write('CLAUDE.md', '手动编辑')
  await expect(run('conventions.trial', { policy })).rejects.toThrow('手工修改')
})
it('blocks stale proposals and refuses symlinked output', async () => {
  const { core, run, path, write } = setup()
  const policy = { indent: 2, quote: 'single', semi: false, rules: [] }
  const trial = await run('conventions.trial', { policy })
  const card = await run('conventions.propose', { policy, revision: trial.revision })
  write('page.ts', 'updated')
  expect(() => conventionReview(core, card, true)).toThrow('源码')
  expect(conventionReview(core, card, false)).toBe(true)
  symlinkSync(join(path, 'page.ts'), join(path, 'CLAUDE.md'))
  await expect(run('conventions.trial', { policy })).rejects.toThrow('软链接')
})
it('requires explicit design approval, role baselines, scope, coverage and a passing profile', async () => {
  const { begin, run, core } = setup()
  const { epic, approve, task, freeze } = await begin('')
  expect(core.repository.getCard(epic.id)?.columnKey).toBe('ready')
  await expect(run('approve', approve)).rejects.toThrow('已经审批')
  await expect(freeze()).rejects.toThrow('映射率')
  expect(refactorGate(core, task, 'schedule')).toContain('冻结')
  expect(refactorAcceptance(core, task)).toBeNull()
  expect(refactorAcceptance(core, core.repository.getCard(task.sourceCardId!)!)).toContain('ORD-01')
})
it('freezes by hash and actual diff, enforces migration scope and locks, blocks cleanup until zero references', async () => {
  const { begin, core, profile, path, write, project } = setup()
  const { task, epic, freeze } = await begin()
  await expect(freeze()).rejects.toThrow('试运行')
  await profile()
  await freeze()
  expect(refactorGate(core, task, 'schedule')).toBeNull()
  const unrelated = core.cards.create({ projectId: project.id, type: 'task', title: 'other' })
  expect(refactorGate(core, unrelated, 'schedule', path, ['page.ts'])).toContain('锁定')
  expect(refactorGate(core, unrelated, 'schedule', path, ['other.ts'])).toBeNull()
  expect(await refactorVerify(core, task, path, ['other.ts'])).toContain('超出')
  expect(await refactorVerify(core, task, path, ['page.spec.ts'])).toContain('冻结测试')
  write('page.spec.ts', 'changed')
  expect(refactorGate(core, task, 'verify', path, ['page.ts'])).toContain('冻结测试')
  write('page.spec.ts', "export const title = 'test'\n")
  expect(refactorGate(core, task, 'merged', path)).toBeNull()
  expect(refactorGate(core, unrelated, 'schedule', path, ['page.ts'])).toBeNull()
  const cleanup = core.repository.getCard(epic.batches.find((b) => b.kind === 'cleanup')!.tasks[0]!)!
  expect(refactorGate(core, cleanup, 'schedule')).toContain('引用数')
  write('page.ts', 'newService')
  expect(refactorGate(core, cleanup, 'schedule')).toBeNull()
})
it('stores a tested codemod in isolation then applies it only to matching input', async () => {
  const { begin, core, profile, path, read, run } = setup()
  const { task, epic, freeze } = await begin()
  await profile()
  await freeze()
  await run('codemod', {
    epicId: epic.id,
    taskId: task.id,
    before: 'oldService',
    after: 'newService',
    files: ['page.ts'],
  })
  expect(read('page.ts')).toContain('oldService')
  expect(refactorCodemod(core, task, path)).toEqual(['page.ts'])
  expect(read('page.ts')).toContain('newService')
  expect(() => refactorCodemod(core, task, path)).toThrow('重新试运行')
})
it('deduplicates findings without dispatch and expects the locked test to change with the fix', async () => {
  const { begin, core, run, path } = setup()
  const { task } = await begin()
  const item = {
    file: 'page.ts',
    line: 1,
    symbol: 'title',
    issue: '页面空白',
    condition: '未登录',
    current: '空白',
    expected: '提示登录',
    tests: ['page.spec.ts'],
    severity: 'data',
  }
  refactorFindings(core, task, [item], 'exec')
  refactorFindings(core, task, [item], 'other')
  const state = await run('state')
  expect(state.epics[0].problems).toHaveLength(1)
  const bug = core.repository.getCard(state.epics[0].problems[0].cardId)!
  expect(bug).toMatchObject({ type: 'bug', priority: 'high', columnKey: 'ready' })
  expect(core.repository.listComments(bug.id)[0]?.body).toContain('再次发现')
  expect(refactorGate(core, bug, 'verify', path, ['page.ts'])).toContain('锁定测试')
})

it('routes an approved mechanical migration through the workflow with no model call', async () => {
  const { begin, core, profile, read, run } = setup()
  const { task, epic, freeze } = await begin()
  await profile()
  await freeze()
  await run('codemod', {
    epicId: epic.id,
    taskId: task.id,
    before: 'oldService',
    after: 'newService',
    files: ['page.ts'],
  })
  await run('launch', { epicId: epic.id, feature: task.sourceCardId })
  await core.workflow.waitForIdle()
  const engine = core.workflow.collaboration
  if (engine.store.state(task.id)?.phase === 'awaiting_approval') {
    engine.act(task.id, 'approve')
    await core.workflow.waitForIdle()
  }
  expect(
    engine.store.state(task.id),
    JSON.stringify(core.repository.findCardsBySource(task.id, 'bug').map((c) => c.body)),
  ).toMatchObject({ phase: 'merged' })
  expect(read('page.ts')).toContain('newService')
  expect((await run('state')).epics[0].merged).toContain(task.id)
})

it('keeps suggested replacements read-only and checks the approved file list', async () => {
  const { core, begin, run, read } = setup()
  const { task, epic } = await begin()
  const change = { before: 'oldService', after: 'newService', files: ['page.ts'] }
  const result = {
    summary: JSON.stringify(change),
    exitCode: 0,
    executionId: 'suggestion',
    sessionId: null,
    readFiles: 1,
    inputTokens: 1,
    outputTokens: 1,
    estimated: false,
  }
  const worker = vi
    .spyOn(core.workflow, 'launchWorker')
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce({ ...result, summary: JSON.stringify({ ...change, files: ['page.spec.ts'] }) })
  const input = { epicId: epic.id, taskId: task.id }
  expect(await run('suggestCodemod', input)).toEqual(change)
  expect(worker.mock.calls[0]?.[3].readOnly).toBe(true)
  await expect(run('suggestCodemod', input)).rejects.toThrow('建议超出卡片范围')
  expect(read('page.ts')).toContain('oldService')
})

it('distinguishes mapped automated tests, manual-only checks and missing evidence', () => {
  expect(inventoryMapping([
    { tests: ['order.spec.ts'], manual: '查看结果' },
    { tests: [], manual: '对比账单' },
    { tests: [' '], manual: '' },
  ])).toEqual({ automated: 1, manualOnly: 1, missing: 1, percent: 66 })
})

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createKanbanCore, migrateDatabase, type AgentTask, type MemoDraft } from '../src/index.js'

const cleanup: Array<() => void> = []
afterEach(() => { for (const fn of cleanup.splice(0)) fn() })
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'zephyr-memos-'))
  const core = createKanbanCore(join(dir, 'db'), { now: () => 1000, defaultAdapter: 'demo' })
  cleanup.push(() => { core.close(); rmSync(dir, { recursive: true, force: true }) })
  return { core, dir, ...core }
}
const draft: MemoDraft = {
  projectId: null, title: '旅行', body: '带上雨伞', pinned: false,
  checklist: [{ title: '买票', completed: true }, { title: '查天气', completed: false }],
}

it('stores notes independently of board mode, numbering and activity, and rejects stale writes even in the same millisecond', () => {
  const { memos, projects, cards, dir } = fixture()
  const project = projects.create({ name: 'Books', path: join(dir, 'p') })
  const first = cards.create({ projectId: project.id, type: 'requirement', title: '第一条' })
  const note = memos.create(draft, 'req-1')
  expect(memos.create(draft, 'req-1')).toEqual(note)
  expect(memos.recent().map(m => m.id)).toEqual([note.id])
  const updated = memos.update(note.id, note.version, { ...draft, projectId: project.id, pinned: true })
  expect(updated.version).toBe(2)
  expect(() => memos.update(note.id, 1, draft)).toThrow('已在别处更新')
  expect(() => memos.archive(note.id, 1, true)).toThrow('已在别处更新')
  expect(projects.globalBoard().cards.some(c => c.type === 'memo')).toBe(false)
  expect(memos.list()).toEqual([updated])
  const archived = memos.archive(note.id, 2, true)
  expect(memos.recent()).toEqual([])
  expect(() => memos.convert(note.id, archived.version, 'development')).toThrow('已归档')
  const restored = memos.archive(note.id, archived.version, false)
  const converted = memos.convert(note.id, restored.version, 'development')
  expect(memos.convert(note.id, restored.version, 'development')).toEqual(converted)
  expect(converted.convertedCard).toMatchObject({ cardNumber: first.cardNumber + 1, projectId: project.id })
  const id = converted.convertedCard!.id
  expect(memos.source(id)?.id).toBe(note.id)
  expect(cards.checklist(id)).toMatchObject(draft.checklist)
  memos.update(note.id, converted.version, { ...draft, title: '更新', checklist: [] })
  expect(cards.checklist(id)).toHaveLength(2)
  expect(projects.board(project.id).cards.find(c => c.id === id)?.title).toBe('旅行')
})

it('creates unassigned work goals and rolls back failed checklist copies', () => {
  const { cards, projects, memos } = fixture()
  const memo = memos.create({ ...draft, title: '' }, '1')
  vi.spyOn(cards, 'addChecklistItem').mockImplementationOnce(() => { throw new Error('interrupted') })
  expect(() => memos.convert(memo.id, 1, 'work')).toThrow('interrupted')
  expect(projects.globalBoard().cards).toHaveLength(0)
  expect(memos.get(memo.id).convertedCard).toBeNull()
  memos.convert(memo.id, 1, 'work')
  expect(projects.globalBoard().cards).toMatchObject([{ title: draft.body, projectId: null, mode: 'work', columnKey: 'backlog' }])
})

it('imports legacy memos, keeping archives, old IDs, summaries, checklist and comments through repeated migrations', () => {
  const { cards, memos, projects, comments, repository, database } = fixture()
  const card = cards.create({ projectId: null, title: 'one', type: 'memo', columnKey: 'backlog' })
  cards.applyMemoDigest(card.id, '总结', 'checklist', ['已完成'])
  cards.updateChecklistItem(card.id, cards.checklist(card.id)[0]!.id, { completed: true })
  comments.add(card.id, '旧记录')
  const archived = cards.archive(cards.create({ projectId: null, title: 'two', type: 'memo', columnKey: 'backlog' }).id)
  database.exec('DROP TABLE memos; DELETE FROM schema_migrations WHERE version=39')
  migrateDatabase(database)
  expect(memos.get(card.id)).toMatchObject({ title: 'one', checklist: [{ title: '已完成', completed: true }], analysis: '总结', legacyCardId: card.id })
  expect(memos.get(archived.id).archivedAt).toBe(archived.archivedAt)
  memos.update(card.id, 1, draft)
  migrateDatabase(database)
  expect(memos.get(card.id).title).toBe(draft.title)
  expect(memos.list()).toHaveLength(2)
  expect(projects.globalBoard().cards).toEqual([])
  expect(repository.listArchivedCards()).toEqual([])
  expect(comments.list(card.id)[0]?.body).toBe('旧记录')
  expect(repository.getCard(card.id)?.title).toBe('one')
})

it('validates content limits, empty text, request IDs and projects', () => {
  const { memos } = fixture()
  expect(() => memos.create({ ...draft, title: '', body: '  ', checklist: [] }, 'a')).toThrow('请先填写')
  expect(() => memos.create({ ...draft, body: 'm'.repeat(65537) }, 'a')).toThrow('65536')
  expect(() => memos.create(draft, '')).toThrow('请求编号')
  expect(() => memos.create({ ...draft, projectId: 'missing' }, 'a')).toThrow('项目')
  expect(() => memos.create({ ...draft, checklist: [{ title: '', completed: false }] }, 'a')).toThrow('清单')
  expect(memos.list()).toEqual([])
})

it('only organizes notes on explicit request, without taking over a session, replacing items or overwriting concurrent edits', async () => {
  const { workflow, projects, memos } = fixture()
  const note = memos.create({ ...draft, checklist: [] }, 'req')
  const output = '<<<MEMO_DIGEST>>>{"summary":"摘要","format":"checklist","items":["收拾行李"]}<<<END_MEMO_DIGEST>>>'
  const run = vi.fn(async (task: AgentTask, cwd: string) => {
    expect(task).toMatchObject({ boardAnalysis: 'memo', permissionMode: 'read-only', selfCheck: 'none' })
    expect(existsSync(cwd)).toBe(true)
    return { sessionId: 'digest', completed: Promise.resolve({ summary: output, exitCode: 0, inputTokens: 1, outputTokens: 2, tokenEstimated: false }) }
  })
  workflow.registerAdapter({ type: 'demo', permissionModes: ['read-only'], run, resume: vi.fn(), stop: vi.fn() })
  const result = await memos.analyze(note.id, 1, memo => workflow.analyzeMemo(memo))
  expect(result).toMatchObject({ analysis: '摘要', body: draft.body, checklist: [{ title: '收拾行李' }] })
  expect(existsSync(run.mock.calls[0]![1])).toBe(false)
  expect(projects.globalBoard().cards).toEqual([])
  const changed = memos.update(result.id, result.version, draft)
  expect((await memos.analyze(note.id, changed.version, async () => output)).checklist).toMatchObject(draft.checklist)
  await expect(memos.analyze(note.id, 4, async () => {
    memos.update(note.id, 4, { ...draft, body: '新内容' })
    return output
  })).rejects.toThrow('已在别处更新')
  await expect(memos.analyze(note.id, 5, async () => 'invalid')).rejects.toThrow('未收到')
  expect(memos.get(note.id)).toMatchObject({ body: '新内容', analysis: null })
})

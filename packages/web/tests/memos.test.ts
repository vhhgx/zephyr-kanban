import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import type { Memo, MemoDraft, Project } from '@zephyr-kanban/core'
import { ApiError } from '../src/api/client.ts'
import { memos } from '../src/api/memos.ts'
import { memoTitle, quickDraft, useMemos } from '../src/components/memos/useMemos.ts'

const original: Memo = {
  ...quickDraft('整理笔记\n明天确认', 'p'), id: 'a', version: 1, analysis: '会议安排',
  checklist: [{ title: '买票', completed: true }], createdAt: 1, updatedAt: 1, legacyCardId: null,
  archivedAt: null, convertedCard: null,
}
const global: Memo = { ...original, id: 'b', projectId: null, title: '出行', updatedAt: 2, pinned: true }
let dispose: () => void
function setup() {
  vi.spyOn(memos, 'list').mockResolvedValue([original, global, { ...global, id: 'archive', archivedAt: 3 }])
  let state!: ReturnType<typeof useMemos>
  const changed = vi.fn()
  const wrapper = mount(defineComponent({
    setup() {
      state = useMemos({ projects: [{ id: 'p', name: '项目 A', status: 'active' } as Project], project: '' }, changed)
      return () => null
    },
  }))
  dispose = () => wrapper.unmount()
  return { ...state, changed }
}
afterEach(() => {
  dispose?.()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('filters pinned, global, project and archived notes and supports deep links into the archive', async () => {
  const vm = setup()
  await vm.load()
  expect(vm.count.value).toBe(2)
  expect(vm.selected.value?.id).toBe('b')
  await vm.search({ filter: 'p', query: '买票' })
  expect(vm.filtered.value.map(m => m.id)).toEqual(['a'])
  await vm.pick(null, true)
  expect(vm.draft.value.projectId).toBe('p')
  expect(vm.dirty.value).toBe(false)
  await vm.search({ filter: 'unassigned' })
  expect(vm.filtered.value.map(m => m.id)).toEqual(['b'])
  await vm.load('archive')
  expect(vm.archived.value).toBe(true)
  expect(vm.selected.value?.id).toBe('archive')
  expect(vm.changed).not.toHaveBeenCalled()
})

it('splits a quick note at the first line without truncating a long first line or breaking emoji', () => {
  expect(quickDraft('  车票\n\n请看附件 ', null)).toMatchObject({ title: '车票', body: '\n请看附件' })
  const long = 'm'.repeat(119) + '📚今天'
  const value = quickDraft(long, null)
  expect(value.title).toBe('m'.repeat(119))
  expect(value.title + value.body).toEqual(long)
  expect(memoTitle({ ...value, title: '', body: '第一行\n第二行' })).toBe('第一行')
})

it('skips empty checklists and drains edits made while a save is in flight before changing notes', async () => {
  const vm = setup()
  await vm.load('a')
  const checkpoint = Promise.withResolvers<Memo>()
  const edit = vi.spyOn(memos, 'update')
    .mockReturnValueOnce(checkpoint.promise)
    .mockImplementationOnce(async (memo, value) => ({ ...memo, ...value, version: 3 }))
  vm.draft.value.checklist.push({ title: ' ', completed: false })
  expect(vm.dirty.value).toBe(false)
  vm.draft.value.title = '第一稿'
  const save = vm.flush()
  vm.draft.value.title = '第二稿'
  const picked = vm.pick(global)
  expect(edit).toHaveBeenCalledTimes(1)
  checkpoint.resolve({ ...original, title: '第一稿', version: 2 })
  expect(await save).toBe(true)
  expect(await picked).toBe(true)
  expect(edit).toHaveBeenLastCalledWith(expect.objectContaining({ version: 2 }),
    expect.objectContaining({ title: '第二稿', checklist: original.checklist }))
  expect(vm.notes.value.find(m => m.id === 'a')?.title).toBe('第二稿')
  expect(vm.selected.value?.id).toBe('b')
  expect(vm.dirty.value).toBe(false)
})

it('debounces creation, never creates a blank note, and uses a new request ID for a conflict copy', async () => {
  const vm = setup()
  vi.useFakeTimers()
  const create = vi.spyOn(memos, 'create').mockImplementation(async (draft: MemoDraft) =>
    ({ ...original, ...draft, id: 'new', version: 1 }))
  await vm.load()
  await vm.pick(null, true)
  vm.draft.value.pinned = true
  await nextTick()
  await vi.advanceTimersByTimeAsync(650)
  expect(create).not.toHaveBeenCalled()
  vm.draft.value.title = '新建'
  await nextTick()
  await vi.advanceTimersByTimeAsync(300)
  vm.draft.value.body = '写好后再保存'
  await nextTick()
  await vi.advanceTimersByTimeAsync(601)
  expect(create).toHaveBeenCalledTimes(1)
  vi.spyOn(memos, 'update').mockRejectedValue(new ApiError('冲突', 409, 'conflict'))
  vm.draft.value.body = '保留这个版本'
  expect(await vm.pick(original)).toBe(false)
  expect(vm.conflict.value).toBe(true)
  expect(vm.draft.value.body).toBe('保留这个版本')
  vi.mocked(memos.list).mockResolvedValue([{ ...original, id: 'new', body: '保留这个版本' }])
  await vm.saveCopy()
  expect(create).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[0]![1]).not.toBe(create.mock.calls[1]![1])
  expect(vm.conflict.value).toBe(false)
})

it('retains input on failed quick saves and prevents a duplicate request from a double click', async () => {
  const vm = setup()
  await vm.load()
  const create = vi.spyOn(memos, 'create').mockRejectedValueOnce(new Error('连接断开')).mockResolvedValue(original)
  vm.quickText.value = '整理笔记\n明天确认'
  vm.quickProject.value = 'p'
  expect(await vm.quickSave()).toBe(false)
  expect(vm.quickText.value).toContain('明天确认')
  await Promise.all([vm.quickSave(), vm.quickSave()])
  await flushPromises()
  expect(create).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[0]![1]).toBe(create.mock.calls[1]![1])
  expect(vm.quickText.value).toBe('')
  expect(vm.changed).toHaveBeenCalledTimes(1)
})

import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { BoardMode, Memo, MemoDraft, Project } from '@zephyr-kanban/core'
import { ApiError } from '../../api/client.ts'
import { memos } from '../../api/memos.ts'
import { cardCode } from '../../card-code.ts'
import { uuid } from '../../uuid.ts'
import { showToast } from '../../toast.ts'

export type MemoLayout = 'side' | 'page' | 'quick'
export const layoutKey = 'zephyr.memo.layout'

export function memoTitle(n: MemoDraft) {
  return n.title.trim() || (n.body.trim() || n.checklist.find(item => item.title.trim())?.title.trim() || '未命名备忘')
    .split('\n')[0]!.slice(0, 120)
}

export function quickDraft(text: string, projectId: string | null): MemoDraft {
  const raw = text.trim()
  const firstLine = raw.split('\n', 1)[0]!
  const title = firstLine.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '')
  return { projectId, title, body: raw.slice(title.length).replace(/^\r?\n/, ''), pinned: false, checklist: [] }
}

export function displayDate(ms: number) {
  const date = new Date(ms)
  const now = new Date()
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', { ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}), month: 'numeric', day: 'numeric' })
}

function snapshot(d: MemoDraft): MemoDraft {
  return { projectId: d.projectId, title: d.title, body: d.body, pinned: d.pinned,
    checklist: d.checklist.filter(t => t.title.trim()).map(t => ({ ...t })) }
}

function describe(error: unknown) {
  return error instanceof Error ? error.message : '保存失败，请重试'
}

export function useMemos(props: { projects: readonly Project[]; project: string }, changed: () => void) {
  const notes = shallowRef<Memo[]>([])
  const filter = ref(props.project)
  const query = ref('')
  const archived = ref(false)
  const names = computed(() => new Map(props.projects.map(p => [p.id, p.name])))
  const projectName = (id: string | null) => id === null ? '全局' : (names.value.get(id) ?? '原项目')
  function defaultProject() {
    return props.projects.find(p => p.id === filter.value && p.status === 'active')?.id ?? null
  }
  const count = computed(() => notes.value.filter(m => m.archivedAt === null).length)
  const filtered = computed(() => {
    const q = query.value.trim().toLocaleLowerCase()
    return notes.value.filter(n => (n.archivedAt !== null) === archived.value &&
      (!filter.value || (n.projectId ?? 'unassigned') === filter.value) &&
      (!q || [n.title, n.body, projectName(n.projectId), n.analysis, ...n.checklist.map(t => t.title)]
        .some(text => text?.toLocaleLowerCase().includes(q))))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
  })

  const selected = shallowRef<Memo | null>(null)
  const draft = ref<MemoDraft>(quickDraft('', null))
  const creating = ref(false)
  const loading = ref(true)
  const saving = ref(false)
  const busy = ref<''|'quick'|'analyze'|'archive'|'convert'|'copy'>('')
  const error = ref('')
  const conflict = ref(false)
  const quickText = ref('')
  const quickProject = ref(defaultProject())
  let request = uuid()
  let quickRequest = uuid()
  let copyRequest = uuid()
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<boolean> | null = null
  const serialized = computed(() => JSON.stringify(snapshot(draft.value)))
  const baseline = ref(serialized.value)
  const hasContent = computed(() => !!(draft.value.title.trim() || draft.value.body.trim() || draft.value.checklist.some(i => i.title.trim())))
  const dirty = computed(() => baseline.value !== serialized.value && (!!selected.value || hasContent.value))

  function failed(e: unknown) {
    error.value = describe(e)
    conflict.value = e instanceof ApiError && e.status === 409 && busy.value !== 'quick'
  }
  function upsert(memo: Memo) {
    notes.value = [memo, ...notes.value.filter(n => n.id !== memo.id)]
  }
  function resetFilters(memo: Memo) {
    archived.value = memo.archivedAt !== null
    if (filter.value && (memo.projectId ?? 'unassigned') !== filter.value) filter.value = ''
    query.value = ''
  }

  // 只在离开当前条目或服务端明确改写正文时重设编辑区。自动保存不丢光标。
  function select(memo: Memo | null, create = false) {
    clearTimeout(timer)
    error.value = ''
    conflict.value = false
    request = uuid()
    copyRequest = uuid()
    selected.value = memo
    creating.value = create
    draft.value = memo ? snapshot(memo) : quickDraft('', defaultProject())
    baseline.value = serialized.value
  }

  async function load(id?: string) {
    loading.value = true
    error.value = ''
    try {
      notes.value = await memos.list()
      const target = id ? notes.value.find(n => n.id === id) : undefined
      if (id && !target) { error.value = '找不到指定备忘'; return }
      if (target) resetFilters(target)
      select(target ?? filtered.value[0] ?? null)
    } catch (e) { failed(e) }
    finally { loading.value = false }
  }

  async function drain() {
    saving.value = true
    try {
      while (dirty.value) {
        if (!hasContent.value) throw new Error('请填写内容。如需收起这条备忘，可以先撤销编辑再归档。')
        const sent = serialized.value
        const value = JSON.parse(sent) as MemoDraft
        const memo = selected.value
          ? await memos.update(selected.value, value)
          : await memos.create(value, request)
        selected.value = memo
        creating.value = false
        baseline.value = sent
        upsert(memo)
        if (!filtered.value.some(n => n.id === memo.id)) resetFilters(memo)
        changed()
      }
      return true
    } catch (e) {
      failed(e)
      return false
    } finally { saving.value = false }
  }

  function flush(): Promise<boolean> {
    clearTimeout(timer)
    if (pending) return pending
    if (!dirty.value) return Promise.resolve(true)
    if (conflict.value) return Promise.resolve(false)
    error.value = ''
    pending = drain().finally(() => { pending = null })
    return pending
  }
  watch(serialized, () => {
    clearTimeout(timer)
    if (!dirty.value || busy.value || conflict.value) return
    timer = setTimeout(() => void flush(), 600)
  })
  onBeforeUnmount(() => clearTimeout(timer))

  async function pick(memo: Memo | null, create = false) {
    if (busy.value || !(await flush()) || busy.value) return false
    if (memo && selected.value?.id === memo.id) return true
    if (create) { archived.value = false; query.value = '' }
    select(memo ? notes.value.find(m => m.id === memo.id) ?? null : null, create)
    return true
  }

  async function search(patch: { query?: string; filter?: string; archived?: boolean }) {
    if (busy.value || !(await flush()) || busy.value) return
    if (patch.filter !== undefined) {
      filter.value = patch.filter
      if (!quickText.value) quickProject.value = defaultProject()
    }
    if (patch.query !== undefined) query.value = patch.query
    if (patch.archived !== undefined) {
      archived.value = patch.archived
      query.value = ''
    }
    if (!filtered.value.some(n => n.id === selected.value?.id)) select(filtered.value[0] ?? null)
  }

  async function quickSave() {
    if (busy.value || !quickText.value.trim() || !(await flush()) || busy.value) return false
    busy.value = 'quick'
    error.value = ''
    try {
      const memo = await memos.create(quickDraft(quickText.value, quickProject.value), quickRequest)
      quickRequest = uuid()
      quickText.value = ''
      resetFilters(memo)
      upsert(memo)
      select(memo)
      changed()
      showToast('已记下备忘', 'success')
      return true
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) quickRequest = uuid()
      failed(e)
      return false
    }
    finally { busy.value = '' }
  }

  async function perform(action: 'analyze' | 'archive' | 'convert', mode: BoardMode) {
    if (busy.value || !(await flush()) || busy.value || !selected.value) return false
    const source = selected.value
    busy.value = action
    error.value = ''
    try {
      const note = action === 'archive' ? await memos.archive(source, source.archivedAt === null)
        : action === 'convert' ? await memos.convert(source, mode) : await memos.analyze(source)
      upsert(note)
      if (action === 'archive' && note.archivedAt !== null) {
        select(filtered.value[0] ?? null)
        showToast('已归档，可在备忘的归档列表恢复', 'success')
      } else {
        if (action === 'archive') resetFilters(note)
        select(note)
        if (action === 'convert' && note.convertedCard) showToast('已创建 ' + cardCode(note.convertedCard) + '，原备忘已保留', 'success')
        if (action === 'archive') showToast('已恢复备忘', 'success')
      }
      changed()
      return true
    } catch (e) { failed(e); return false }
    finally { busy.value = '' }
  }

  async function saveCopy() {
    if (!hasContent.value || busy.value) return
    busy.value = 'copy'
    try {
      const copy = await memos.create(snapshot(draft.value), copyRequest)
      resetFilters(copy)
      upsert(copy)
      select(copy)
      changed()
      showToast('当前编辑已保存为新备忘', 'success')
      await load(copy.id)
    } catch (e) { failed(e) }
    finally { busy.value = '' }
  }

  return { notes, draft, selected, creating, archived, filter, query, filtered, count,
    projectName, loading, busy, saving, dirty, hasContent, conflict, error, quickText, quickProject,
    flush, load, pick, search, quickSave, perform, saveCopy, reset: () => select(selected.value, creating.value) }
}

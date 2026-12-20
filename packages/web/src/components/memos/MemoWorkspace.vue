<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { Dialog } from '@ark-ui/vue/dialog'
import {
  Archive, ArrowLeft, CheckCheck, ChevronDown, FileText, Folder, ListChecks, Maximize2,
  NotebookPen, PanelRight, PenLine, Pin, Plus, Search, StickyNote, X,
} from '@lucide/vue'
import type { BoardMode, Memo, Project } from '@zephyr-kanban/core'
import MemoEditor from './MemoEditor.vue'
import { displayDate, memoTitle, useMemos, type MemoLayout } from './useMemos.ts'
import './memos.css'

const props = defineProps<{
  projects: readonly Project[]
  project: string
  mode: BoardMode
  layout: MemoLayout
  initialId: string
}>()
const emit = defineEmits<{
  close: []
  changed: []
  seen: [id: string]
  card: [id: string]
  navigate: [layout: MemoLayout, id?: string]
}>()
const layouts = [
  { id: 'side', label: '侧栏', icon: PanelRight },
  { id: 'page', label: '整页', icon: Maximize2 },
  { id: 'quick', label: '随手记', icon: PenLine },
] as const
const {
  draft, selected, creating, archived, filter, query, filtered, count, loading, busy, error,
  saving, dirty, hasContent, conflict, quickText, quickProject, projectName,
  flush, load, pick, search, quickSave, perform, saveCopy, reset,
} = useMemos(props, () => emit('changed'))

const editor = ref<InstanceType<typeof MemoEditor>>()
const inquiry = ref<HTMLInputElement>()
const heading = ref<HTMLElement>()
const thought = ref<HTMLTextAreaElement>()
const list = ref<HTMLElement>()
const narrow = window.matchMedia('(max-width: 680px), (max-height: 570px) and (max-width: 930px)')
const small = ref(narrow.matches)
const detail = ref(!!props.initialId)
const quick = computed(() => props.layout === 'quick')
const page = computed(() => props.layout === 'page')
const split = computed(() => !small.value && !quick.value)
const edit = computed(() => (split.value || detail.value) && (!!selected.value || creating.value))
const browse = computed(() => split.value || !edit.value)
const capture = computed(() => quick.value && !edit.value && !archived.value)
const status = computed(() => saving.value ? '保存中…' : dirty.value ? (error.value ? '未保存' : '等待保存') : '')
const visibleId = computed(() => edit.value ? selected.value?.id : undefined)
const projects = computed(() => props.projects.filter(p => p.status === 'active' || p.id === draft.value.projectId))
const listTitle = computed(() => archived.value ? '已归档' : '备忘')
const askDiscard = ref(false)
let leaving = false
let ready = false

function adapt() { small.value = narrow.matches }
function discardGuard(event: BeforeUnloadEvent) {
  if (!dirty.value && !saving.value && !quickText.value.trim()) return
  event.preventDefault()
  event.returnValue = true
}
async function canLeave() {
  leaving = true
  try {
    if (busy.value || !(await flush())) return false
    if (quickText.value.trim()) {
      askDiscard.value = true
      return false
    }
    return true
  } finally { leaving = false }
}
onBeforeRouteLeave(canLeave)
onMounted(async () => {
  narrow.addEventListener('change', adapt)
  window.addEventListener('beforeunload', discardGuard)
  await load(props.initialId)
  await nextTick()
  ready = true
  if (capture.value) thought.value?.focus()
  else if (visibleId.value) list.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
})
onBeforeUnmount(() => {
  narrow.removeEventListener('change', adapt)
  window.removeEventListener('beforeunload', discardGuard)
})
watch(visibleId, id => {
  if (id) emit('seen', id)
  // 首次保存、搜索、恢复归档和冲突副本都会改变选中项，刷新后仍应落在当前条目。
  if (ready && !leaving && (id ?? '') !== props.initialId) emit('navigate', props.layout, id)
})
watch(() => props.layout, async layout => {
  if (layout === 'quick') detail.value = false
  await nextTick()
  if (capture.value) thought.value?.focus()
})

async function changeLayout(layout: MemoLayout) {
  if (layout === props.layout || busy.value || !(await flush())) return
  if (quickText.value.trim()) {
    if (!(await quickSave())) return
    detail.value = true
  }
  if (layout !== 'quick' && edit.value) detail.value = true
  emit('navigate', layout, layout === 'quick' ? undefined : visibleId.value)
}

async function choose(memo: Memo | null) {
  const alreadyVisible = visibleId.value === memo?.id
  if (!(await pick(memo, memo === null))) return
  detail.value = true
  if (alreadyVisible && props.initialId !== (memo?.id ?? '')) emit('navigate', props.layout, memo?.id)
  await nextTick()
  if (!memo) editor.value?.titleFocus()
}
async function back() {
  if (!(await flush())) return
  detail.value = false
  await nextTick()
  if (capture.value) thought.value?.focus()
  else inquiry.value?.focus()
}
async function requestClose() {
  if (askDiscard.value) { askDiscard.value = false; return }
  if (editor.value?.cancelConfirm()) return
  if (await canLeave()) emit('close')
}
async function submitQuick(close = false) {
  if (!(await quickSave())) return
  askDiscard.value = false
  if (close) emit('close')
  else {
    list.value?.scrollTo(0, 0)
    thought.value?.focus()
  }
}
async function action(kind: 'archive' | 'analyze' | 'convert') {
  if (!(await perform(kind, props.mode))) return
  if (kind === 'archive' && !split.value) detail.value = false
}
async function showCard(id: string) {
  if (await canLeave()) emit('card', id)
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return
  event.preventDefault()
  if (capture.value) void submitQuick()
  else if (edit.value) void flush()
}
function setQuery(event: Event) {
  void search({ query: (event.target as HTMLInputElement).value })
}
function setFilter(event: Event) {
  void search({ filter: (event.target as HTMLSelectElement).value })
}
</script>

<template>
  <Dialog.Root :open="true" :close-on-interact-outside="false" :initial-focus-el="() => thought ?? heading ?? null"
    @open-change="e => !e.open && requestClose()">
    <Teleport to="body">
      <Dialog.Backdrop class="notes-backdrop" :data-view="layout" />
      <Dialog.Positioner class="notes-positioner" :data-view="layout" @click.self="requestClose">
        <Dialog.Content class="notes-workspace" :data-view="layout" @keydown="keydown">
          <header class="notes-header">
            <button v-if="page" class="memo-btn notes-back" type="button" title="返回看板" aria-label="返回看板" @click="requestClose">
              <ArrowLeft :size="16" /><span>返回看板</span>
            </button>
            <Dialog.Title class="notes-title">
              <NotebookPen :size="18" /><b ref="heading" tabindex="-1">备忘</b><span v-if="!loading" title="未归档">{{ count }}</span>
            </Dialog.Title>
            <div class="notes-layout" role="group" aria-label="备忘视图">
              <button v-for="view in layouts" :key="view.id" type="button" :aria-label="view.label" :title="view.label"
                :aria-pressed="layout === view.id" :disabled="!!busy" @click="changeLayout(view.id)">
                <component :is="view.icon" :size="14" /><span>{{ view.label }}</span>
              </button>
            </div>
            <button v-if="!quick" type="button" class="memo-btn primary notes-new" :disabled="!!busy || loading"
              aria-label="新建备忘" title="新建备忘" @click="choose(null)">
              <Plus :size="15" /><span>新建</span>
            </button>
            <button v-if="!page" class="memo-icon" type="button" title="关闭备忘" aria-label="关闭备忘" @click="requestClose"><X :size="17" /></button>
          </header>

          <div v-if="error" class="memo-warning" role="alert">
            <span>{{ error }}</span>
            <button v-if="conflict && hasContent" class="memo-btn" type="button" :disabled="!!busy" @click="saveCopy">保留副本</button>
            <button v-if="conflict" class="memo-btn" type="button" :disabled="!!busy" title="放弃本次编辑，读取最新内容" @click="load(selected?.id)">放弃编辑并刷新</button>
            <template v-else-if="dirty">
              <button class="memo-btn" type="button" @click="reset">撤销编辑</button>
              <button v-if="hasContent" class="memo-btn" type="button" @click="flush">重试保存</button>
            </template>
            <button v-else-if="!selected && !quickText" class="memo-btn" type="button" @click="load()">重新读取</button>
            <button v-else type="button" class="memo-icon" aria-label="关闭提示" @click="error = ''"><X :size="15" /></button>
          </div>
          <div v-if="askDiscard" class="memo-warning" role="alert">
            <span>随手记还有内容未保存。</span>
            <button class="memo-btn" type="button" @click="askDiscard = false">继续写</button>
            <button class="memo-btn" type="button" :disabled="!!busy" @click="quickText = ''; askDiscard = false; requestClose()">放弃</button>
            <button class="memo-btn primary" type="button" :disabled="!!busy" @click="submitQuick(true)">记下并关闭</button>
          </div>

          <div v-if="loading" class="memo-blank" role="status">正在读取备忘…</div>
          <div v-else class="notes-main" :class="{ split }">
            <aside v-if="browse" class="notes-browser" aria-label="备忘列表">
              <div v-if="capture" class="memo-capture">
                <textarea ref="thought" v-model="quickText" maxlength="65536" rows="3" aria-label="随手记内容" placeholder="记下此刻的想法…" :readonly="!!busy" />
                <div class="memo-actions">
                  <label class="memo-select">
                    <Folder :size="14" /><span>{{ projectName(quickProject) }}</span><ChevronDown :size="13" />
                    <select v-model="quickProject" aria-label="随手记项目" :disabled="!!busy">
                      <option :value="null">全局</option>
                      <option v-for="p in projects" :key="p.id" :value="p.id" :disabled="p.status !== 'active'">{{ p.name }}</option>
                    </select>
                  </label>
                  <span class="memo-hint">⌘ / Ctrl + Enter</span>
                  <button class="memo-btn primary" type="button" :disabled="!!busy || !quickText.trim()" @click="submitQuick()">
                    {{ busy === 'quick' ? '保存中…' : '记下' }}
                  </button>
                </div>
              </div>
              <div class="notes-filters">
                <label class="memo-find"><Search :size="15" />
                  <input ref="inquiry" type="search" :value="query" :disabled="!!busy" aria-label="搜索备忘" :placeholder="'搜索' + listTitle" @input="setQuery">
                </label>
                <label class="memo-select">
                  <span>{{ filter ? projectName(filter === 'unassigned' ? null : filter) : '全部项目' }}</span><ChevronDown :size="13" />
                  <select :value="filter" aria-label="按项目筛选备忘" :disabled="!!busy" @change="setFilter">
                    <option value="">全部项目</option>
                    <option value="unassigned">全局</option>
                    <option v-for="p in props.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
                  </select>
                </label>
                <button type="button" class="memo-icon" :title="archived ? '返回全部备忘' : '已归档'" :aria-label="archived ? '返回全部备忘' : '已归档'"
                  :aria-pressed="archived" :disabled="!!busy" @click="search({ archived: !archived })"><Archive :size="15" /></button>
              </div>
              <div v-if="archived" class="memo-archive-bar">
                <span>已归档 · {{ filtered.length }}</span>
                <button type="button" :disabled="!!busy" @click="search({ archived: false })">返回备忘</button>
              </div>
              <div ref="list" class="notes-list">
                <button v-for="n in filtered" :key="n.id" class="memo-row" type="button" :aria-current="edit && n.id === selected?.id"
                  :disabled="!!busy" @click="choose(n)">
                  <Pin v-if="n.pinned" class="memo-pin" aria-label="已置顶" :size="14" />
                  <ListChecks v-else-if="n.checklist.length" :size="15" /><FileText v-else :size="14" />
                  <span class="memo-info">
                    <strong :title="memoTitle(n)">{{ memoTitle(n) }}</strong>
                    <span>
                      <span>{{ projectName(n.projectId) }}</span>
                      <span v-if="n.checklist.length"> · {{ n.checklist.filter(t => t.completed).length }}/{{ n.checklist.length }} 项</span>
                      <span v-if="n.convertedCard" class="memo-linked"><CheckCheck :size="12" />已转{{ n.convertedCard.mode === 'work' ? '工作目标' : '需求' }}</span>
                    </span>
                  </span>
                  <time :title="new Date(n.updatedAt).toLocaleString()">{{ displayDate(n.updatedAt) }}</time>
                </button>
                <p v-if="!filtered.length" class="memo-none">
                  {{ query || filter ? '未找到符合条件的备忘' : archived ? '暂无已归档的备忘' : '还没有备忘' }}
                  <button v-if="query || filter" type="button" @click="search({ query: '', filter: '' })">清除筛选</button>
                </p>
              </div>
            </aside>
            <MemoEditor v-if="edit" ref="editor" v-model="draft" :memo="selected" :projects="projects" :mode="mode"
              :show-back="!split" :project-name="projectName" :status="status" :busy="busy" :can-save="hasContent && !conflict"
              @back="back" @action="action" @card="showCard" />
            <div v-else-if="split" class="memo-blank">
              <StickyNote :size="29" />
              <strong>{{ archived ? '没有归档记录' : '把想法记在这里' }}</strong>
              <p v-if="!archived">需要跟进时再转为{{ mode === 'work' ? '工作目标' : '需求' }}</p>
              <button v-if="!archived" type="button" class="memo-btn" @click="choose(null)"><Plus :size="14" />写一条备忘</button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

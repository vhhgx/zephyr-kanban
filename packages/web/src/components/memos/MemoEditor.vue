<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  Archive, ArchiveRestore, ArrowLeft, ArrowUpRight, Check, ChevronDown, FilePlus2, Folder,
  ListChecks, Minus, Pin, PinOff, Plus, Sparkles,
} from '@lucide/vue'
import type { BoardMode, Memo, MemoDraft, Project } from '@zephyr-kanban/core'
import { cardCode } from '../../card-code.ts'
import { displayDate, memoTitle } from './useMemos.ts'
import MemoHistory from './MemoHistory.vue'

const draft = defineModel<MemoDraft>({ required: true })
const props = defineProps<{
  memo: Memo | null
  mode: BoardMode
  busy: string
  status: string
  canSave: boolean
  projects: readonly Project[]
  projectName: (id: string | null) => string
  showBack: boolean
}>()
const emit = defineEmits<{
  action: [action: 'analyze' | 'archive' | 'convert']
  card: [id: string]
  back: []
}>()

const archived = computed(() => !!props.memo?.archivedAt)
const readOnly = computed(() => archived.value || !!props.busy)
const completed = computed(() => draft.value.checklist.filter(t => t.completed && t.title.trim()).length)
const total = computed(() => draft.value.checklist.filter(t => t.title.trim()).length)
const summary = computed(() => props.memo && props.memo.body === draft.value.body && props.memo.title === draft.value.title
  ? props.memo.analysis : null)
const pool = computed(() => props.mode === 'work' ? '工作池' : '需求池')
const target = computed(() => props.mode === 'work' ? '工作目标' : '需求')
const title = ref<HTMLTextAreaElement>()
const body = ref<HTMLTextAreaElement>()
const scroll = ref<HTMLDivElement>()
const confirming = ref(false)
const confirmButton = ref<HTMLButtonElement>()
const convertButton = ref<HTMLButtonElement>()

watch(() => props.memo?.id, (_, previous) => {
  // 首次自动保存只是补上 ID，无需重置光标和滚动位置。
  if (previous) {
    confirming.value = false
    scroll.value?.scrollTo(0, 0)
  }
})
function titleFocus() { title.value?.focus() }
function cancelConfirm() {
  if (!confirming.value) return false
  confirming.value = false
  void nextTick(() => convertButton.value?.focus())
  return true
}
function ask() {
  confirming.value = true
  void nextTick(() => confirmButton.value?.focus())
}
function confirm() {
  confirming.value = false
  emit('action', 'convert')
}
defineExpose({ titleFocus, cancelConfirm })

function focusItem(i: number) {
  void nextTick(() => scroll.value?.querySelectorAll<HTMLTextAreaElement>('.memo-item textarea')[i]?.focus())
}
function insert(i: number) {
  const items = draft.value.checklist
  const empty = items.findIndex(t => !t.title.trim())
  if (empty >= 0) { focusItem(empty); return }
  if (items.length >= 500) return
  items.splice(i, 0, { title: '', completed: false, status: 'pending' })
  focusItem(i)
}
function remove(i: number) {
  draft.value.checklist.splice(i, 1)
  if (draft.value.checklist.length) focusItem(Math.min(i, draft.value.checklist.length - 1))
  else body.value?.focus()
}
function enter(event: KeyboardEvent, i?: number) {
  if (readOnly.value || event.isComposing || event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.shiftKey) return
  event.preventDefault()
  if (i === undefined) body.value?.focus()
  else insert(i + 1)
}
</script>

<template>
  <section class="memo-editor" aria-label="编辑备忘" :aria-busy="!!busy">
    <div class="memo-meta">
      <button v-if="showBack" type="button" class="memo-icon" aria-label="返回备忘列表" title="返回列表" :disabled="!!busy" @click="emit('back')">
        <ArrowLeft :size="17" />
      </button>
      <label class="memo-select" :title="projectName(draft.projectId)">
        <Folder :size="14" /><span>{{ projectName(draft.projectId) }}</span><ChevronDown :size="13" />
        <select v-model="draft.projectId" aria-label="所属项目" :disabled="readOnly">
          <option :value="null">全局</option>
          <option v-if="draft.projectId && !projects.some(p => p.id === draft.projectId)" :value="draft.projectId" disabled>原项目</option>
          <option v-for="p in projects" :key="p.id" :value="p.id" :disabled="p.status !== 'active'">{{ p.name }}</option>
        </select>
      </label>
      <span class="memo-status" role="status" :title="memo ? new Date(memo.updatedAt).toLocaleString() : ''">
        <template v-if="archived">已归档</template>
        <template v-else-if="status">{{ status }}</template>
        <template v-else-if="memo"><Check :size="13" />已保存 <time>{{ displayDate(memo.updatedAt) }}</time></template>
        <template v-else>自动保存</template>
      </span>
      <template v-if="!archived">
        <button type="button" class="memo-icon" :aria-pressed="draft.pinned" :aria-label="draft.pinned ? '取消置顶' : '置顶'"
          :title="draft.pinned ? '取消置顶' : '置顶'" :disabled="readOnly" @click="draft.pinned = !draft.pinned">
          <PinOff v-if="draft.pinned" :size="15" /><Pin v-else :size="15" />
        </button>
        <button type="button" class="memo-icon" aria-label="归档备忘" title="归档备忘" :disabled="readOnly || !canSave" @click="emit('action', 'archive')">
          <Archive :size="15" />
        </button>
      </template>
    </div>
    <div ref="scroll" class="memo-scroll">
      <textarea ref="title" v-model="draft.title" aria-label="备忘标题" placeholder="标题" class="memo-title" rows="1"
        maxlength="240" :readonly="readOnly" @keydown="enter($event)" />
      <textarea ref="body" v-model="draft.body" aria-label="备忘正文" placeholder="写下想法、线索或待办…" class="memo-body" rows="3"
        maxlength="65536" :readonly="readOnly" />

      <div v-if="summary" class="memo-digest">
        <h3><Sparkles :size="14" />AI 摘要</h3>
        <p>{{ summary }}</p>
      </div>
      <section v-if="!archived || draft.checklist.length" class="memo-checklist" aria-label="备忘清单">
        <h3>
          <ListChecks :size="16" />清单
          <template v-if="total">
            <span class="memo-progress" aria-hidden="true"><span :style="{ width: (100 * completed / total) + '%' }" /></span>
            <span class="memo-ratio">{{ completed }} / {{ total }}</span>
          </template>
        </h3>
        <div v-for="(item, i) in draft.checklist" :key="i" class="memo-item" :class="{ checked: item.completed }">
          <input v-model="item.completed" :aria-label="'完成清单项 ' + (i+1)" type="checkbox" :disabled="readOnly"
            @change="item.status = item.completed ? 'passed' : 'pending'">
          <textarea v-model="item.title" rows="1" :aria-label="'清单项 ' + (i+1)" maxlength="500" :readonly="readOnly"
            placeholder="输入清单内容" @keydown="enter($event, i)" />
          <span v-if="item.status === 'failed' || item.status === 'na'" class="memo-item-state">{{ item.status === 'failed' ? '未通过' : '不适用' }}</span>
          <button v-if="!archived" type="button" class="memo-icon" :aria-label="'移除清单项 ' + (i+1)" title="移除此项" :disabled="readOnly" @click="remove(i)">
            <Minus :size="14" />
          </button>
        </div>
        <button v-if="!archived" class="memo-add" type="button" :disabled="readOnly || draft.checklist.length >= 500"
          @click="insert(draft.checklist.length)"><Plus :size="15" />添加清单项</button>
      </section>
      <MemoHistory v-if="memo?.legacyCardId" :key="memo.legacyCardId" :id="memo.legacyCardId" />
    </div>
    <div v-if="confirming" class="memo-confirm" role="group" :aria-label="'确认转为' + target">
      <strong>{{ projectName(draft.projectId) }} · {{ pool }}</strong>
      <p>将「{{ memoTitle(draft).slice(0, 48) }}{{ memoTitle(draft).length > 48 ? '…' : '' }}」的当前内容{{ total ? '和 ' + total + ' 项清单' : '' }}复制为{{ target }}。原备忘保留，后续修改各自独立。</p>
      <div class="memo-actions">
        <button class="memo-btn" type="button" @click="cancelConfirm">取消</button>
        <button ref="confirmButton" class="memo-btn primary" type="button" :disabled="readOnly || !canSave" @click="confirm">确认创建{{ target }}</button>
      </div>
    </div>
    <footer v-else class="memo-actions">
      <button v-if="!archived" type="button" class="memo-btn" :disabled="readOnly || !canSave"
        title="交给配置的 Agent 生成摘要，清单为空时可补充待办" @click="emit('action', 'analyze')">
        <Sparkles :size="14" />{{ busy === 'analyze' ? '整理中…' : 'AI 整理' }}
      </button>
      <button v-else class="memo-btn primary" type="button" :disabled="!!busy" @click="emit('action', 'archive')"><ArchiveRestore :size="14" />恢复备忘</button>
      <button v-if="memo?.convertedCard" type="button" class="memo-btn link" :disabled="!!busy" @click="emit('card', memo.convertedCard.id)">
        查看 {{ cardCode(memo.convertedCard) }}{{ memo.convertedCard.archivedAt ? '（已归档）' : '' }}<ArrowUpRight :size="14" />
      </button>
      <button v-else-if="!archived" ref="convertButton" type="button" class="memo-btn primary" :disabled="readOnly || !canSave" @click="ask">
        <FilePlus2 :size="14" />{{ busy === 'convert' ? '创建中…' : '转为' + target }}
      </button>
    </footer>
  </section>
</template>

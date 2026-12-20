<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowRight, ArrowUpRight, Layers, Plus } from '@lucide/vue'
import type { Card, Project, SessionFeatureDraft, SessionFeatureLink } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'
import { cardCode } from '../card-code.ts'
import { uuid } from '../uuid.ts'
import { priorityOptions } from './detail/activity.ts'
import AppSelect from './AppSelect.vue'
import BaseDialog from './BaseDialog.vue'
import ReplyProjectSelect from './ReplyProjectSelect.vue'

const props = defineProps<{
  sessionId: string
  messageId: string
  projects: readonly Project[]
  projectId: string
}>()
const emit = defineEmits<{
  close: []
  openCard: [id: string]
  created: [projectId: string, cards: readonly Card[], links: readonly SessionFeatureLink[]]
}>()

type Row = { -readonly [K in keyof SessionFeatureDraft]: SessionFeatureDraft[K] } & { selected: boolean }
const target = ref(props.projectId)
const rows = ref<Row[]>([])
const links = shallowRef<readonly SessionFeatureLink[]>([])
const revision = ref('')
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const current = ref('')
const titleInput = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const existing = computed(() => links.value.filter(item =>
  item.originalProjectId === (target.value || null) || item.projectId === (target.value || null)))
const available = computed(() => {
  const taken = new Set(existing.value.map(item => item.key))
  return rows.value.filter(row => !taken.has(row.key))
})
const active = computed(() => available.value.find(row => row.key === current.value))
const selected = computed(() => available.value.filter(row => row.selected))
const all = computed(() => selected.value.length > 0 && selected.value.length === available.value.length)
const normalized = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase()
const validation = computed(() => {
  if (target.value && !props.projects.some(p => p.id === target.value && p.status === 'active')) return '请重新选择项目'
  if (selected.value.length > 50) return '每次最多创建 50 张，请分批选择'
  const titles = new Set<string>()
  const created = new Set(existing.value.map(item => normalized(item.title)))
  for (const row of selected.value) {
    const title = normalized(row.title)
    if (!title || row.title.length > 240) return '请为选中的功能填写标题，最多 240 字'
    if (titles.has(title) || created.has(title)) return '标题重复，请修改或取消勾选'
    if (row.body.length > 65536 || row.acceptanceCriteria.length > 65536) return '说明或验收标准超过 65536 字，请精简'
    titles.add(title)
  }
  return ''
})

function focusAvailable(): void {
  if (!active.value) current.value = available.value[0]?.key ?? ''
  error.value = ''
}

watch(target, focusAvailable)
onMounted(load)
async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const preview = await api.previewSessionFeatures(props.sessionId, props.messageId)
    revision.value = preview.revision
    links.value = preview.links
    rows.value = preview.features.map(row => ({ ...row, selected: false }))
    available.value.slice(0, 50).forEach(row => { row.selected = true })
    focusAvailable()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '读取回复失败，请重试'
  } finally {
    loading.value = false
  }
}

function toggleAll(): void {
  const checked = !all.value
  available.value.forEach(row => { row.selected = checked })
}

async function addRow(): Promise<void> {
  const key = 'manual-' + uuid()
  rows.value.push({ key, title: '', body: '', acceptanceCriteria: '', priority: 'none', selected: true })
  current.value = key
  await nextTick()
  if (list.value) list.value.scrollTop = list.value.scrollHeight
  titleInput.value?.focus()
}

async function create(): Promise<void> {
  if (saving.value || !selected.value.length || validation.value) return
  saving.value = true
  error.value = ''
  try {
    const response = await api.createSessionFeatures(props.sessionId, props.messageId, {
      revision: revision.value,
      projectId: target.value || null,
      features: selected.value.map(({ key, title, body, acceptanceCriteria, priority }) =>
        ({ key, title: title.trim(), body, acceptanceCriteria, priority })),
    })
    emit('created', target.value, response.created, response.links)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '创建失败，请重试'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <BaseDialog
    title="生成功能卡" content-class="session-features-dialog" positioner-class="session-features-positioner"
    :can-close="() => !saving" :close-disabled="saving" @close="emit('close')"
  >
    <template #header-icon><Layers :size="19" class="feature-icon" /></template>
    <template #header-extra>
      <div class="feature-target">
        <ReplyProjectSelect v-model="target" :projects="projects" :disabled="saving" />
        <ArrowRight :size="14" /> 待开发
      </div>
    </template>
    <div v-if="loading" class="feature-message" role="status">正在读取功能点…</div>
    <div v-else-if="!revision" class="feature-message" role="alert">
      {{ error }}
      <button type="button" class="button button-secondary" @click="load">重试</button>
    </div>
    <div v-else class="feature-preview">
      <section class="feature-picker" aria-label="功能点列表">
        <div class="feature-picker-head">
          <label>
            <input type="checkbox" :checked="all" :indeterminate="selected.length > 0 && !all"
              :disabled="saving || !available.length" aria-label="全选功能点" @change="toggleAll" />
            已选 {{ selected.length }} / {{ available.length }}
          </label>
          <button type="button" :disabled="saving" @click="addRow"><Plus :size="14" />添加功能</button>
        </div>
        <div ref="list" class="feature-items">
          <div v-for="(row, index) in available" :key="row.key" class="feature-item" :class="{ active: current === row.key }">
            <label>
              <input v-model="row.selected" type="checkbox" :disabled="saving" :aria-label="'选择' + (row.title || '功能 ' + (index + 1))" />
            </label>
            <button type="button" :aria-current="current === row.key" :title="row.title" @click="current = row.key">
              <span>{{ row.title || '未命名功能' }}</span>
            </button>
          </div>
          <template v-if="existing.length">
            <p>已创建 · {{ existing.length }}</p>
            <button v-for="link in existing" :key="link.id" type="button" class="feature-link"
              :disabled="saving || !!link.archivedAt" :title="link.title" @click="emit('openCard', link.id)">
              <code>{{ cardCode({ type: 'feature', cardNumber: link.cardNumber }) }}</code>
              <span>{{ link.title }}</span>
              <small v-if="link.archivedAt">已归档</small>
              <ArrowUpRight v-else :size="13" />
            </button>
          </template>
        </div>
      </section>
      <div v-if="active" :key="active.key" class="feature-editor">
        <div class="feature-fields">
          <label>功能标题
            <input ref="titleInput" v-model="active.title" maxlength="240" placeholder="填写功能标题" :disabled="saving" />
          </label>
          <div class="feature-priority">
            优先级
            <AppSelect v-model="active.priority" :options="priorityOptions" aria-label="优先级" :disabled="saving" />
          </div>
        </div>
        <label>功能说明
          <textarea v-model="active.body" maxlength="65536" placeholder="描述使用场景和具体行为" :disabled="saving" />
        </label>
        <label>验收标准
          <textarea v-model="active.acceptanceCriteria" maxlength="65536" placeholder="如何验证这个功能已完成？" :disabled="saving" />
        </label>
      </div>
      <div v-else class="feature-message">{{ existing.length ? '这条回复中的功能都已建卡' : '可以手动添加功能点' }}</div>
    </div>
    <template v-if="revision" #actions>
      <footer class="dialog-actions feature-actions">
        <span v-if="error || validation" role="alert">{{ error || validation }}</span>
        <span v-else>每项一张功能卡，创建后不会自动开发</span>
        <button type="button" class="button button-secondary" :disabled="saving" @click="emit('close')">取消</button>
        <button type="button" class="button button-primary" :disabled="saving || !selected.length || !!validation" @click="create">
          {{ saving ? '创建中…' : '创建 ' + selected.length + ' 张功能卡' }}
        </button>
      </footer>
    </template>
  </BaseDialog>
</template>

<style scoped>
:global(.dialog-backdrop:has(+ .session-features-positioner)) { z-index: calc(var(--z-dialog) + 1); }
:global(.dialog-positioner.session-features-positioner) { z-index: calc(var(--z-dialog) + 2); }
:global(.dialog-content.session-features-dialog) {
  display: flex;
  flex-direction: column;
  width: min(860px, 100%);
  min-width: 0;
  max-height: calc(100dvh - 44px);
  background: var(--paper);
}
:global(.session-features-dialog .dialog-header) { align-items: center; gap: 10px; padding: 13px 18px; }
:global(.session-features-dialog .dialog-header h2) { margin: 0; font-size: 16px; }
.feature-icon { color: var(--accent-dark); }
.feature-target {
  margin-left: auto; margin-right: 10px; display: flex; gap: 9px; align-items: center;
  font-size: 13px; color: var(--ink-muted); white-space: nowrap;
}
.feature-preview {
  display: grid;
  grid-template-columns: minmax(235px, 34%) minmax(0, 1fr);
  height: min(475px, 62dvh);
  min-height: 0;
  font-size: 13px;
}
.feature-picker { display: flex; flex-direction: column; min-height: 0; background: var(--canvas); border-right: 1px solid var(--line); }
.feature-picker-head, .feature-picker-head label, .feature-picker button, .feature-item, .feature-item label {
  display: flex; align-items: center;
}
.feature-picker-head {
  padding: 10px 14px 10px 19px; justify-content: space-between; font-size: 12px; color: var(--ink-muted);
}
.feature-picker-head label { gap: 10px; cursor: pointer; }
.feature-picker button { background: transparent; border: 0; color: inherit; font-size: inherit; text-align: left; gap: 5px; }
.feature-picker-head button { padding: 6px; color: var(--accent-dark); }
.feature-picker button:not(:disabled):hover { color: var(--accent-dark); }
.feature-picker input { margin: 0; width: 15px; height: 15px; accent-color: var(--accent-dark); cursor: pointer; }
.feature-items { padding: 0 8px 12px; overflow-y: auto; }
.feature-item { border-radius: 8px; margin-bottom: 3px; }
.feature-item:hover { background: var(--wash); }
.feature-item.active { background: var(--accent-soft); color: var(--accent-dark); box-shadow: inset 3px 0 var(--accent); }
.feature-item label { padding: 0 10px 0 11px; align-self: stretch; cursor: pointer; }
.feature-item button { flex: 1; padding: 10px 8px 10px 0; line-height: 1.55; min-width: 0; }
.feature-item span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.feature-items p { margin: 10px 11px 4px; font-size: 12px; color: var(--ink-muted); }
.feature-link { width: 100%; padding: 8px 10px; }
.feature-link code, .feature-link small, .feature-link svg { flex-shrink: 0; font-size: 11px; color: var(--ink-muted); }
.feature-link span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.feature-editor {
  display: grid;
  grid-template-rows: auto minmax(115px, 1.4fr) minmax(95px, 1fr);
  gap: 16px;
  padding: 18px 22px 22px;
  min-height: 0;
  overflow-y: auto;
}
.feature-fields { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr) 124px; }
.feature-editor label, .feature-priority { display: flex; flex-direction: column; gap: 7px; min-width: 0; color: var(--ink-muted); }
.feature-editor input, .feature-editor textarea, .feature-priority :deep(.app-select-trigger) {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  font-size: 13px;
  padding: 8px 10px;
  color: var(--ink);
  background: var(--paper);
}
.feature-editor input, .feature-priority :deep(.app-select-trigger) { height: 36px; }
.feature-editor textarea { flex: 1; resize: none; min-height: 0; line-height: 1.65; }
.feature-editor input:focus, .feature-editor textarea:focus { outline: 2px solid var(--accent-soft); border-color: var(--accent); }
.feature-message { display: grid; gap: 12px; place-content: center; justify-items: center; padding: 20px; color: var(--ink-muted); font-size: 13px; }
.feature-actions { align-items: center; }
.feature-actions span { margin-right: auto; font-size: 12px; color: var(--ink-muted); overflow-wrap: anywhere; }
.feature-actions span[role=alert] { color: var(--danger); }
.feature-actions .button { flex-shrink: 0; }
@media (max-width: 680px) {
  :global(.dialog-positioner.session-features-positioner) { padding: 8px; }
  :global(.dialog-content.session-features-dialog) { max-height: calc(100dvh - 16px); }
  :global(.session-features-dialog .dialog-header) { padding: 10px 12px; gap: 6px; }
  .feature-target { min-width: 0; gap: 4px; margin-right: 0; font-size: 12px; }
  .feature-target .reply-project { min-width: 0; }
  .feature-icon { display: none; }
  .feature-preview { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(95px, 27%) minmax(0, 1fr); height: 75dvh; }
  .feature-picker { border: 0; border-bottom: 1px solid var(--line); }
  .feature-picker-head { padding-block: 4px; }
  .feature-editor { padding: 12px; gap: 10px; }
  .feature-fields { grid-template-columns: minmax(0, 1fr) 109px; gap: 8px; }
  .feature-actions { flex-wrap: wrap; }
  .feature-actions span { display: none; }
  .feature-actions span[role=alert] { display: block; width: 100%; }
}
</style>

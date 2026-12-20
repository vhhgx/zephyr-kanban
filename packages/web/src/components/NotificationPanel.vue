<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Archive, Bell, Check, ChevronRight, MessageCircleQuestion, StickyNote, X } from '@lucide/vue'
import type { Card, MemoNotice, Project } from '@zephyr-kanban/core'
import { api, type ApprovalNotification, type PendingPlan } from '../api/client.ts'
import { cardCode } from '../card-code.ts'

type FilterKind = 'plan' | 'all' | 'answer' | 'acceptance' | 'review' | 'knowledge' | 'memo'
type NotificationItem = ApprovalNotification | { id: string; kind: 'answer'; card: Card; projectName: string }

const props = defineProps<{
  memos?: readonly MemoNotice[]
  answers?: readonly Card[]
  projects?: readonly Project[]
  answersOnly?: boolean
  reviewsOnly?: boolean
  plans?: readonly Card[]
}>()
const emit = defineEmits<{ close: []; open: [card: Card]; openMemo: [id: string]; changed: [] }>()
const approvals = ref<readonly ApprovalNotification[]>([])
const items = computed<NotificationItem[]>(() => {
  const names = new Map(props.projects?.map(project => [project.id, project.name]))
  const answers = (props.answers ?? []).map(card => ({
    id: 'answer:' + card.id, kind: 'answer' as const, card, projectName: names.get(card.projectId ?? '') ?? '未分配',
  }))
  if (props.answersOnly) return answers
  const plans = props.plans?.map(card => ({
    id: 'plan:' + card.id, kind: 'plan' as const, card, projectId: card.projectId!,
    projectName: names.get(card.projectId ?? '') ?? '未分配',
  })) ?? approvals.value.filter(item => item.kind === 'plan')
  const ids = new Set([...answers, ...plans].map(item => item.card.id))
  return [...plans, ...(props.reviewsOnly ? [] : answers),
    ...approvals.value.filter(item => item.kind !== 'plan' && !ids.has(item.card.id))]
})
const activeFilter = ref<FilterKind>('all')
const notices = computed(() => props.answersOnly || props.reviewsOnly ? [] : (props.memos ?? []))
const filteredMemos = computed(() => activeFilter.value === 'all' || activeFilter.value === 'memo' ? notices.value : [])
watch(notices, list => {
  if (!list.length && activeFilter.value === 'memo') activeFilter.value = 'all'
})
const selected = ref(new Map<string, PendingPlan>())
const selectedProject = computed(() => items.value.find(item => selected.value.has(item.card.id))?.card.projectId)
const selecting = ref(false)
const batchBusy = ref(false)
watch(activeFilter, () => {
  selecting.value = false
  selected.value.clear()
})
watch(items, list => {
  const pending = new Set(list.filter(item => item.kind === 'plan').map(item => item.card.id))
  for (const id of selected.value.keys()) if (!pending.has(id)) selected.value.delete(id)
})
const busyId = ref<string | null>(null)
const error = ref<string | null>(null)

function itemCategory(item: NotificationItem): Exclude<FilterKind, 'all'> {
  if (item.kind === 'plan') return 'plan'
  if (item.kind === 'answer') return 'answer'
  if (item.kind === 'acceptance') return 'acceptance'
  if (item.card.reviewKind === 'knowledge_change') return 'knowledge'
  return 'review'
}

const categoryCounts = computed(() => {
  const counts = { all: items.value.length + notices.value.length, plan: 0, answer: 0, acceptance: 0, review: 0, knowledge: 0, memo: notices.value.length }
  for (const item of items.value) counts[itemCategory(item)] += 1
  return counts
})

const filteredItems = computed(() => {
  if (activeFilter.value === 'all') return items.value
  return items.value.filter(item => itemCategory(item) === activeFilter.value)
})

const categoryLabels = {
  all: '全部',
  plan: '计划审批',
  answer: '待回答',
  acceptance: '人工验收',
  review: '文档审阅',
  knowledge: '知识修改',
  memo: '备忘',
} satisfies Record<FilterKind, string>

async function load(): Promise<void> {
  try { approvals.value = await api.notifications() }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '通知加载失败' }
}

async function approve(item: ApprovalNotification): Promise<void> {
  busyId.value = item.id
  error.value = null
  try {
    await api.approve(item.card.id)
    await load()
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '审批失败'
  } finally {
    busyId.value = null
  }
}

async function dismiss(item: ApprovalNotification): Promise<void> {
  busyId.value = item.id
  error.value = null
  try {
    await api.archiveCard(item.card.id)
    await load()
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '忽略归档失败'
  } finally {
    busyId.value = null
  }
}

async function togglePlan(card: Card) {
  if (selected.value.delete(card.id)) return
  if (selectedProject.value && selectedProject.value !== card.projectId) return
  batchBusy.value = true
  error.value = null
  try {
    const { pendingPlan } = await api.card(card.id)
    if (!pendingPlan?.steps.length) throw new Error('计划已更新，请刷新后再选择')
    if (selecting.value && items.value.some(item => item.kind === 'plan' && item.card.id === card.id))
      selected.value.set(card.id, pendingPlan)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取计划'
  } finally {
    batchBusy.value = false
  }
}

async function approveSelected() {
  if (batchBusy.value || !selected.value.size) return
  batchBusy.value = true
  error.value = null
  try {
    const expected = Object.fromEntries([...selected.value].map(([id, plan]) => [id, plan.since]))
    await api.decidePlans(expected, { action: 'approve' })
    selecting.value = false
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '批量审批失败'
  } finally {
    selected.value.clear()
    batchBusy.value = false
    emit('changed')
    await load()
  }
}

function notificationTitle(card: Card): string {
  if (card.reviewKind === 'document' && /[|｜│]/.test(card.title)) {
    const last = card.title.split(/[|｜│]/).pop()?.trim()
    if (last) return last
  }
  return card.title
}

let refreshTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  if (props.answersOnly) return
  void load()
  // 面板打开期间轮询：新审批项无需手动刷新即可出现（补齐实时性缺口）。
  refreshTimer = setInterval(() => { void load() }, 5_000)
})
onBeforeUnmount(() => { if (refreshTimer !== undefined) clearInterval(refreshTimer) })
</script>

<template>
  <Dialog.Root open :modal="false" @open-change="event => { if (!event.open) emit('close') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Positioner class="notification-positioner">
        <div class="notification-dismiss" aria-hidden="true" @pointerdown.stop.prevent @click.stop.prevent="emit('close')" />
        <Dialog.Content class="notification-panel">
          <header class="notification-header">
            <div class="notification-header-left">
              <Dialog.Title class="notification-title">
                <MessageCircleQuestion v-if="answersOnly" :size="17" />
                <Bell v-else :size="17" :stroke-width="2.2" />
                <span>{{ answersOnly ? '待回答' : reviewsOnly ? '待审阅' : '待确认' }}</span>
                <span class="notification-count-pill">{{ categoryCounts.all }}</span>
              </Dialog.Title>
            </div>
            <Dialog.CloseTrigger class="icon-button notification-close" aria-label="关闭通知" title="关闭"><X :size="16" /></Dialog.CloseTrigger>
          </header>

          <div v-if="!answersOnly && categoryCounts.all > 0" class="notification-tabs" role="tablist" aria-label="待确认分类">
            <button
              v-for="(label, key) in categoryLabels"
              :key="key"
              v-show="!(reviewsOnly && key === 'answer') && (key !== 'memo' || notices.length)"
              type="button"
              role="tab"
              class="notification-tab"
              :class="{ active: activeFilter === key }"
              :aria-selected="activeFilter === key"
              @click="activeFilter = key"
            >
              <span>{{ label }}</span>
              <small v-if="categoryCounts[key] > 0">{{ categoryCounts[key] }}</small>
            </button>
          </div>

          <div v-if="reviewsOnly && activeFilter === 'plan' && (categoryCounts.plan > 1 || selecting)" class="batch-plans">
            <button class="button button-secondary" type="button" :disabled="batchBusy" @click="selecting = !selecting; selected.clear()">
              {{ selecting ? '取消选择' : '批量审批' }}
            </button>
            <template v-if="selecting">
              <small>仅限同一项目</small>
              <button class="button button-primary" type="button" :disabled="batchBusy || !selected.size" @click="approveSelected">
                批准选中计划（{{ selected.size }}）
              </button>
            </template>
          </div>
          <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
          <ol v-if="filteredItems.length || filteredMemos.length" class="notification-list">
            <li v-for="item in filteredItems" :key="item.id" :data-kind="itemCategory(item)">
              <input v-if="selecting && item.kind === 'plan'" type="checkbox" :aria-label="'选择 ' + cardCode(item.card)"
                :checked="selected.has(item.card.id)" :disabled="batchBusy || (!!selectedProject && selectedProject !== item.card.projectId)"
                @click.prevent="togglePlan(item.card)" />
              <button class="notification-copy" type="button" @click="emit('open', item.card)">
                <span>
                  <small>
                    <i class="kind-pill" :data-kind="itemCategory(item)">
                      {{ categoryLabels[itemCategory(item)] }}
                    </i>
                    <code v-if="item.kind === 'answer' || item.kind === 'plan'">{{ cardCode(item.card) }}</code>
                    <span class="notification-project">{{ item.projectName }}</span>
                  </small>
                  <strong>{{ notificationTitle(item.card) }}</strong>
                  <small v-if="item.kind === 'acceptance' && item.card.sourceCardId">进入试运行与验收</small>
                  <small v-if="item.kind === 'plan'">{{ item.card.phaseNote || '确认执行范围后继续' }}</small>
                  <small v-if="selected.has(item.card.id)" class="selected-scope">
                    {{ selected.get(item.card.id)?.branch || '项目目录' }} · {{ selected.get(item.card.id)?.steps.flatMap(step => step.scope).join('、') || '未指定文件' }}
                  </small>
                </span>
                <ChevronRight v-if="item.kind === 'answer' || item.kind === 'plan' || item.kind === 'acceptance'" :size="16" aria-hidden="true" />
              </button>
              <div v-if="item.kind !== 'answer' && item.kind !== 'plan' && item.kind !== 'acceptance'" class="notification-item-actions">
                <button
                  v-if="item.kind === 'review'"
                  class="icon-button dismiss-icon"
                  type="button"
                  title="无需审阅，直接归档"
                  aria-label="无需审阅，直接归档"
                  :disabled="busyId === item.id"
                  @click="dismiss(item)"
                >
                  <Archive :size="14" />
                </button>
                <button
                  class="icon-button success-icon"
                  type="button"
                  title="确认通过"
                  aria-label="确认通过"
                  :disabled="busyId === item.id"
                  @click="approve(item)"
                >
                  <Check :size="15" />
                </button>
              </div>
            </li>
            <li v-for="note in filteredMemos" :key="'memo:' + note.id" data-kind="memo">
              <button class="notification-copy" type="button" @click="emit('openMemo', note.id)">
                <span>
                  <small><StickyNote :size="12" />备忘 · {{ new Date(note.createdAt).toLocaleString() }}</small>
                  <strong>{{ note.title }}</strong>
                </span>
                <ChevronRight :size="16" aria-hidden="true" />
              </button>
            </li>
          </ol>
          <p v-else-if="answersOnly || activeFilter === 'answer'" class="empty-notifications">当前没有待回答的卡片</p>
          <p v-else class="empty-notifications">{{ items.length === 0 ? '当前没有待确认事项' : '该分类下没有待确认事项' }}</p>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

<style scoped>
.batch-plans { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 9px 14px; background: var(--canvas); }
.batch-plans small { color: var(--ink-muted); margin-right: auto; }
.batch-plans .button { min-height: 28px; font-size: 12px; padding: 5px 8px; }
.notification-list input[type="checkbox"] { margin-left: 18px; accent-color: var(--accent); }
.notification-list .selected-scope { white-space: normal; overflow-wrap: anywhere; }
.notification-list li[data-kind="plan"] { padding: 0; }
.notification-list li[data-kind="plan"]::before { background: #ca7309; }
[data-kind="plan"] .notification-copy { align-items: center; gap: 8px; padding: 11px 16px 11px 18px; }
.notification-panel .kind-pill[data-kind="plan"] { background: #fff1d6; color: #994607; }
.notification-list li[data-kind="answer"] { padding: 0; }
.notification-list li[data-kind="answer"]::before { background: var(--c-req); }
[data-kind="answer"] .notification-copy { align-items: center; gap: 8px; padding: 11px 16px 11px 18px; }
.kind-pill[data-kind="answer"] { background: #eaf2ff; color: #1d4ed8; }
.notification-tabs { flex-wrap: wrap; padding-inline: 10px; }
.notification-tab { padding-inline: 7px; }
</style>

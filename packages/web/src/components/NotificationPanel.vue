<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Archive, Bell, Check, StickyNote, X } from '@lucide/vue'
import type { Card } from '@zephyr-kanban/core'
import { api, type ApprovalNotification } from '../api/client.ts'

type FilterKind = 'all' | 'acceptance' | 'review' | 'knowledge'

const props = defineProps<{ memos?: readonly Card[] }>()
const emit = defineEmits<{ close: []; open: [card: Card]; changed: [] }>()
const items = ref<readonly ApprovalNotification[]>([])
const activeFilter = ref<FilterKind>('all')
const busyId = ref<string | null>(null)
const error = ref<string | null>(null)

function itemCategory(item: ApprovalNotification): Exclude<FilterKind, 'all'> {
  if (item.kind === 'acceptance') return 'acceptance'
  if (item.card.reviewKind === 'knowledge_change') return 'knowledge'
  return 'review'
}

const categoryCounts = computed(() => {
  const counts = { all: items.value.length, acceptance: 0, review: 0, knowledge: 0 }
  for (const item of items.value) counts[itemCategory(item)] += 1
  return counts
})

const filteredItems = computed(() => {
  if (activeFilter.value === 'all') return items.value
  return items.value.filter(item => itemCategory(item) === activeFilter.value)
})

const FILTER_TABS: readonly { key: FilterKind; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'acceptance', label: '人工验收' },
  { key: 'review', label: '文档审阅' },
  { key: 'knowledge', label: '知识修改' },
]

async function load(): Promise<void> {
  try { items.value = await api.notifications() }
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

function notificationTitle(card: Card): string {
  if (card.reviewKind === 'document' && /[|｜│]/.test(card.title)) {
    const last = card.title.split(/[|｜│]/).pop()?.trim()
    if (last) return last
  }
  return card.title
}

let refreshTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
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
                <Bell :size="17" :stroke-width="2.2" />
                <span>待确认</span>
                <span class="notification-count-pill">{{ items.length }}</span>
              </Dialog.Title>
            </div>
            <Dialog.CloseTrigger class="icon-button notification-close" aria-label="关闭通知" title="关闭"><X :size="16" /></Dialog.CloseTrigger>
          </header>

          <div v-if="items.length > 0" class="notification-tabs" role="tablist" aria-label="待确认分类">
            <button
              v-for="tab in FILTER_TABS"
              :key="tab.key"
              type="button"
              role="tab"
              class="notification-tab"
              :class="{ active: activeFilter === tab.key }"
              :aria-selected="activeFilter === tab.key"
              @click="activeFilter = tab.key"
            >
              <span>{{ tab.label }}</span>
              <small v-if="categoryCounts[tab.key] > 0">{{ categoryCounts[tab.key] }}</small>
            </button>
          </div>

          <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
          <ol v-if="filteredItems.length" class="notification-list">
            <li v-for="item in filteredItems" :key="item.id" :data-kind="itemCategory(item)">
              <button class="notification-copy" type="button" @click="emit('open', item.card)">
                <span>
                  <small>
                    <i class="kind-pill" :data-kind="itemCategory(item)">
                      {{ item.kind === 'acceptance' ? '人工验收' : item.card.reviewKind === 'knowledge_change' ? '知识修改' : '文档审阅' }}
                    </i>
                    <span class="notification-project">{{ item.projectName }}</span>
                  </small>
                  <strong>{{ notificationTitle(item.card) }}</strong>
                </span>
              </button>
              <div class="notification-item-actions">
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
          </ol>
          <p v-else class="empty-notifications">{{ items.length === 0 ? '当前没有待确认事项' : '该分类下没有待确认事项' }}</p>
          <section v-if="props.memos !== undefined && props.memos.length > 0" class="memo-notifications">
            <p class="eyebrow">备忘 · {{ props.memos.length }}</p>
            <ol class="notification-list">
              <li v-for="card in props.memos" :key="card.id" data-kind="memo">
                <button class="notification-copy" type="button" @click="emit('open', card)">
                  <span>
                    <small><StickyNote :size="12" /> {{ new Date(card.createdAt).toLocaleString() }}</small>
                    <strong>{{ card.title }}</strong>
                  </span>
                </button>
              </li>
            </ol>
          </section>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

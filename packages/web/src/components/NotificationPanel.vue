<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Bell, Check, FileCheck2, StickyNote, X } from '@lucide/vue'
import type { Card } from '@zephyr-kanban/core'
import { api, type ApprovalNotification } from '../api/client.ts'

const props = defineProps<{ memos?: readonly Card[] }>()
const emit = defineEmits<{ close: []; open: [card: Card]; changed: [] }>()
const items = ref<readonly ApprovalNotification[]>([])
const busyId = ref<string | null>(null)
const error = ref<string | null>(null)

async function load(): Promise<void> {
  try { items.value = await api.notifications() }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '通知加载失败' }
}

async function approve(item: ApprovalNotification): Promise<void> {
  busyId.value = item.id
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
      <Dialog.Positioner class="notification-positioner" @click.self="emit('close')">
        <div class="notification-dismiss" aria-hidden="true" @pointerdown="emit('close')" />
        <Dialog.Content class="notification-panel">
          <header class="notification-header">
            <div class="notification-header-left">
              <span class="eyebrow">ACTION REQUIRED / {{ items.length }}</span>
              <Dialog.Title class="notification-title"><Bell :size="20" :stroke-width="2.5" />待确认</Dialog.Title>
            </div>
            <Dialog.CloseTrigger class="icon-button notification-close" aria-label="关闭通知" title="关闭"><X :size="16" /></Dialog.CloseTrigger>
          </header>
          <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
          <ol v-if="items.length" class="notification-list">
            <li v-for="item in items" :key="item.id">
              <button class="notification-copy" type="button" @click="emit('open', item.card)">
                <div class="notification-icon"><FileCheck2 :size="18" /></div>
                <span>
                  <small>{{ item.projectName }}<i class="kind-pill" :data-kind="item.kind === 'acceptance' ? 'acceptance' : item.card.reviewKind === 'knowledge_change' ? 'knowledge' : 'review'">{{ item.kind === 'acceptance' ? '人工验收' : item.card.reviewKind === 'knowledge_change' ? '知识修改' : '文档审阅' }}</i></small>
                  <strong>{{ item.card.title }}</strong>
                </span>
              </button>
              <button class="icon-button success-icon" type="button" title="直接通过" aria-label="直接通过" :disabled="busyId === item.id" @click="approve(item)">
                <Check :size="15" />
              </button>
            </li>
          </ol>
          <p v-else class="empty-notifications">当前没有待确认事项</p>
          <section v-if="props.memos !== undefined && props.memos.length > 0" class="memo-notifications">
            <p class="eyebrow">MEMO / {{ props.memos.length }}</p>
            <ol class="notification-list">
              <li v-for="card in props.memos" :key="card.id">
                <button class="notification-copy" type="button" @click="emit('open', card)">
                  <div class="notification-icon"><StickyNote :size="18" /></div>
                  <span><small>添加了一条新的备忘 · {{ new Date(card.createdAt).toLocaleString() }}</small><strong>{{ card.title }}</strong></span>
                </button>
              </li>
            </ol>
          </section>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

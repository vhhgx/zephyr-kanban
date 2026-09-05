<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import {
  Check,
  CircleStop,
  Clock3,
  MessageSquarePlus,
  RotateCcw,
  Send,
  X,
} from '@lucide/vue'
import type { Card } from '@zephyr-kanban/core'
import { api, type CardDetail } from '../api/client.ts'

const props = defineProps<{ card: Card }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const detail = ref<CardDetail | null>(null)
const html = ref('')
const comment = ref('')
const rejection = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
const tab = ref<'content' | 'activity'>('content')

const canReview = computed(() => detail.value?.card.columnKey === 'review'
  || (detail.value?.card.type === 'acceptance' && detail.value.card.columnKey === 'test'))
const activeExecution = computed(() => detail.value?.executions.some(item => item.status === 'pending' || item.status === 'running') ?? false)

async function load(): Promise<void> {
  error.value = null
  try {
    detail.value = await api.card(props.card.id)
    html.value = await api.renderMarkdown(detail.value.card.body || '_暂无正文_')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取卡片'
  }
}

async function action(operation: () => Promise<void>): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    await operation()
    await load()
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '操作失败'
  } finally {
    busy.value = false
  }
}

async function addComment(sendToAgent: boolean): Promise<void> {
  const value = comment.value.trim()
  if (value === '') return
  await action(async () => {
    await api.addComment(props.card.id, value)
    if (sendToAgent) await api.continueCard(props.card.id)
    comment.value = ''
  })
}

async function reject(): Promise<void> {
  const value = rejection.value.trim()
  if (value === '') {
    error.value = '驳回前需要填写返工意见'
    return
  }
  await action(async () => {
    await api.reject(props.card.id, value)
    rejection.value = ''
  })
}

onMounted(load)
</script>

<template>
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('close') }">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="detail-positioner">
        <Dialog.Content class="detail-panel">
          <header class="detail-header">
            <div>
              <span class="eyebrow">{{ card.type.toUpperCase() }} / {{ card.id.slice(0, 8) }}</span>
              <Dialog.Title>{{ card.title }}</Dialog.Title>
            </div>
            <Dialog.CloseTrigger class="icon-button" aria-label="关闭卡片详情" title="关闭">
              <X :size="18" />
            </Dialog.CloseTrigger>
          </header>

          <div class="detail-tabs" role="tablist" aria-label="卡片详情视图">
            <button type="button" :class="{ active: tab === 'content' }" @click="tab = 'content'">内容与评论</button>
            <button type="button" :class="{ active: tab === 'activity' }" @click="tab = 'activity'">执行记录</button>
          </div>

          <p v-if="error" class="inline-error detail-error" role="alert">{{ error }}</p>
          <div v-if="detail && tab === 'content'" class="detail-scroll">
            <section class="document-section">
              <div class="vp-doc" v-html="html" />
            </section>
            <section v-if="detail.card.acceptanceCriteria" class="criteria-section">
              <h3>验收标准</h3>
              <p>{{ detail.card.acceptanceCriteria }}</p>
            </section>
            <section class="comments-section">
              <h3>补充指令</h3>
              <ol v-if="detail.comments.length" class="comment-list">
                <li v-for="item in detail.comments" :key="item.id">
                  <span>{{ item.author }}</span>
                  <p>{{ item.body }}</p>
                </li>
              </ol>
              <p v-else class="muted-copy">尚无补充指令</p>
              <textarea v-model="comment" rows="3" maxlength="32768" placeholder="补充上下文或给 Agent 的指令" />
              <div class="inline-actions">
                <button class="button button-secondary" type="button" :disabled="busy || !comment.trim()" @click="addComment(false)">
                  <MessageSquarePlus :size="15" /> 保存评论
                </button>
                <button class="button button-primary" type="button" :disabled="busy || !comment.trim()" @click="addComment(true)">
                  <Send :size="15" /> 发给 Agent
                </button>
              </div>
            </section>
            <section v-if="canReview" class="approval-section">
              <h3>{{ detail.card.type === 'acceptance' ? '人工验收' : '文档审阅' }}</h3>
              <textarea v-model="rejection" rows="3" placeholder="驳回时填写返工意见" />
              <div class="approval-actions">
                <button class="button button-danger" type="button" :disabled="busy" @click="reject">
                  <RotateCcw :size="17" /> 驳回返工
                </button>
                <button class="button button-success" type="button" :disabled="busy" @click="action(() => api.approve(card.id))">
                  <Check :size="18" /> {{ detail.card.type === 'acceptance' ? '验收通过' : '审阅通过' }}
                </button>
              </div>
            </section>
          </div>

          <div v-else-if="detail" class="detail-scroll execution-view">
            <button v-if="activeExecution" class="button button-danger stop-action" type="button" :disabled="busy" @click="action(() => api.stopCard(card.id))">
              <CircleStop :size="16" /> 停止当前执行
            </button>
            <ol v-if="detail.executions.length" class="execution-list">
              <li v-for="execution in detail.executions" :key="execution.id">
                <header>
                  <strong>{{ execution.adapterType }}</strong>
                  <span :data-status="execution.status">{{ execution.status }}</span>
                </header>
                <p>{{ execution.resultSummary || 'Agent 正在执行，等待结果。' }}</p>
                <footer>
                  <span><Clock3 :size="13" /> {{ new Date(execution.startedAt).toLocaleString() }}</span>
                  <span>IN {{ execution.inputTokens ?? 0 }} / OUT {{ execution.outputTokens ?? 0 }}</span>
                </footer>
              </li>
            </ol>
            <p v-else class="muted-copy">这张卡片还没有执行记录</p>
          </div>
          <div v-else class="detail-loading">正在读取卡片上下文</div>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

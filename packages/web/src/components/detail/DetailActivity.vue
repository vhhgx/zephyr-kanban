<script setup lang="ts">
import { ArrowRightLeft, ChevronRight, CircleStop, History, RotateCcw } from '@lucide/vue'
import type { Execution } from '@zephyr-kanban/core'
import type { ActivityItem } from './activity.ts'
import DetailActivityFeed from './DetailActivityFeed.vue'

defineProps<{
  items: readonly ActivityItem[]
  preview: readonly ActivityItem[]
  failedExecution: Execution | null
  sandboxIssue: boolean
  canRetry: boolean
  activeExecution: boolean
  busy: boolean
}>()
const emit = defineEmits<{
  'toggle-all': []
  retry: []
  'retry-adapter': []
  stop: []
  'open-detail': [item: ActivityItem]
}>()

function toggleActivityPopover(): void {
  emit('toggle-all')
}

function retryExecution(): void {
  emit('retry')
}

function toggleRetryAdapter(): void {
  emit('retry-adapter')
}
</script>

<template>
            <section class="activity-tab" data-detail-section="activity">
              <div class="activity-head">
                <h3><History :size="14" /> 动态</h3>
                <button v-if="items.length > 3" class="activity-all" type="button" @click="toggleActivityPopover">
                  全部 {{ items.length }} 条
                  <ChevronRight :size="13" />
                </button>
              </div>
              <div v-if="failedExecution" class="execution-failure" role="alert">
                <div class="execution-failure-text">
                  <strong>最近一次执行失败</strong>
                  <p>{{ failedExecution.resultSummary || 'Agent 进程异常退出，未产出结果。' }}</p>
                </div>
                <div class="execution-failure-actions">
                  <button class="button button-secondary" type="button" :disabled="busy" @click="retryExecution"><RotateCcw :size="14" /> 原样重试</button>
                  <button class="button button-primary" type="button" :disabled="busy" @click="toggleRetryAdapter"><ArrowRightLeft :size="14" /> 换 CLI 重试</button>
                </div>
              </div>
              <div v-if="sandboxIssue" class="execution-hint" role="note">
                检测到沙箱（bwrap）故障：当前环境不支持 codex 的 workspace-write 沙箱，所有写入都会被拒绝。解决：在「设置 → Codex 执行沙箱」改为 danger-full-access 后重启服务；或在支持用户命名空间的环境中运行。
              </div>
              <div v-if="canRetry && !failedExecution" class="retry-actions">
                <button class="button button-secondary retry-action" type="button" :disabled="busy" @click="retryExecution"><RotateCcw :size="14" /> 重新执行</button>
                <button class="button button-secondary" type="button" :disabled="busy" @click="toggleRetryAdapter"><ArrowRightLeft :size="14" /> 换 CLI 重试</button>
              </div>
              <button v-if="activeExecution" class="button button-danger stop-action" type="button" :disabled="busy" @click="emit('stop')"><CircleStop :size="16" /> 停止当前执行</button>
              <DetailActivityFeed v-if="preview.length" :items="preview" @open="emit('open-detail', $event)" />
              <p v-else class="muted-copy">尚无人工或 Agent 操作记录</p>
            </section>
</template>

<script setup lang="ts">
import { ArrowRightLeft, ChevronRight, RotateCcw } from '@lucide/vue'
import type { Execution } from '@zephyr-kanban/core'
import type { ActivityItem } from './activity.ts'
import DetailActivityFeed from './DetailActivityFeed.vue'

// failedExecution / activeExecution 保持声明（接口名不变）：失败横幅与停止按钮已按原型
// 移到浮窗顶部的 Panel 级横幅（CardDetailPanel.vue），这里只负责动态列表与重试入口。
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
                <div class="detail-side-title">动态</div>
                <button v-if="items.length > 3" class="activity-all" type="button" @click="toggleActivityPopover">
                  全部 {{ items.length }} 条
                  <ChevronRight :size="13" />
                </button>
              </div>
              <div v-if="sandboxIssue" class="execution-hint" role="note">
                检测到沙箱（bwrap）故障：当前环境不支持 codex 的 workspace-write 沙箱，所有写入都会被拒绝。解决：在「设置 → Codex 执行沙箱」改为 danger-full-access 后重启服务；或在支持用户命名空间的环境中运行。
              </div>
              <div v-if="canRetry && !failedExecution" class="retry-actions">
                <button class="button button-secondary retry-action" type="button" :disabled="busy" @click="retryExecution"><RotateCcw :size="14" /> 重新执行</button>
                <button class="button button-secondary" type="button" :disabled="busy" @click="toggleRetryAdapter"><ArrowRightLeft :size="14" /> 换 CLI 重试</button>
              </div>
              <DetailActivityFeed v-if="preview.length" :items="preview" @open="emit('open-detail', $event)" />
              <p v-else class="muted-copy">尚无人工或 Agent 操作记录</p>
            </section>
</template>

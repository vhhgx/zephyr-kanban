<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ArrowRightLeft, Bot } from '@lucide/vue'
import type { Card } from '@zephyr-kanban/core'
import { api, type RuntimeInfo } from '../api/client.ts'
import { adapterName, preferredPermissionMode } from '../agent-options.ts'
import { useAgentSelection } from '../agent-selection.ts'
import BaseDialog from './BaseDialog.vue'
import AppSelect from './AppSelect.vue'

const props = defineProps<{ card: Card; failedAdapterType: string | null; writeSince?: number | undefined }>()
const emit = defineEmits<{ close: []; retried: [] }>()
const runtime = ref<RuntimeInfo | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)

// 推荐切换目标：优先未失败且可用的其它 CLI
const { adapterType, permissionMode, adapter, adapterOptions, permissionOptions } = useAgentSelection(runtime, 'write')
const failedLabel = computed(() => props.failedAdapterType === null ? '上一次执行' : adapterName(props.failedAdapterType))

onMounted(async () => {
  try {
    runtime.value = await api.runtime()
    const available = runtime.value.adapters.filter(item => item.available)
    // 默认选一个与失败 CLI 不同的可用项，避免默认又落回配额耗尽的 CLI
    const preferred = available.find(item => props.writeSince !== undefined
      ? item.type === props.failedAdapterType : item.type !== props.failedAdapterType) ?? available[0]
    adapterType.value = preferred?.type ?? ''
    if (preferred !== undefined && preferred !== null) permissionMode.value = preferredPermissionMode(preferred, 'write')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取 Agent 配置'
  }
})

async function submit(): Promise<void> {
  if (busy.value || adapter.value === null) return
  busy.value = true
  error.value = null
  try {
    if (props.writeSince !== undefined) {
      await api.retryBlockedCard(props.card.id, {
        adapterType: adapterType.value, permissionMode: permissionMode.value, expectedSince: props.writeSince,
      })
    } else await api.continueCard(props.card.id, {
      adapterType: adapterType.value,
      ...(permissionMode.value && permissionMode.value !== 'default' ? { permissionMode: permissionMode.value } : {}),
    })
    emit('retried')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '重试启动失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <BaseDialog
    :open="true"
    :title="writeSince !== undefined ? '调整写入权限并重试' : '换一个 CLI 重试'"
    :eyebrow="writeSince !== undefined ? 'RETRY DEVELOPMENT' : 'RETRY WITH ANOTHER CLI'"
    content-class="retry-adapter-dialog"
    body-tag="section"
    @close="emit('close')"
  >
    <div class="execution-target"><Bot :size="19" /><span><strong>{{ card.title }}</strong><small>{{ failedLabel }} {{ writeSince !== undefined ? ' 未能写入项目文件' : ' 执行失败，换用其它 CLI 重新执行' }}</small></span></div>
    <p v-if="writeSince !== undefined" class="retry-note">使用新会话继续原开发任务，保留分支和进度。如果已在其他会话修复，可先关闭弹窗，在卡片中复查。</p>
    <p v-else class="retry-note"><ArrowRightLeft :size="14" /> 切换后不会续用原 CLI 的会话（上下文由卡片与项目知识重新注入），原 CLI 的排队与待重试任务会被取消。</p>
    <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
    <div class="form-grid">
      <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" :disabled="busy" aria-label="CLI Agent" /></label>
      <label>权限模式<AppSelect v-model="permissionMode" :options="permissionOptions" :disabled="busy" aria-label="权限模式" /></label>
    </div>
    <template #actions>
      <footer class="dialog-actions">
        <button class="button button-secondary" type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button class="button button-primary" type="button" :disabled="busy || !adapter?.available || (writeSince !== undefined && ['', 'read-only', 'plan'].includes(permissionMode))" @click="submit"><ArrowRightLeft :size="16" /> {{ busy ? '正在重试…' : `用 ${adapterName(adapterType)} 重试` }}</button>
      </footer>
    </template>
  </BaseDialog>
</template>

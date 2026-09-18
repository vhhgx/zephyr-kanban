<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { ArrowRightLeft, Bot, X } from '@lucide/vue'
import type { Card } from '@zephyr-kanban/core'
import { api, type RuntimeInfo } from '../api/client.ts'
import { adapterName, adapterSelectOptions, permissionSelectOptions, preferredPermissionMode } from '../agent-options.ts'
import AppSelect from './AppSelect.vue'

const props = defineProps<{ card: Card; failedAdapterType: string | null }>()
const emit = defineEmits<{ close: []; retried: [] }>()
const runtime = ref<RuntimeInfo | null>(null)
const adapterType = ref('')
const permissionMode = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

const adapter = computed(() => runtime.value?.adapters.find(item => item.type === adapterType.value) ?? null)
const permissionOptions = computed(() => permissionSelectOptions(adapter.value))
// 推荐切换目标：优先未失败且可用的其它 CLI
const adapterOptions = computed(() => adapterSelectOptions(runtime.value))
const failedLabel = computed(() => props.failedAdapterType === null ? '上一次执行' : adapterName(props.failedAdapterType))

onMounted(async () => {
  try {
    runtime.value = await api.runtime()
    const available = runtime.value.adapters.filter(item => item.available)
    // 默认选一个与失败 CLI 不同的可用项，避免默认又落回配额耗尽的 CLI
    const preferred = available.find(item => item.type !== props.failedAdapterType) ?? available[0]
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
    await api.continueCard(props.card.id, {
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
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('close') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner" @click.self="emit('close')">
        <Dialog.Content class="dialog-content retry-adapter-dialog">
          <header class="dialog-header">
            <div><span class="eyebrow">RETRY WITH ANOTHER CLI</span><Dialog.Title>换一个 CLI 重试</Dialog.Title></div>
            <Dialog.CloseTrigger class="icon-button" aria-label="关闭" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
          </header>
          <section class="dialog-body">
            <div class="execution-target"><Bot :size="19" /><span><strong>{{ card.title }}</strong><small>{{ failedLabel }} 执行失败，换用其它 CLI 重新执行</small></span></div>
            <p class="retry-note"><ArrowRightLeft :size="14" /> 切换后不会续用原 CLI 的会话（上下文由卡片与项目知识重新注入），原 CLI 的排队与待重试任务会被取消。</p>
            <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
            <div class="form-grid">
              <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" :disabled="busy" aria-label="CLI Agent" /></label>
              <label>权限模式<AppSelect v-model="permissionMode" :options="permissionOptions" :disabled="busy" aria-label="权限模式" /></label>
            </div>
          </section>
          <footer class="dialog-actions">
            <button class="button button-secondary" type="button" :disabled="busy" @click="emit('close')">取消</button>
            <button class="button button-primary" type="button" :disabled="busy || !adapter?.available" @click="submit"><ArrowRightLeft :size="16" /> {{ busy ? '正在重试…' : `用 ${adapterName(adapterType)} 重试` }}</button>
          </footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

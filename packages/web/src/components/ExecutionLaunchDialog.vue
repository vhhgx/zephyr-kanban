<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Bot, Play, X } from '@lucide/vue'
import type { AgentRunOptions, Card, Project } from '@zephyr-kanban/core'
import { api, type RuntimeInfo } from '../api/client.ts'
import { adapterSelectOptions, permissionSelectOptions, preferredPermissionMode } from '../agent-options.ts'
import AppSelect from './AppSelect.vue'

const props = defineProps<{ card: Card; project: Project }>()
const emit = defineEmits<{ cancel: []; confirm: [options: AgentRunOptions] }>()
const runtime = ref<RuntimeInfo | null>(null)
const adapterType = ref('')
const permissionMode = ref('')
const error = ref<string | null>(null)
const adapter = computed(() => runtime.value?.adapters.find(item => item.type === adapterType.value) ?? null)
const adapterOptions = computed(() => adapterSelectOptions(runtime.value))
const permissionOptions = computed(() => permissionSelectOptions(adapter.value))

watch(adapter, value => {
  if (value !== null && !value.permissionModes.includes(permissionMode.value)) permissionMode.value = preferredPermissionMode(value, 'write')
})

onMounted(async () => {
  try {
    runtime.value = await api.runtime()
    adapterType.value = runtime.value.adapters.find(item => item.available && item.type === props.card.sessionAdapterType)?.type
      ?? runtime.value.adapters.find(item => item.available && item.type === runtime.value?.defaultAdapter)?.type
      ?? runtime.value.adapters.find(item => item.available)?.type
      ?? ''
  } catch (cause) { error.value = cause instanceof Error ? cause.message : '无法读取 Agent 配置' }
})

function confirm(): void {
  emit('confirm', {
    ...(adapterType.value ? { adapterType: adapterType.value } : {}),
    ...(permissionMode.value && permissionMode.value !== 'default' ? { permissionMode: permissionMode.value } : {}),
  })
}
</script>

<template>
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('cancel') }">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner execution-launch-positioner">
        <Dialog.Content class="dialog-content execution-launch-dialog">
          <header class="dialog-header"><div><span class="eyebrow">EXECUTION AUTHORIZATION</span><Dialog.Title>选择 Agent 并开始开发</Dialog.Title></div><button class="icon-button" type="button" aria-label="取消执行" title="关闭" @click="emit('cancel')"><X :size="18" /></button></header>
          <div class="execution-target"><Bot :size="19" /><span><strong>{{ card.title }}</strong><small>{{ project.name }} · {{ project.path }}</small></span></div>
          <p v-if="error" class="inline-error">{{ error }}</p>
          <div class="form-grid">
            <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="CLI Agent" /></label>
            <label>权限模式<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限模式" /></label>
          </div>
          <footer class="dialog-actions"><button class="button button-secondary" type="button" @click="emit('cancel')">取消</button><button class="button button-primary" type="button" :disabled="!adapter?.available" @click="confirm"><Play :size="16" /> 确认并启动</button></footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

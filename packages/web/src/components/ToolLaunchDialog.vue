<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Bot, Play, TerminalSquare, X } from '@lucide/vue'
import type { Project } from '@zephyr-kanban/core'
import { api, type RuntimeInfo } from '../api/client.ts'
import { adapterName, adapterSelectOptions, permissionSelectOptions, preferredPermissionMode } from '../agent-options.ts'
import AppSelect from './AppSelect.vue'

export interface ToolLaunchInput {
  readonly projectId: string
  readonly adapterType?: string
  readonly permissionMode?: string
}

const props = defineProps<{
  kind: 'terminal' | 'agent'
  projects: readonly Project[]
  initialProjectId: string | null
}>()
const emit = defineEmits<{ cancel: []; launch: [input: ToolLaunchInput] }>()

const projectId = ref(props.initialProjectId ?? props.projects[0]?.id ?? '')
const runtime = ref<RuntimeInfo | null>(null)
const adapterType = ref('')
const permissionMode = ref('')
const loading = ref(props.kind === 'agent')
const error = ref<string | null>(null)

const project = computed(() => props.projects.find(item => item.id === projectId.value) ?? null)
const adapter = computed(() => runtime.value?.adapters.find(item => item.type === adapterType.value) ?? null)
const projectOptions = computed(() => props.projects.map(item => ({ value: item.id, label: item.name, hint: item.path })))

watch(adapter, value => {
  if (value !== null && !value.permissionModes.includes(permissionMode.value)) {
    permissionMode.value = preferredPermissionMode(value, 'write')
  }
})

onMounted(async () => {
  if (props.kind !== 'agent') return
  try {
    runtime.value = await api.runtime()
    adapterType.value = runtime.value.adapters.find(item => item.available && item.type === runtime.value?.defaultAdapter)?.type
      ?? runtime.value.adapters.find(item => item.available)?.type
      ?? runtime.value.adapters[0]?.type
      ?? ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取 Agent CLI 状态'
  } finally {
    loading.value = false
  }
})

function launch(): void {
  if (project.value === null || (props.kind === 'agent' && !adapter.value?.available)) return
  emit('launch', {
    projectId: project.value.id,
    ...(props.kind === 'agent' && adapterType.value ? { adapterType: adapterType.value } : {}),
    ...(props.kind === 'agent' && permissionMode.value && permissionMode.value !== 'default'
      ? { permissionMode: permissionMode.value }
      : {}),
  })
}
</script>

<template>
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('cancel') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner execution-launch-positioner" @click.self="emit('cancel')">
        <Dialog.Content class="dialog-content tool-launch-dialog">
          <header class="dialog-header">
            <div>
              <span class="eyebrow">{{ kind === 'terminal' ? 'NEW TERMINAL' : 'NEW AGENT WORKSPACE' }}</span>
              <Dialog.Title>{{ kind === 'terminal' ? '打开项目终端' : '打开 Agent 工作台' }}</Dialog.Title>
            </div>
            <button class="icon-button" type="button" aria-label="取消启动" title="关闭" @click="emit('cancel')"><X :size="18" /></button>
          </header>

          <section class="launch-section">
            <label class="launch-project-select">
              服务器项目目录
              <AppSelect v-model="projectId" :options="projectOptions" aria-label="服务器项目目录" />
            </label>
          </section>

          <section v-if="kind === 'agent'" class="launch-section agent-launch-settings">
            <p class="section-kicker">CLI AGENT</p>
            <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
            <div v-else-if="loading" class="launch-loading">正在检测本机 Agent CLI…</div>
            <div v-else class="adapter-choice-list">
              <button
                v-for="item in runtime?.adapters ?? []"
                :key="item.type"
                type="button"
                :class="{ selected: adapterType === item.type }"
                :disabled="!item.available"
                @click="adapterType = item.type"
              >
                <Bot :size="17" />
                <span><strong>{{ adapterName(item.type) }}</strong><small>{{ item.available ? item.version ?? '已连接' : '未安装或未连接' }}</small></span>
                <em class="adapter-status" :data-state="adapterType === item.type ? 'selected' : item.available ? 'available' : 'unavailable'">{{ adapterType === item.type ? '已选择' : item.available ? '可用' : '不可用' }}</em>
              </button>
            </div>
            <label v-if="adapter" class="launch-permission-select">
              执行权限
              <AppSelect v-model="permissionMode" :options="permissionSelectOptions(adapter)" aria-label="执行权限" />
            </label>
          </section>

          <footer class="dialog-actions">
            <button class="button button-secondary" type="button" @click="emit('cancel')">取消</button>
            <button
              class="button button-primary"
              type="button"
              :disabled="project === null || loading || (kind === 'agent' && !adapter?.available)"
              @click="launch"
            >
              <TerminalSquare v-if="kind === 'terminal'" :size="16" />
              <Play v-else :size="16" />
              {{ kind === 'terminal' ? '新建终端' : '打开工作台' }}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

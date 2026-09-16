<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Maximize2, TerminalSquare, X } from '@lucide/vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { Project } from '@zephyr-kanban/core'
import AppSelect from './AppSelect.vue'

const props = defineProps<{
  projects: readonly Project[]
  initialProjectId: string
  sessionId?: string | null | undefined
  windowIndex: number
  layer: number
  minimized?: boolean
}>()
const emit = defineEmits<{
  close: []
  minimize: []
  focus: []
  projectChange: [projectId: string]
  session: [sessionId: string]
}>()
const projectId = ref(props.initialProjectId)
const project = computed(() => props.projects.find(item => item.id === projectId.value) ?? null)
const projectOptions = computed(() => props.projects.map(item => ({ value: item.id, label: `${item.name} · ${item.path}` })))
const panel = ref<HTMLElement | null>(null)
const host = ref<HTMLElement | null>(null)
let terminal: Terminal | null = null
let socket: WebSocket | null = null
let observer: ResizeObserver | null = null
const sessionId = ref<string | null>(props.sessionId ?? null)

function fit(): void {
  if (terminal === null) return
  const addon = (terminal as Terminal & { __fit?: FitAddon }).__fit
  addon?.fit()
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }))
  }
}

function disposeTerminal(): void {
  observer?.disconnect()
  observer = null
  socket?.close()
  socket = null
  terminal?.dispose()
  terminal = null
  if (host.value) host.value.textContent = ''
}

function closeWindow(): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'close' }))
  emit('close')
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || panel.value === null) return
  // 焦点在终端内部时，Esc 必须透传给终端程序（vim/less/fzf 等），不得关窗。
  if (panel.value.contains(event.target as Node)) return
  if (document.querySelector('[role="dialog"]:not(.tool-window)') !== null) return
  const visibleTools = [...document.querySelectorAll<HTMLElement>('.tool-window:not(.minimized)')]
  const topLayer = Math.max(...visibleTools.map(item => Number.parseInt(getComputedStyle(item).zIndex, 10) || 0))
  if (!visibleTools.includes(panel.value) || Number.parseInt(getComputedStyle(panel.value).zIndex, 10) !== topLayer) return
  event.preventDefault()
  // Esc 只最小化，不关闭：PTY 只在用户显式点关闭按钮时结束。
  emit('minimize')
}

async function connect(): Promise<void> {
  disposeTerminal()
  await nextTick()
  if (host.value === null) return
  const instance = new Terminal({
    cursorBlink: true,
    fontFamily: 'IBM Plex Mono, monospace',
    fontSize: 13,
    theme: { background: '#121613', foreground: '#dce4dd', cursor: '#70d29b', selectionBackground: '#335a46' },
  })
  const addon = new FitAddon()
  ;(instance as Terminal & { __fit?: FitAddon }).__fit = addon
  instance.loadAddon(addon)
  instance.open(host.value)
  terminal = instance
  fit()
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const sessionQuery = sessionId.value === null ? '' : `&sessionId=${encodeURIComponent(sessionId.value)}`
  socket = new WebSocket(`${protocol}//${location.host}/ws/terminal?projectId=${encodeURIComponent(projectId.value)}&cols=${instance.cols}&rows=${instance.rows}${sessionQuery}`)
  socket.addEventListener('open', () => instance.focus())
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data)) as { type?: string; data?: string; exitCode?: number }
    if (message.type === 'session' && typeof (message as { sessionId?: unknown }).sessionId === 'string') {
      sessionId.value = (message as { sessionId: string }).sessionId
      emit('session', sessionId.value)
    }
    if (message.type === 'output' && typeof message.data === 'string') instance.write(message.data)
    if (message.type === 'exit') instance.writeln(`\r\n[process exited: ${message.exitCode ?? 0}]`)
  })
  socket.addEventListener('close', () => instance.writeln('\r\n[terminal disconnected]'))
  instance.onData(data => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: 'input', data })))
  observer = new ResizeObserver(fit)
  observer.observe(host.value)
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown, true)
  void connect()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown, true)
  disposeTerminal()
})
watch(projectId, value => {
  sessionId.value = null
  emit('projectChange', value)
  void connect()
})
</script>

<template>
  <Teleport to="body">
    <section
      ref="panel"
      class="tool-window terminal-panel"
      :class="{ minimized }"
      :style="{ '--tool-offset': `${windowIndex * 28}px`, '--tool-layer': String(layer) }"
      aria-label="项目终端"
      @pointerdown.capture="emit('focus')"
    >
      <header>
        <div class="panel-title">
          <TerminalSquare :size="18" />
          <div>
            <span class="eyebrow">PROJECT TERMINAL / {{ windowIndex + 1 }}</span>
            <AppSelect v-model="projectId" class="tool-project-select" :options="projectOptions" aria-label="切换终端项目目录" />
            <code class="tool-path">cwd: {{ project?.path }}</code>
          </div>
        </div>
        <div class="terminal-actions">
          <button class="icon-button" type="button" aria-label="适应窗口" title="适应窗口" @click="fit"><Maximize2 :size="17" /></button>
          <button class="window-minimize" type="button" aria-label="最小化终端" title="最小化" @click="emit('minimize')">−</button>
          <button class="icon-button" type="button" aria-label="关闭终端" title="关闭" @click="closeWindow"><X :size="18" /></button>
        </div>
      </header>
      <div ref="host" class="terminal-host" />
    </section>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Maximize2, TerminalSquare, X } from '@lucide/vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { Project } from '@zephyr-kanban/core'
import { clampToolWindowSize } from '../stores/windows.ts'
import AppSelect from './AppSelect.vue'

const props = defineProps<{
  projects: readonly Project[]
  initialProjectId: string
  sessionId?: string | null | undefined
  /** 用户自选的终端启动目录；缺省时服务端用项目路径。 */
  cwd?: string | undefined
  windowIndex: number
  layer: number
  minimized?: boolean
  /** 平铺行给出的内联几何；null = 不平铺（移动端整屏抽屉），尺寸交给样式表。 */
  tileRight: number | null
  tileWidth: number
  tileHeight: number
}>()
const emit = defineEmits<{
  close: []
  minimize: []
  focus: []
  resize: [size: { width: number; height: number }]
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

// 平铺尺寸：以容器下发的值为准（切窗、自动最小化、视口变化都会重新下发），拖拽期间用本地值即时反馈。
const size = ref({ width: props.tileWidth, height: props.tileHeight })
watch(() => [props.tileWidth, props.tileHeight] as const, ([width, height]) => {
  size.value = { width, height }
})
const resizable = computed(() => props.tileRight !== null)
const panelStyle = computed(() => ({
  '--tool-layer': String(props.layer),
  ...(props.tileRight === null ? {} : {
    right: `${props.tileRight}px`,
    width: `${size.value.width}px`,
    height: `${size.value.height}px`,
  }),
}))

function fit(): void {
  if (terminal === null) return
  // 最小化（display:none）时宿主盒为 0，此时 fit() 会把 PTY 改成 1×1，必须跳过；
  // 恢复可见时 ResizeObserver 会再报一次真实尺寸，那时才重新 fit。
  if (host.value === null || host.value.clientWidth === 0 || host.value.clientHeight === 0) return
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

type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

/**
 * 边缘拖拽改尺寸（仅桌面平铺态）。行是右锚 + 底对齐的：西 / 北把手直接跟随指针，
 * 东 / 南把手钉住行边向内收放（与原先 `resize: horizontal` 的手感一致）。
 */
function startResize(edge: ResizeEdge, event: PointerEvent): void {
  const handle = event.currentTarget as HTMLElement | null
  if (props.tileRight === null || handle === null) return
  const origin = { x: event.clientX, y: event.clientY, width: size.value.width, height: size.value.height }
  const move = (moveEvent: PointerEvent): void => {
    const dx = moveEvent.clientX - origin.x
    const dy = moveEvent.clientY - origin.y
    const width = edge.includes('e') ? origin.width + dx : edge.includes('w') ? origin.width - dx : origin.width
    const height = edge.includes('s') ? origin.height + dy : edge.includes('n') ? origin.height - dy : origin.height
    size.value = clampToolWindowSize('terminal', { width, height }, window.innerWidth, window.innerHeight)
  }
  const finish = (): void => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', finish)
    handle.removeEventListener('pointercancel', finish)
    emit('resize', { width: size.value.width, height: size.value.height })
    void nextTick(() => fit())
  }
  handle.setPointerCapture(event.pointerId)
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', finish)
  handle.addEventListener('pointercancel', finish)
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
    fontSize: 12,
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
  const cwdQuery = props.cwd === undefined || props.cwd === '' ? '' : `&cwd=${encodeURIComponent(props.cwd)}`
  socket = new WebSocket(`${protocol}//${location.host}/ws/terminal?projectId=${encodeURIComponent(projectId.value)}&cols=${instance.cols}&rows=${instance.rows}${sessionQuery}${cwdQuery}`)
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
  // 平铺 / 拖拽 / 视口变化 / 最小化与恢复都会改宿主盒，统一由它触发 fit + resize 帧。
  observer = new ResizeObserver(() => fit())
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
      :style="panelStyle"
      aria-label="项目终端"
      @pointerdown.capture="emit('focus')"
    >
      <header class="term-header">
        <div class="term-heading">
          <TerminalSquare :size="14" />
          <span class="term-title">Terminal {{ windowIndex + 1 }}</span>
          <AppSelect v-model="projectId" class="tool-project-select" :options="projectOptions" aria-label="切换终端项目目录" />
        </div>
        <code class="tool-path">cwd: {{ project?.path }}</code>
        <div class="terminal-actions">
          <button class="icon-button" type="button" aria-label="适应窗口" title="适应窗口" @click="fit"><Maximize2 :size="15" /></button>
          <button class="window-minimize" type="button" aria-label="最小化终端" title="最小化" @click="emit('minimize')">−</button>
          <button class="icon-button" type="button" aria-label="关闭终端" title="关闭" @click="closeWindow"><X :size="16" /></button>
        </div>
      </header>
      <div ref="host" class="terminal-host" />
      <template v-if="resizable">
        <span class="tool-resize" data-edge="n" title="拖动调整高度" @pointerdown.prevent="startResize('n', $event)" />
        <span class="tool-resize" data-edge="s" title="拖动调整高度" @pointerdown.prevent="startResize('s', $event)" />
        <span class="tool-resize" data-edge="w" title="拖动调整宽度" @pointerdown.prevent="startResize('w', $event)" />
        <span class="tool-resize" data-edge="e" title="拖动调整宽度" @pointerdown.prevent="startResize('e', $event)" />
        <span class="tool-resize" data-edge="nw" @pointerdown.prevent="startResize('nw', $event)" />
        <span class="tool-resize" data-edge="ne" @pointerdown.prevent="startResize('ne', $event)" />
        <span class="tool-resize" data-edge="sw" @pointerdown.prevent="startResize('sw', $event)" />
        <span class="tool-resize" data-edge="se" @pointerdown.prevent="startResize('se', $event)" />
      </template>
    </section>
  </Teleport>
</template>

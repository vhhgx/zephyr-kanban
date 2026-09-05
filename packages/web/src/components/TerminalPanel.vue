<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Maximize2, TerminalSquare, X } from '@lucide/vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'

const props = defineProps<{ projectId: string; projectName: string }>()
const emit = defineEmits<{ close: [] }>()
const host = ref<HTMLElement | null>(null)
let terminal: Terminal | null = null
let socket: WebSocket | null = null
let observer: ResizeObserver | null = null

function fit(): void {
  if (terminal === null) return
  const addon = (terminal as Terminal & { __fit?: FitAddon }).__fit
  addon?.fit()
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }))
  }
}

onMounted(async () => {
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
  socket = new WebSocket(`${protocol}//${location.host}/ws/terminal?projectId=${encodeURIComponent(props.projectId)}&cols=${instance.cols}&rows=${instance.rows}`)
  socket.addEventListener('open', () => instance.focus())
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data)) as { type?: string; data?: string; exitCode?: number }
    if (message.type === 'output' && typeof message.data === 'string') instance.write(message.data)
    if (message.type === 'exit') instance.writeln(`\r\n[process exited: ${message.exitCode ?? 0}]`)
  })
  socket.addEventListener('close', () => instance.writeln('\r\n[terminal disconnected]'))
  instance.onData(data => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: 'input', data })))
  observer = new ResizeObserver(fit)
  observer.observe(host.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  socket?.close()
  terminal?.dispose()
})
</script>

<template>
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('close') }">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="terminal-positioner">
        <Dialog.Content class="terminal-panel">
          <header>
            <div class="panel-title">
              <TerminalSquare :size="18" />
              <div><span class="eyebrow">PROJECT TERMINAL</span><Dialog.Title>{{ projectName }}</Dialog.Title></div>
            </div>
            <div class="terminal-actions">
              <button class="icon-button" type="button" aria-label="适应窗口" title="适应窗口" @click="fit"><Maximize2 :size="17" /></button>
              <Dialog.CloseTrigger class="icon-button" aria-label="关闭终端" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
            </div>
          </header>
          <div ref="host" class="terminal-host" />
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

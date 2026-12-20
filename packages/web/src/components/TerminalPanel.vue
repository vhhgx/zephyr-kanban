<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronDown, Pencil, Eraser, RefreshCw, TerminalSquare, X } from '@lucide/vue'
import { Terminal } from '@xterm/xterm'
import type { Project } from '@zephyr-kanban/core'
import { clampToolWindowSize } from '../stores/windows.ts'
import { useTerminalPrefsStore } from '../stores/terminal-prefs.ts'

const props = defineProps<{
  projects: readonly Project[]
  initialProjectId: string
  sessionId?: string | null | undefined
  /** 用户自选的终端启动目录；缺省时服务端用项目路径。 */
  cwd?: string | undefined
  windowIndex: number
  windowName?: string | undefined
  layer: number
  minimized?: boolean
  /** 平铺行给出的内联几何；null = 不平铺（移动端整屏抽屉），尺寸交给样式表。 */
  tileRight: number | null
  tileWidth: number
  tileHeight: number
}>()
const emit = defineEmits<{
  close: []
  rename: []
  minimize: []
  focus: []
  resize: [size: { width: number; height: number }]
  projectChange: [projectId: string]
  session: [sessionId: string]
}>()
const projectId = ref(props.initialProjectId)
const project = computed(() => props.projects.find(item => item.id === projectId.value) ?? null)
const displayPath = computed(() => (props.cwd && props.cwd.trim() !== '' ? props.cwd : project.value?.path ?? ''))
const panel = ref<HTMLElement | null>(null)
const host = ref<HTMLElement | null>(null)
let terminal: Terminal | null = null
let socket: WebSocket | null = null
let observer: ResizeObserver | null = null
let cleanupCompositionAnchor: (() => void) | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let disposed = false
let socketGeneration = 0
const sessionId = ref<string | null>(props.sessionId ?? null)
const terminalPrefs = useTerminalPrefsStore()

/**
 * IBM Plex Mono 无汉字字形；无论用户选哪种等宽字体，末尾都追加 tools.css 里 size-adjust 校正过的
 * 'Zephyr CJK Mono'，让汉字恰好占 2 个西文单元格。用户字体未安装时也照常回退到内置栈。
 */
const TERMINAL_FONT_FALLBACK = "'Zephyr CJK Mono', 'SF Mono', Consolas, monospace"
const DEFAULT_TERMINAL_FONT = "'IBM Plex Mono', 'Cascadia Mono', 'JetBrains Mono', 'Fira Code'"
const DEFAULT_TERMINAL_FONT_SIZE = 12
const DEFAULT_TERMINAL_LINE_HEIGHT = 1

function resolveTerminalFontFamily(): string {
  const custom = terminalPrefs.fontFamily?.trim()
  return custom === undefined || custom === '' ? `${DEFAULT_TERMINAL_FONT}, ${TERMINAL_FONT_FALLBACK}` : `${JSON.stringify(custom)}, ${TERMINAL_FONT_FALLBACK}`
}

function resolveTerminalFontSize(): number {
  return terminalPrefs.fontSize ?? DEFAULT_TERMINAL_FONT_SIZE
}

/** 存储用百分数（100 = 1.0），xterm 用倍数。 */
function resolveTerminalLineHeight(): number {
  return terminalPrefs.lineHeight === null ? DEFAULT_TERMINAL_LINE_HEIGHT : terminalPrefs.lineHeight / 100
}

function resolveCursorStyle(): 'block' | 'underline' | 'bar' {
  return terminalPrefs.cursorStyle ?? 'block'
}

function resolveCursorBlink(): boolean {
  return terminalPrefs.cursorBlink ?? true
}

// 平铺尺寸：以容器下发的值为准（切窗、自动最小化、视口变化都会重新下发），拖拽期间用本地值即时反馈。
const size = ref({ width: props.tileWidth, height: props.tileHeight })
watch(() => [props.tileWidth, props.tileHeight] as const, ([width, height]) => {
  size.value = { width, height }
})
const resizable = computed(() => props.tileRight !== null)
const panelStyle = computed(() => ({
  '--tool-layer': String(props.layer),
  // 测量元素 / 输入法锚点文本框靠这两个变量与 xterm 的 fontFamily/fontSize 保持一致。
  '--term-font-family': resolveTerminalFontFamily(),
  '--term-font-size': `${resolveTerminalFontSize()}px`,
  ...(props.tileRight === null ? {} : {
    right: `${props.tileRight}px`,
    width: `${size.value.width}px`,
    height: `${size.value.height}px`,
  }),
}))

/**
 * 精确 fit：不用 FitAddon 的 `fit()`——它在面板尚未落位或单元格宽为小数（IBM Plex Mono
 * 12px 的单元格是 7.2px）时会多算几列，`.xterm-screen` 比 `.xterm-viewport` 宽，画面被
 * 撑到面板右界之外（「终端往右扩」）。这里按宿主内容盒与实测单元格尺寸求列/行，
 * 保证 `cols × cellWidth ≤ 可用宽度`。
 * 单元格尺寸从 xterm 的测量元素直接量取（而不是读 render service 的缓存值——字体加载前
 * 它会留下过期尺寸，导致首帧算出两倍的单元格、列数减半）。
 */
let lastFitWidth = 0
let lastFitRows = 0

function fit(force = false): void {
  if (terminal === null) return
  if (host.value === null || host.value.clientWidth === 0 || host.value.clientHeight === 0) return
  // 优先读取 xterm 渲染器实际使用的单元格 CSS 像素宽高，避免移动端回退字体导致测量偏宽、列数减半。
  const coreDims = (terminal as unknown as {
    _core?: { _renderService?: { dimensions?: { css?: { cell?: { width?: number; height?: number } } } } }
  })._core?._renderService?.dimensions?.css?.cell
  let cellWidth = coreDims?.width ?? 0
  let rowHeight = coreDims?.height ?? 0
  if (cellWidth <= 0 || rowHeight <= 0) {
    const measure = host.value.querySelector<HTMLElement>('.xterm-char-measure-element')
    const text = measure?.textContent ?? ''
    if (measure === null || text.length === 0) return
    const rect = measure.getBoundingClientRect()
    cellWidth = rect.width / text.length
    rowHeight = rect.height * resolveTerminalLineHeight()
  }
  if (cellWidth <= 0 || rowHeight <= 0) return
  const box = getComputedStyle(host.value)
  const padX = Number.parseFloat(box.paddingLeft) + Number.parseFloat(box.paddingRight)
  const padY = Number.parseFloat(box.paddingTop) + Number.parseFloat(box.paddingBottom)
  const cols = Math.max(2, Math.floor((host.value.clientWidth - padX) / cellWidth))
  const rows = Math.max(1, Math.floor((host.value.clientHeight - padY) / rowHeight))
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 620
  // 移动端软键盘弹出仅压矮高度、不改宽度；跳过向 ConPTY 发变矮的 resize，避免 TUI 旧帧被刷进 scrollback。
  if (!force && isMobile && lastFitWidth > 0 && Math.abs(host.value.clientWidth - lastFitWidth) <= 2 && rows < lastFitRows) {
    terminal.scrollToBottom()
    return
  }
  lastFitWidth = host.value.clientWidth
  lastFitRows = rows
  if (cols !== terminal.cols || rows !== terminal.rows) {
    terminal.resize(cols, rows)
    terminal.scrollToBottom()
  }
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }))
  }
}

function clearTerminal(): void {
  if (terminal === null) return
  // 清空可视屏与滚回缓冲（\x1b[2J 清当前屏、\x1b[3J 清 scrollback、\x1b[H 光标归位），
  // 再发 Ctrl+L 让 Shell / TUI 重绘当前提示符，避免仅调用 terminal.clear() 时界面看似无变化。
  terminal.write('\x1b[2J\x1b[3J\x1b[H')
  terminal.clear()
  terminal.scrollToBottom()
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'input', data: '\x0c' }))
  }
  terminal.focus()
}

function disposeTerminal(): void {
  socketGeneration += 1
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  cleanupCompositionAnchor?.()
  cleanupCompositionAnchor = null
  observer?.disconnect()
  observer = null
  socket?.close()
  socket = null
  terminal?.dispose()
  terminal = null
  if (host.value) host.value.textContent = ''
}

function closeWindow(): void {
  disposed = true
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'close' }))
  emit('close')
}

type ResizeEdge = 'n' | 'w' | 'nw'

/**
 * 边缘拖拽改尺寸（仅桌面平铺态）。窗口按右下角锚定，仅开放西 / 北 / 西北把手，
 * 确保拖拽方向与窗口伸展方向一致。
 */
function startResize(edge: ResizeEdge, event: PointerEvent): void {
  const handle = event.currentTarget as HTMLElement | null
  if (props.tileRight === null || handle === null) return
  const origin = { x: event.clientX, y: event.clientY, width: size.value.width, height: size.value.height }
  const move = (moveEvent: PointerEvent): void => {
    const dx = moveEvent.clientX - origin.x
    const dy = moveEvent.clientY - origin.y
    const width = edge.includes('w') ? origin.width - dx : origin.width
    const height = edge.includes('n') ? origin.height - dy : origin.height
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

function openSocket(instance: Terminal): void {
  const generation = ++socketGeneration
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  socket?.close()
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const sessionQuery = sessionId.value === null ? '' : `&sessionId=${encodeURIComponent(sessionId.value)}`
  const cwdQuery = props.cwd === undefined || props.cwd === '' ? '' : `&cwd=${encodeURIComponent(props.cwd)}`
  const nextSocket = new WebSocket(`${protocol}//${location.host}/ws/terminal?projectId=${encodeURIComponent(projectId.value)}&cols=${instance.cols}&rows=${instance.rows}${sessionQuery}${cwdQuery}`)
  socket = nextSocket
  nextSocket.addEventListener('open', () => instance.focus())
  nextSocket.addEventListener('message', event => {
    let message: { type?: string; data?: string; exitCode?: number; sessionId?: unknown }
    try {
      message = JSON.parse(String(event.data)) as { type?: string; data?: string; exitCode?: number; sessionId?: unknown }
    } catch {
      return
    }
    if (message.type === 'session' && typeof message.sessionId === 'string') {
      sessionId.value = message.sessionId
      emit('session', sessionId.value)
    }
    if (message.type === 'output' && typeof message.data === 'string') instance.write(message.data)
    if (message.type === 'exit') instance.writeln(`\r\n[process exited: ${message.exitCode ?? 0}]`)
  })
  nextSocket.addEventListener('close', () => {
    if (disposed || generation !== socketGeneration) return
    instance.writeln('\r\n[terminal disconnected, reconnecting…]')
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!disposed && generation === socketGeneration && terminal === instance) {
        openSocket(instance)
      }
    }, 2_000)
  })
}

async function connect(): Promise<void> {
  disposeTerminal()
  await nextTick()
  if (disposed || host.value === null) return
  const instance = new Terminal({
    cursorBlink: resolveCursorBlink(),
    cursorStyle: resolveCursorStyle(),
    // IBM Plex Mono 无汉字字形；无论用户选哪种等宽字体，末尾都追加 tools.css 里 size-adjust
    // 校正过的 'Zephyr CJK Mono'，让汉字恰好占 2 个西文单元格。否则汉字按比例字体度量
    // （约 1.67 格），xterm 的网格、光标与输入法合成框都会错位、并把终端往右撑。
    fontFamily: resolveTerminalFontFamily(),
    fontSize: resolveTerminalFontSize(),
    lineHeight: resolveTerminalLineHeight(),
    theme: { background: '#0f1114', foreground: '#e5e7eb', cursor: '#10b981', selectionBackground: '#263830' },
  })
  instance.open(host.value)
  terminal = instance
  fit()
  // 初期单元格尺寸不可信：open() 当下 render service 还没算出来（fit() 直接返回），
  // 且首帧可能仍用回退字体度量——等宽字体未就绪时字形更宽，算出的列数会砍半、右侧留一大片空白，
  // 且这个错状态不会自己恢复（cols/rows 与错误度量自洽，没有别的东西再触发 fit）。
  // 因此不再「首帧补一次」，改为持续观察：每当实测单元格宽度变化就重新 fit，直到稳定。
  // 字体换入 → xterm 自身重测 → onRender 触发 → 这里比对宽度差异 → 补一次 fit，自愈。
  let lastCellWidth = 0
  let stableRenderCount = 0
  const measureCellWidth = (): number => {
    const el = host.value?.querySelector<HTMLElement>('.xterm-char-measure-element') ?? null
    const text = el?.textContent ?? ''
    return el === null || text.length === 0 ? 0 : el.getBoundingClientRect().width / text.length
  }
  instance.onRender(() => {
    // 字体稳定后不再每次击键都触发同步 getBoundingClientRect 重排，消除移动端输入卡顿。
    if (stableRenderCount >= 3) return
    const width = measureCellWidth()
    if (width > 0 && Math.abs(width - lastCellWidth) > 0.01) {
      lastCellWidth = width
      stableRenderCount = 0
      fit()
    } else if (width > 0) {
      stableRenderCount += 1
    }
  })
  void document.fonts?.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(() => fit())))
  // 移动端底部抽屉弹出动画结束后再补一次 fit，确保终端占满 100% 宽度。
  setTimeout(() => { if (!disposed) fit() }, 260)
  openSocket(instance)
  instance.onData(data => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: 'input', data })))
  // 移动端软键盘每个词都会触发 composition，跳过 rAF 重排循环；改挂原生纵向触摸滚动。
  const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 620
  const cleanups: Array<() => void> = []
  if (!isNarrow) {
    cleanups.push(attachCompositionAnchor(host.value))
  } else {
    let lastTouchY: number | null = null
    let accumY = 0
    const onTouchStart = (ev: TouchEvent): void => {
      if (ev.touches.length === 1) {
        lastTouchY = ev.touches[0]!.clientY
        accumY = 0
      }
    }
    const onTouchMove = (ev: TouchEvent): void => {
      if (ev.touches.length !== 1 || lastTouchY === null) return
      const y = ev.touches[0]!.clientY
      const dy = lastTouchY - y
      if (Math.abs(dy) > 3) ev.preventDefault()
      accumY += dy
      lastTouchY = y
      const lines = Math.trunc(accumY / 16)
      if (lines !== 0) {
        instance.scrollLines(lines)
        accumY -= lines * 16
      }
    }
    const onTouchEnd = (): void => { lastTouchY = null; accumY = 0 }
    host.value.addEventListener('touchstart', onTouchStart, { passive: true })
    host.value.addEventListener('touchmove', onTouchMove, { passive: false })
    host.value.addEventListener('touchend', onTouchEnd, { passive: true })
    const hostRef = host.value
    cleanups.push(() => {
      hostRef.removeEventListener('touchstart', onTouchStart)
      hostRef.removeEventListener('touchmove', onTouchMove)
      hostRef.removeEventListener('touchend', onTouchEnd)
    })
  }
  cleanupCompositionAnchor = () => { for (const fn of cleanups) fn() }
  // 平铺 / 拖拽 / 视口变化 / 最小化与恢复都会改宿主盒，统一由它触发 fit + resize 帧。
  observer = new ResizeObserver(() => fit())
  observer.observe(host.value)
}

/**
 * xterm 把输入法合成框钉在「光标列 × 单元格宽」。agent CLI（command-code 等）的输入行接近
 * 全宽、其光标停在行尾列，合成框于是从最后一列开始向右画——合成文本只有第一个字落在终端内，
 * 其余被裁掉，视觉上就是「输入法内容挤在窗口最右边」。
 * 这里在合成期间持续修正：把合成框（连同锚点 textarea）左移到终端内，保证整段拼音可见，
 * 和编辑器把候选框翻转到可视区一致。xterm 自己的定位在每帧都会重写，所以用 rAF 循环跟着修正，
 * 直到 compositionend。
 */
function attachCompositionAnchor(hostEl: HTMLElement): () => void {
  const textarea = hostEl.querySelector<HTMLElement>('.xterm-helper-textarea')
  const compositionView = hostEl.querySelector<HTMLElement>('.composition-view')
  if (textarea === null || compositionView === null) return () => {}
  let raf = 0
  const correct = (): void => {
    const xterm = hostEl.querySelector<HTMLElement>('.xterm')
    if (xterm !== null) {
      const left = Number.parseFloat(compositionView.style.left) || 0
      const width = compositionView.getBoundingClientRect().width
      const overflow = left + width - xterm.clientWidth
      if (overflow > 0) {
        const next = Math.max(0, left - overflow)
        compositionView.style.left = `${next}px`
        textarea.style.left = `${next}px`
      }
    }
    raf = requestAnimationFrame(correct)
  }
  const start = (): void => { if (raf === 0) raf = requestAnimationFrame(correct) }
  const stop = (): void => { if (raf !== 0) { cancelAnimationFrame(raf); raf = 0 } }
  hostEl.addEventListener('compositionstart', start, true)
  hostEl.addEventListener('compositionend', stop, true)
  return () => {
    stop()
    hostEl.removeEventListener('compositionstart', start, true)
    hostEl.removeEventListener('compositionend', stop, true)
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown, true)
  // 先按缓存/默认渲染，同时拉一次服务端偏好（进程内只拉一次）；拿到后由 watch 即时套用到已开终端。
  void terminalPrefs.hydrateFromServer()
  void connect()
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('keydown', handleKeydown, true)
  disposeTerminal()
})

// 终端外观偏好改动：已打开的终端即时套用；字体/字号/行高变化会改单元格尺寸，需重算行列。
watch(
  () => [terminalPrefs.fontFamily, terminalPrefs.fontSize, terminalPrefs.lineHeight, terminalPrefs.cursorStyle, terminalPrefs.cursorBlink] as const,
  ([, , , cursorStyle, cursorBlink]) => {
    if (terminal === null) return
    terminal.options.fontFamily = resolveTerminalFontFamily()
    terminal.options.fontSize = resolveTerminalFontSize()
    terminal.options.lineHeight = resolveTerminalLineHeight()
    terminal.options.cursorStyle = cursorStyle ?? 'block'
    terminal.options.cursorBlink = cursorBlink ?? true
    // 字体/行高变了，测量元素要到下一帧才反映新值；重排后再 fit，行列数才准。
    void nextTick(() => requestAnimationFrame(() => fit()))
  },
)
</script>

<template>
  <Teleport to="body">
    <div v-if="!minimized" class="tool-sheet-backdrop" aria-hidden="true" @pointerdown.stop.prevent @click.stop.prevent="emit('minimize')" />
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
          <span class="term-icon"><TerminalSquare :size="14" /></span>
          <span class="term-title" :title="windowName">{{ windowName || `Terminal ${windowIndex + 1}` }}</span>
          <span v-if="project && project.name !== windowName" class="term-project-badge" :title="displayPath || project.name">{{ project.name }}</span>
        </div>
        <div class="terminal-actions">
          <button class="term-action-btn" type="button" aria-label="重命名窗口" title="重命名窗口" @click="emit('rename')"><Pencil :size="14" /></button>
          <button class="term-action-btn" type="button" aria-label="清屏" title="清屏" @click="clearTerminal"><Eraser :size="14" /></button>
          <button class="term-action-btn" type="button" aria-label="重新适应窗口尺寸" title="重新适应窗口尺寸" @click="fit(true)"><RefreshCw :size="13" /></button>
          <button class="term-action-btn term-minimize-btn" type="button" aria-label="收起保持后台运行" title="收起" @click="emit('minimize')"><ChevronDown :size="17" /></button>
          <button class="term-action-btn is-close" type="button" aria-label="关闭终端" title="关闭" @click="closeWindow"><X :size="16" /></button>
        </div>
      </header>
      <div ref="host" class="terminal-host" />
      <template v-if="resizable">
        <span class="tool-resize" data-edge="n" title="拖动调整高度" @pointerdown.prevent="startResize('n', $event)" />
        <span class="tool-resize" data-edge="w" title="拖动调整宽度" @pointerdown.prevent="startResize('w', $event)" />
        <span class="tool-resize" data-edge="nw" title="拖动调整尺寸" @pointerdown.prevent="startResize('nw', $event)" />
      </template>
    </section>
  </Teleport>
</template>

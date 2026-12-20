<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowUp, BookMarked, Bot, ChevronDown, Pencil, ChevronRight, FileText, History, ImagePlus, StickyNote, Trash2, X } from '@lucide/vue'
import type { AgentEvent, Card, Execution, Project, DocumentFile } from '@zephyr-kanban/core'
import MarkdownRender from 'markstream-vue'
import { api, type ProjectAttachment, type RuntimeInfo } from '../api/client.ts'
import { fromConversation } from '../api/memos.ts'
import { uuid } from '../uuid.ts'
import { showToast } from '../toast.ts'
import { cachedRuntime, loadRuntime } from '../runtime-cache.ts'
import { preferredPermissionMode } from '../agent-options.ts'
import { useAgentSelection } from '../agent-selection.ts'
import { agentOutput } from '../run-output.ts'
import { MARKSTREAM_CUSTOM_ID } from '../markstream.ts'
import { computeTokenMetrics, executionTokenMetrics } from '../token-metrics.ts'
import { clampToolWindowSize } from '../stores/windows.ts'
import AppSelect from './AppSelect.vue'

const props = defineProps<{
  projects: readonly Project[]
  initialProjectId: string
  cards: readonly Card[]
  windowIndex: number
  windowName?: string | undefined
  layer: number
  initialCardId?: string | undefined
  initialAdapterType?: string | undefined
  initialPermissionMode?: string | undefined
  minimized?: boolean
  /** 平铺行给出的内联几何；null = 不平铺（移动端整屏抽屉），尺寸交给样式表。 */
  tileRight: number | null
  tileWidth: number
  tileHeight: number
}>()
const emit = defineEmits<{
  close: []
  rename: []
  sessionTitle: [title: string]
  openMemo: [id: string]
  changed: []
  minimize: []
  focus: []
  resize: [size: { width: number; height: number }]
  projectChange: [projectId: string]
}>()

interface ConsoleLine {
  readonly id: number
  readonly cardId: string | null
  readonly stream: 'system' | 'user' | 'assistant' | 'error'
  readonly text: string
  /** assistant 行的频道：reasoning 折叠进「思考」，answer（省略）是正文。 */
  readonly channel?: 'answer' | 'reasoning' | undefined
  readonly images?: readonly ProjectAttachment[] | undefined
}

const runtime = ref<RuntimeInfo | null>(null)
const projectId = ref(props.initialProjectId)
const executions = ref<readonly Execution[]>([])
const selectedCardId = ref('')
const sessionCard = ref<Card | null>(null)
const requirementSessionId = ref<string | null>(null)
const { adapterType, permissionMode, adapterOptions, permissionOptions } = useAgentSelection(runtime, 'write')
const instruction = ref('')
const attachedImages = ref<readonly ProjectAttachment[]>([])
const uploadingImages = ref(false)
const dragOver = ref(false)
const imageFileInput = ref<HTMLInputElement | null>(null)
const documentPath = ref('')
const documentPickerOpen = ref(false)
const documentPickerEl = ref<HTMLElement | null>(null)
const documentPickerButton = ref<HTMLButtonElement | null>(null)
const documentQuery = ref('')
const documentFiles = ref<readonly DocumentFile[]>([])
const documentLoading = ref(false)
const historyOpen = ref(false)
const lines = ref<readonly ConsoleLine[]>([])
const busy = ref(false)
const connected = ref(false)
const error = ref<string | null>(null)
let socket: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
let disposed = false
let lineId = 0
let socketGeneration = 0
let mcpWarningShown = false
/** 首屏初始化（load）的 promise：指令必须等它落地，否则会用到未初始化的 adapter / 会话。 */
let initialLoad: Promise<void> = Promise.resolve()
/** 执行记录迟迟不回流的兜底：避免运行态一直挂在流里。 */
const PENDING_RUN_TIMEOUT_MS = 20_000
// 流式行的会话持久化状态：首块入库拿到 messageId，后续合并块防抖 PATCH 同一条消息。
const persistedMessages = new Map<number, { id: string | null; timer?: ReturnType<typeof setTimeout> | undefined }>()
const draftStorageKey = computed(() => `zephyr.requirement-session.${projectId.value}`)
function sessionTag(id: string): string { return `rs:${id.replaceAll('-', '')}` }
function sessionIdFromTag(tag: string): string | null {
  const compact = tag.startsWith('rs:') ? tag.slice(3) : tag.startsWith('requirement-session:') ? tag.slice('requirement-session:'.length) : ''
  if (!/^[0-9a-f]{32}$/i.test(compact)) return tag.startsWith('requirement-session:') && compact.length <= 36 ? compact : null
  return `${compact.slice(0,8)}-${compact.slice(8,12)}-${compact.slice(12,16)}-${compact.slice(16,20)}-${compact.slice(20)}`
}

let persistDraftTimer: ReturnType<typeof setTimeout> | undefined
function flushPersistDraft(): void {
  if (persistDraftTimer !== undefined) {
    clearTimeout(persistDraftTimer)
    persistDraftTimer = undefined
  }
  if (typeof localStorage === 'undefined') return
  try {
    // 仅保留最近 120 条且单条截断在 40KB 以内，避免长流式输出把 localStorage 撑爆或卡死主线程
    const compact = lines.value.slice(-120).map(item => (
      item.text.length > 40_000 ? { ...item, text: item.text.slice(-40_000) } : item
    ))
    localStorage.setItem(draftStorageKey.value, JSON.stringify({ lines: compact, updatedAt: Date.now() }))
  } catch { /* ignore quota errors */ }
}

function persistDraft(immediate = false): void {
  if (typeof localStorage === 'undefined') return
  if (immediate) {
    flushPersistDraft()
    return
  }
  if (persistDraftTimer !== undefined) return
  persistDraftTimer = setTimeout(flushPersistDraft, 600)
}

function restoreDraft(): void {
  if (typeof localStorage === 'undefined') return
  try {
    const parsed = JSON.parse(localStorage.getItem(draftStorageKey.value) ?? 'null') as { lines?: ConsoleLine[] } | null
    if (Array.isArray(parsed?.lines)) {
      lines.value = parsed.lines.slice(-500)
      // 草稿里的行号必须接着往下发，否则新行会和恢复出来的行撞 id（Vue key 与渲染回填都按 id 定位）。
      lineId = highestLineId(lines.value)
    }
  } catch { /* ignore malformed local draft */ }
}

const project = computed(() => props.projects.find(item => item.id === projectId.value) ?? null)
const panel = ref<HTMLElement | null>(null)
const streamBody = ref<HTMLElement | null>(null)
const availableCards = computed(() => props.cards.filter(card => card.projectId === projectId.value && card.mode !== 'work'))
const selectedCard = computed(() => availableCards.value.find(card => card.id === selectedCardId.value) ?? sessionCard.value)
const activeExecution = computed(() => executions.value.find(item => item.cardId === selectedCardId.value
  && (item.status === 'pending' || item.status === 'running')) ?? null)
const visibleLines = computed(() => lines.value.filter(item => item.stream === 'user' || item.stream === 'assistant'))
const renderedLines = computed(() => visibleLines.value.map(line => ({
  ...line,
  output: line.stream === 'assistant' ? agentOutput(line.text) : { body: line.text, targets: [] },
})))
/** 正在流式输出、尚未定稿的那一行：只有它还吃 :final="false"，其余行按已完成行解析。 */
const streamingLineId = computed(() => (runActive.value ? visibleLines.value.at(-1)?.id ?? null : null))
/**
 * 思考区块的开合。默认跟随流：正在输出思考的那一行自动展开，一旦正文开始
 * （它不再是流内最后一行）或本轮结束就自动收起。用户点过之后以点击为准。
 */
const thoughtOverride = ref<Record<number, boolean>>({})
function isThoughtOpen(line: ConsoleLine): boolean {
  return thoughtOverride.value[line.id] ?? line.id === streamingLineId.value
}
function toggleThought(line: ConsoleLine): void {
  thoughtOverride.value = { ...thoughtOverride.value, [line.id]: !isThoughtOpen(line) }
}
/** 思考区块标题：还在流的那一块说「正在思考」，定稿后说「思考过程」。 */
function thoughtLabel(line: ConsoleLine): string {
  return line.id === streamingLineId.value ? '正在思考' : '思考过程'
}
/** 本轮指令所属卡片：这一轮在跑期间豁免减淡，否则自己的输出会被当成「别的卡的历史」。 */
const liveCardId = ref<string | null>(null)
/** 指令已发出、执行记录尚未回流：这段时间流里也要看得出「在启动」，不能只显示空流。 */
const pendingRun = ref(false)
const sawLiveOutput = ref(false)
const liveFirstTokenAt = ref<number | null>(null)
const liveOutputChars = ref(0)
const liveNowTick = ref(Date.now())
let liveClockTimer: ReturnType<typeof setInterval> | undefined
const liveUsage = ref<{
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  durationApiMs?: number
  estimated?: boolean
} | null>(null)
const latestCardExecution = computed(() => (
  executions.value.find(item => item.cardId === selectedCardId.value) ?? executions.value[0] ?? null
))
const footerTokenLine = computed(() => {
  const nowMs = liveNowTick.value
  if (liveUsage.value !== null) {
    return computeTokenMetrics({
      ...liveUsage.value,
      firstTokenAt: liveFirstTokenAt.value,
      startedAt: activeExecution.value?.startedAt ?? null,
      endedAt: activeExecution.value !== null ? nowMs : null,
    }).compactLine
  }
  if (activeExecution.value !== null && liveOutputChars.value > 0) {
    const estOut = Math.max(1, Math.round(liveOutputChars.value / 3.2))
    return computeTokenMetrics({
      outputTokens: estOut,
      tokenEstimated: true,
      firstTokenAt: liveFirstTokenAt.value,
      startedAt: activeExecution.value.startedAt,
      endedAt: nowMs,
    }).compactLine
  }
  if (latestCardExecution.value !== null) {
    return executionTokenMetrics(latestCardExecution.value).compactLine
  }
  return ''
})
let pendingRunTimer: ReturnType<typeof setTimeout> | undefined
const runActive = computed(() => activeExecution.value !== null || pendingRun.value)
const runningLabel = computed(() => {
  if (!runActive.value) return ''
  const who = activeExecution.value?.adapterType ?? (adapterType.value === '' ? 'Agent' : adapterType.value)
  if (sawLiveOutput.value) return `${who} 正在执行…`
  if (activeExecution.value !== null) return `${who} 正在执行，等待首个输出…`
  return `${who} 正在启动…`
})
const activeProjects = computed(() => props.projects.filter(item => item.status !== 'archived'))
const projectOptions = computed(() => activeProjects.value.map(item => ({ value: item.id, label: item.name })))
// A project-specific chat must never carry a draft into a different project.
const projectAvailable = computed(() => activeProjects.value.some(item => item.id === projectId.value))
watch(projectAvailable, available => {
  if (!available) emit('close')
})
const sessionOptions = computed(() => [
  { value: '', label: '新任务会话（未绑定卡片）' },
  ...availableCards.value.map(card => ({ value: card.id, label: card.type === 'project' ? '项目审查' : card.title })),
])
// 头部标题：当前会话卡（无绑定即新任务会话）。
const sessionTitle = computed(() => selectedCard.value?.title ?? '')
watch(sessionTitle, title => emit('sessionTitle', title))
const sessionLabel = computed(() => props.windowName || sessionTitle.value || '新任务会话')

// 平铺尺寸：以容器下发的值为准，拖拽期间用本地值即时反馈。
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

type ResizeEdge = 'n' | 'w' | 'nw'

/** 边缘拖拽改尺寸（仅桌面平铺态）：窗口按右下角锚定，仅开放西 / 北 / 西北把手，拖拽方向与伸展一致。 */
function startResize(edge: ResizeEdge, event: PointerEvent): void {
  const handle = event.currentTarget as HTMLElement | null
  if (props.tileRight === null || handle === null) return
  const origin = { x: event.clientX, y: event.clientY, width: size.value.width, height: size.value.height }
  const move = (moveEvent: PointerEvent): void => {
    const dx = moveEvent.clientX - origin.x
    const dy = moveEvent.clientY - origin.y
    const width = edge.includes('w') ? origin.width - dx : origin.width
    const height = edge.includes('n') ? origin.height - dy : origin.height
    size.value = clampToolWindowSize('agent', { width, height }, window.innerWidth, window.innerHeight)
  }
  const finish = (): void => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', finish)
    handle.removeEventListener('pointercancel', finish)
    emit('resize', { width: size.value.width, height: size.value.height })
    void nextTick()
  }
  handle.setPointerCapture(event.pointerId)
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', finish)
  handle.addEventListener('pointercancel', finish)
}

/** 减淡只针对「别的卡片的历史」：正在进行的这一轮、以及当前选中的会话卡永不变淡。 */
function isDimmed(line: ConsoleLine): boolean {
  if (line.cardId === null) return false
  return line.cardId !== selectedCardId.value && line.cardId !== liveCardId.value
}

/** 距底多少像素内仍视为「贴底」，超过就认为用户在往上翻历史。 */
const STICK_TO_LATEST_PX = 48
let stickToLatest = true
function onStreamScroll(): void {
  const body = streamBody.value
  if (body === null) return
  stickToLatest = body.scrollHeight - body.scrollTop - body.clientHeight <= STICK_TO_LATEST_PX
}

/** 跟随最新输出：rAF 节流，避免每秒数十次增量同步触发 layout thrashing 导致滚动条卡顿。 */
let scrollRafId: number | null = null
async function scrollToLatest(force = false): Promise<void> {
  if (!force && !stickToLatest) return
  stickToLatest = true
  if (force) {
    await nextTick()
    const body = streamBody.value
    if (body !== null) body.scrollTop = body.scrollHeight
    return
  }
  if (scrollRafId !== null) return
  scrollRafId = requestAnimationFrame(() => {
    scrollRafId = null
    if (!stickToLatest) return
    const body = streamBody.value
    if (body !== null) body.scrollTop = body.scrollHeight
  })
}

function endPendingRun(): void {
  if (pendingRunTimer !== undefined) { clearTimeout(pendingRunTimer); pendingRunTimer = undefined }
  pendingRun.value = false
}

/** 服务端已经有本轮的执行记录：撤回乐观运行态，改由 activeExecution 表达。 */
function hasRecordForLiveCard(records: readonly Execution[]): boolean {
  const live = liveCardId.value
  return live !== null && records.some(item => item.cardId === live)
}

function append(
  stream: ConsoleLine['stream'],
  text: string,
  cardId: string | null = null,
  channel: ConsoleLine['channel'] = undefined,
  images: readonly ProjectAttachment[] | undefined = undefined,
): void {
  const previous = lines.value.at(-1)
  if (stream === 'assistant' && previous?.stream === 'assistant' && previous.cardId === cardId && previous.channel === channel) {
    // Keep the last rendered block visible while a stream is still arriving.
    // The single growing string is what the streaming renderer consumes, so the
    // DOM node for this line is patched in place instead of being re-created.
    const merged: ConsoleLine = { ...previous, text: previous.text + text }
    lines.value = [...lines.value.slice(0, -1), merged]
    persistDraft()
    persistSessionLine(merged.id)
    return
  }
  const line: ConsoleLine = { id: ++lineId, stream, text, cardId, channel, ...(images && images.length > 0 ? { images } : {}) }
  lines.value = [...lines.value, line].slice(-500)
  persistDraft(true)
  persistSessionLine(line.id)
}

function persistSessionLine(lineId: number): void {
  const sessionId = requirementSessionId.value
  if (sessionId === null) return
  const line = lines.value.find(item => item.id === lineId)
  if (line === undefined || (line.stream !== 'assistant' && line.stream !== 'system')) return
  let record = persistedMessages.get(lineId)
  if (record === undefined) {
    record = { id: null }
    persistedMessages.set(lineId, record)
    const created = record
    void api.addRequirementMessage(sessionId, line.stream === 'assistant' ? 'assistant' : 'system', line.text, line.channel)
      .then(message => {
        created.id = message.id
        if (created.timer !== undefined) flushSessionLine(lineId)
      })
      .catch(() => persistedMessages.delete(lineId))
    return
  }
  const target = record
  if (target.timer !== undefined) clearTimeout(target.timer)
  target.timer = setTimeout(() => {
    target.timer = undefined
    flushSessionLine(lineId)
  }, 400)
}

function flushSessionLine(lineId: number): void {
  const sessionId = requirementSessionId.value
  const record = persistedMessages.get(lineId)
  const line = lines.value.find(item => item.id === lineId)
  if (sessionId === null || record === undefined || record.id === null || line === undefined) return
  void api.updateRequirementMessage(sessionId, record.id, line.text).catch(() => {})
}

/** 恢复出来的行可能带着更大的 id：新行必须接着往下发。 */
function highestLineId(source: readonly ConsoleLine[]): number {
  return source.reduce((max, line) => Math.max(max, line.id), 0)
}

function upsertExecution(execution: Execution): void {
  executions.value = [execution, ...executions.value.filter(item => item.id !== execution.id)]
}

function connectEvents(): void {
  const generation = ++socketGeneration
  socket?.close()
  socket = api.eventSocket(projectId.value)
  socket.addEventListener('open', () => {
    connected.value = true
  })
  socket.addEventListener('message', event => {
    let message: {
      type?: string
      cardId?: string
      payload?: AgentEvent | Execution
      executions?: Execution[]
    }
    try {
      message = JSON.parse(String(event.data)) as {
        type?: string
        cardId?: string
        payload?: AgentEvent | Execution
        executions?: Execution[]
      }
    } catch {
      return
    }
    if (message.type === 'snapshot' && Array.isArray(message.executions)) {
      executions.value = message.executions
      if (hasRecordForLiveCard(message.executions)) endPendingRun()
    }
    if (message.type === 'execution' && message.payload !== undefined) {
      const execution = message.payload as Execution
      upsertExecution(execution)
      if (execution.cardId === liveCardId.value) {
        endPendingRun()
        if (execution.status === 'failed' && execution.resultSummary?.includes('内存') && execution.cardId === selectedCardId.value) {
          error.value = execution.resultSummary
        }
      }
      if (execution.status !== 'running' && execution.status !== 'pending') {
        liveUsage.value = null
        liveFirstTokenAt.value = null
        liveOutputChars.value = 0
      }
    }
    if (message.type === 'agent' && message.payload !== undefined) {
      const payload = message.payload as AgentEvent
      if (payload.type === 'stdout') {
        const cardId = message.cardId ?? null
        append('assistant', payload.text, cardId, payload.stream === 'reasoning' ? 'reasoning' : undefined)
        // 本轮已经吐字：运行态从「等待首个输出」切成「正在执行」。
        if (cardId === null || liveCardId.value === null || cardId === liveCardId.value) {
          sawLiveOutput.value = true
          liveOutputChars.value += payload.text.length
          if (liveFirstTokenAt.value === null && payload.text.trim() !== '') liveFirstTokenAt.value = Date.now()
        }
      }
      if (payload.type === 'usage') {
        liveUsage.value = {
          ...(liveUsage.value ?? {}),
          ...(payload.inputTokens === undefined ? {} : { inputTokens: payload.inputTokens }),
          ...(payload.outputTokens === undefined ? {} : { outputTokens: payload.outputTokens }),
          ...(payload.cacheReadTokens === undefined ? {} : { cacheReadTokens: payload.cacheReadTokens }),
          ...(payload.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: payload.cacheWriteTokens }),
          ...(payload.durationApiMs === undefined ? {} : { durationApiMs: payload.durationApiMs }),
          ...(payload.estimated === undefined ? {} : { estimated: payload.estimated }),
        }
      }
      if (payload.type === 'stderr') {
        const optionalMcpFailure = payload.text.includes('rmcp::transport::worker')
          || payload.text.includes('UnexpectedServerResponse("HTTP 403')
        if (optionalMcpFailure) mcpWarningShown = true
        // stderr 同样进流（system 行）：此前被静默丢弃，CLI 的报错与提示在窗口里看不到。
        append('system', payload.text, message.cardId ?? null)
      }
    }
    if (message.type === 'board') emit('changed')
  })
  socket.addEventListener('close', () => {
    connected.value = false
    if (!disposed && generation === socketGeneration) reconnectTimer = setTimeout(connectEvents, 2_000)
  })
}

function selectExecution(execution: Execution): void {
  selectedCardId.value = execution.cardId
  historyOpen.value = false
  void replayExecution(execution.id)
}

/** 已回放过的执行：切回同一执行不重复拼接。 */
const replayedExecutionIds = new Set<string>()

/**
 * 回放某次执行已落盘的输出（stdout+stderr）。WS 只推实时事件，后打开的窗口
 * 靠这份文件补齐「打开前已经说了什么」；内容按 assistant 块追加，交给流式渲染器。
 */
async function replayExecution(executionId: string): Promise<void> {
  if (replayedExecutionIds.has(executionId)) return
  replayedExecutionIds.add(executionId)
  try {
    const output = await api.executionOutput(executionId)
    if (output.trim() !== '') append('assistant', output)
  } catch {
    // 无输出文件（历史执行早于该能力）或读取失败：静默跳过，实时流不受影响。
    replayedExecutionIds.delete(executionId)
  }
}

async function load(): Promise<void> {
  error.value = null
  try {
    // 优先复用缓存的 runtime，避免每次打开 Agent 抽屉都等待后端重新探测 CLI。
    if (cachedRuntime.value !== null && runtime.value === null) {
      runtime.value = cachedRuntime.value
      const cached = cachedRuntime.value
      adapterType.value = cached.adapters.some(item => item.available && item.type === props.initialAdapterType)
        ? props.initialAdapterType!
        : cached.adapters.some(item => item.available && item.type === cached.defaultAdapter)
          ? cached.defaultAdapter
          : cached.adapters[0]?.type ?? ''
      const selectedCached = cached.adapters.find(item => item.type === adapterType.value)
      permissionMode.value = props.initialPermissionMode !== undefined && selectedCached?.permissionModes.includes(props.initialPermissionMode)
        ? props.initialPermissionMode
        : selectedCached === undefined ? '' : preferredPermissionMode(selectedCached, 'write')
    }
    const [runtimeInfo, history] = await Promise.all([loadRuntime(), api.projectExecutions(projectId.value)])
    runtime.value = runtimeInfo
    executions.value = history
    adapterType.value = runtimeInfo.adapters.some(item => item.available && item.type === props.initialAdapterType)
      ? props.initialAdapterType!
      : runtimeInfo.adapters.some(item => item.available && item.type === runtimeInfo.defaultAdapter)
        ? runtimeInfo.defaultAdapter
      : runtimeInfo.adapters[0]?.type ?? ''
    const selectedAdapter = runtimeInfo.adapters.find(item => item.type === adapterType.value)
    permissionMode.value = props.initialPermissionMode !== undefined && selectedAdapter?.permissionModes.includes(props.initialPermissionMode)
      ? props.initialPermissionMode
      : selectedAdapter === undefined ? '' : preferredPermissionMode(selectedAdapter, 'write')
    selectedCardId.value = props.initialCardId === undefined
      ? ''
      : availableCards.value.find(card => card.id === props.initialCardId)?.id ?? ''
    const boundCard = availableCards.value.find(card => card.id === props.initialCardId)
    // 从需求卡打开时恢复会话卡，避免「形成需求卡」重复创建第二张卡。
    sessionCard.value = boundCard !== undefined && boundCard.type === 'requirement' ? boundCard : null
    // 新增需求每次打开都是新会话；从需求卡打开时恢复该卡绑定的会话。
    const requirementSessionTag = boundCard?.tags.map(sessionIdFromTag).find((id): id is string => id !== null) ?? null
    const resumeId = requirementSessionTag ?? (props.initialCardId === undefined ? null : null)
    if (resumeId) requirementSessionId.value = resumeId
    else {
      const session = await api.createRequirementSession(projectId.value || null)
      requirementSessionId.value = session.id
      localStorage.setItem(`${draftStorageKey.value}.id`, session.id)
    }
    if (requirementSessionId.value) {
      const history = await api.requirementSession(requirementSessionId.value)
      if (lines.value.length === 0 && history.messages.length) {
        // 会话历史是纯文本落库的：与实时路径一样交给流式渲染器，否则从卡片打开时只有纯文本。
        lines.value = history.messages.map((message, index) => ({ id:index + 1, cardId:null, stream: message.role === 'user' ? 'user' : message.role === 'assistant' ? 'assistant' : 'system', text:message.content, channel: message.channel ?? undefined }))
        lineId = highestLineId(lines.value)
      }
    }
    if (props.initialCardId !== undefined && lines.value.length === 0) restoreDraft()
    // 从卡片打开时回放该卡最近一次执行的输出：窗口后打开也能看到「已经发生了什么」，
    // 含失败原因（stderr 一并落盘）。只在没有任何历史行时补，避免与草稿/会话重复。
    if (props.initialCardId !== undefined && lines.value.length === 0) {
      const latest = executions.value.find(item => item.cardId === props.initialCardId)
      if (latest !== undefined) void replayExecution(latest.id)
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取 Agent 运行时'
  }
}

const MAX_ATTACHED_IMAGES = 4
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const idx = result.indexOf(',')
      resolve(idx >= 0 ? result.slice(idx + 1) : result)
    }
    reader.onerror = () => reject(new Error(`无法读取图片：${file.name}`))
    reader.readAsDataURL(file)
  })
}

async function addImageFiles(files: readonly File[]): Promise<void> {
  if (project.value === null || files.length === 0) return
  const imageFiles = files.filter(file => ALLOWED_IMAGE_MIMES.has(file.type.toLowerCase()))
  if (imageFiles.length === 0) {
    error.value = '仅支持 PNG、JPEG、WebP、GIF 图片'
    return
  }
  const remaining = MAX_ATTACHED_IMAGES - attachedImages.value.length
  if (remaining <= 0) {
    error.value = `单次最多附加 ${MAX_ATTACHED_IMAGES} 张图片`
    return
  }
  uploadingImages.value = true
  error.value = null
  try {
    const uploaded: ProjectAttachment[] = []
    for (const file of imageFiles.slice(0, remaining)) {
      const dataBase64 = await readFileAsBase64(file)
      const attachment = await api.uploadAttachment(project.value.id, {
        filename: file.name || `paste-${Date.now()}.png`,
        mimeType: file.type.toLowerCase(),
        dataBase64,
      })
      uploaded.push(attachment)
    }
    attachedImages.value = [...attachedImages.value, ...uploaded]
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '图片上传失败'
  } finally {
    uploadingImages.value = false
  }
}

function openImagePicker(): void {
  imageFileInput.value?.click()
}

function handleImageInputChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = input.files ? Array.from(input.files) : []
  input.value = ''
  if (files.length > 0) void addImageFiles(files)
}

function handlePaste(event: ClipboardEvent): void {
  const items = event.clipboardData?.items
  if (!items) return
  const files: File[] = []
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile()
      if (file !== null) files.push(file)
    }
  }
  if (files.length > 0) {
    event.preventDefault()
    void addImageFiles(files)
  }
}

function handleDrop(event: DragEvent): void {
  dragOver.value = false
  const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : []
  const images = files.filter(file => file.type.startsWith('image/'))
  if (images.length > 0) void addImageFiles(images)
}

function removeAttachedImage(filename: string): void {
  attachedImages.value = attachedImages.value.filter(item => item.filename !== filename)
}

function buildInstructionWithImages(rawText: string, images: readonly ProjectAttachment[]): string {
  if (images.length === 0) return rawText
  const header = rawText !== '' ? `${rawText}\n\n` : '请查看附件图片并结合内容回复：\n\n'
  const list = images.map(img => `- ${img.path}`).join('\n')
  return `${header}[附件图片] 请使用文件/看图工具读取以下本地图片文件：\n${list}`
}

async function run(): Promise<void> {
  if (busy.value || uploadingImages.value || (instruction.value.trim() === '' && attachedImages.value.length === 0) || project.value === null) return
  busy.value = true
  error.value = null
  try {
    // 面板一打开就能输入：等首屏初始化落地再发指令，否则会带着空的 adapter / 权限启动，
    // 并且随后返回的 load() 会覆盖掉这一轮刚建立的会话绑定。
    await initialLoad
    await api.checkAssistantMemory(adapterType.value)
    const rawText = instruction.value.trim()
    const images = [...attachedImages.value]
    const text = buildInstructionWithImages(rawText, images)
    const displayUserText = rawText || `（发送了 ${images.length} 张图片）`
    pendingRun.value = true
    sawLiveOutput.value = false
    liveCardId.value = selectedCard.value?.id ?? null
    if (pendingRunTimer !== undefined) clearTimeout(pendingRunTimer)
    pendingRunTimer = setTimeout(endPendingRun, PENDING_RUN_TIMEOUT_MS)
    void scrollToLatest(true)
    if (selectedCard.value === null) {
      append('user', displayUserText, null, undefined, images)
      if (requirementSessionId.value) void api.addRequirementMessage(requirementSessionId.value, 'user', text)
      const card = await api.createCard({
        projectId: project.value.id,
        type: 'requirement',
        title: '需求讨论（未整理）',
        body: text,
        columnKey: 'backlog',
        tags: requirementSessionId.value ? [sessionTag(requirementSessionId.value)] : [],
      })
      selectedCardId.value = card.id
      sessionCard.value = card
      liveCardId.value = card.id
      await api.continueCard(card.id, {
        conversationOnly: true,
        ...(adapterType.value === '' ? {} : { adapterType: adapterType.value }),
        ...(permissionMode.value === '' || permissionMode.value === 'default' ? {} : { permissionMode: permissionMode.value }),
      })
    } else {
      append('user', displayUserText, selectedCard.value.id, undefined, images)
      await api.addComment(selectedCard.value.id, text)
      await api.continueCard(selectedCard.value.id, {
        conversationOnly: true,
        ...(adapterType.value === '' ? {} : { adapterType: adapterType.value }),
        ...(permissionMode.value === '' || permissionMode.value === 'default' ? {} : { permissionMode: permissionMode.value }),
      })
      append('system', `Instruction queued for ${selectedCard.value.title}`, selectedCard.value.id)
      executions.value = await api.projectExecutions(projectId.value)
      if (hasRecordForLiveCard(executions.value)) endPendingRun()
    }
    instruction.value = ''
    attachedImages.value = []
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Agent 启动失败'
    endPendingRun()
  } finally {
    busy.value = false
  }
}

async function formRequirement(): Promise<void> {
  if (busy.value || project.value === null) return
  const content = visibleLines.value.map(line => line.text).join('\n\n').trim()
  if (content === '') return
  busy.value = true
  try {
    const card = sessionCard.value === null
      ? await api.createCard({ projectId: project.value.id, type: 'requirement', title: '新需求（待整理）', body: content, columnKey: 'backlog', tags: requirementSessionId.value ? [sessionTag(requirementSessionId.value)] : [] })
      : await api.updateCard(sessionCard.value.id, { body: content })
    if (requirementSessionId.value) await api.updateRequirementSession(requirementSessionId.value, 'formed', content)
    selectedCardId.value = card.id
    sessionCard.value = card
    localStorage.removeItem(draftStorageKey.value)
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '形成需求失败'
  } finally { busy.value = false }
}

const memoText = computed(() => renderedLines.value.filter(line => line.channel !== 'reasoning')
  .map(line => line.output.body).join('\n\n').trim())
const bookmark = ref<{ request: string; id?: string }>()
watch([projectId, requirementSessionId, memoText], () => { bookmark.value = undefined })
async function saveMemo(): Promise<void> {
  if (busy.value || project.value === null || !memoText.value) return
  if (bookmark.value?.id) return emit('openMemo', bookmark.value.id)
  const content = memoText.value
  const request = bookmark.value?.request ?? uuid()
  bookmark.value = { request }
  busy.value = true
  try {
    const title = (content.split('\n')[0] ?? '备忘').slice(0, 60)
    const note = await fromConversation(project.value.id, title, content, request)
    if (bookmark.value?.request === request) bookmark.value.id = note.id
    showToast('已存入备忘 · ' + note.title, 'success')
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '记为备忘失败'
  } finally { busy.value = false }
}

async function importDocument(): Promise<void> {
  if (project.value === null || documentPath.value.trim() === '') return
  try {
    const source = documentPath.value.trim()
    const review = /^https?:\/\//i.test(source)
      ? await api.startRemoteDocumentReview(project.value.id, source)
      : await api.startDocumentReview(project.value.id, source)
    append('system', `已导入文档并创建审阅卡：${review.review.id}`)
    documentPath.value = ''
    emit('changed')
  } catch (cause) { error.value = cause instanceof Error ? cause.message : '导入文档失败' }
}

async function toggleDocumentPicker(): Promise<void> {
  if (documentPickerOpen.value) {
    documentPickerOpen.value = false
    return
  }
  if (project.value === null) return
  documentPickerOpen.value = true
  documentLoading.value = true
  try { documentFiles.value = (await api.documentIndex(project.value.id)).files }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '无法读取文档列表' }
  finally { documentLoading.value = false }
}

function handleDocumentPickerOutside(event: PointerEvent): void {
  if (!documentPickerOpen.value) return
  const target = event.target as Node | null
  if (target === null) return
  if (documentPickerEl.value?.contains(target) || documentPickerButton.value?.contains(target)) return
  documentPickerOpen.value = false
}

const filteredDocumentFiles = computed(() => {
  const query = documentQuery.value.trim().toLowerCase()
  return documentFiles.value.filter(file => query === '' || file.relativePath.toLowerCase().includes(query) || file.title.toLowerCase().includes(query))
})

async function chooseDocument(file: DocumentFile): Promise<void> {
  documentPath.value = file.path
  documentPickerOpen.value = false
  await importDocument()
}

async function stop(): Promise<void> {
  if (busy.value || selectedCard.value === null) return
  busy.value = true
  try {
    await api.stopCard(selectedCard.value.id)
    executions.value = await api.projectExecutions(projectId.value)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '停止执行失败'
  } finally {
    busy.value = false
    endPendingRun()
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || panel.value === null) return
  if (documentPickerOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    documentPickerOpen.value = false
    return
  }
  // 焦点在面板内（如指令输入框）时 Esc 不关窗，避免误关。
  if (panel.value.contains(event.target as Node)) return
  if (document.querySelector('[role="dialog"]:not(.tool-window)') !== null) return
  const visibleTools = [...document.querySelectorAll<HTMLElement>('.tool-window:not(.minimized)')]
  const topLayer = Math.max(...visibleTools.map(item => Number.parseInt(getComputedStyle(item).zIndex, 10) || 0))
  if (!visibleTools.includes(panel.value) || Number.parseInt(getComputedStyle(panel.value).zIndex, 10) !== topLayer) return
  event.preventDefault()
  // Esc 只最小化，不销毁正在进行的 Agent 会话（与 TerminalPanel 一致）。
  emit('minimize')
}

/**
 * 流式正文的高度由渲染器自己长出来：库按批渲染（renderBatch*），DOM 可能在我们 watcher
 * 之后的一两帧里才变高。只盯文本长度的 watcher 会漏掉这一拍，所以再盯一层盒模型：
 * 流里任何一行的尺寸变了就补一次贴底（仍然尊重「用户往上翻历史时不打扰」）。
 */
let streamObserver: ResizeObserver | null = null
function observeStreamRows(): void {
  const body = streamBody.value
  if (streamObserver === null || body === null) return
  streamObserver.disconnect()
  for (const row of body.children) streamObserver.observe(row)
}

onMounted(() => {
  if (!projectAvailable.value) return emit('close')
  window.addEventListener('keydown', handleKeydown, true)
  document.addEventListener('pointerdown', handleDocumentPickerOutside)
  if (typeof ResizeObserver !== 'undefined') {
    streamObserver = new ResizeObserver(() => { void scrollToLatest() })
    observeStreamRows()
  }
  initialLoad = load()
  connectEvents()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown, true)
  document.removeEventListener('pointerdown', handleDocumentPickerOutside)
  disposed = true
  flushPersistDraft()
  if (scrollRafId !== null) { cancelAnimationFrame(scrollRafId); scrollRafId = null }
  if (liveClockTimer !== undefined) { clearInterval(liveClockTimer); liveClockTimer = undefined }
  if (reconnectTimer !== undefined) clearTimeout(reconnectTimer)
  socket?.close()
  streamObserver?.disconnect()
  streamObserver = null
  for (const record of persistedMessages.values()) if (record.timer !== undefined) clearTimeout(record.timer)
  persistedMessages.clear()
  if (pendingRunTimer !== undefined) clearTimeout(pendingRunTimer)
})

// 本轮结束后收回减淡豁免，同时驱动实时 token 速度每秒刷新。
watch(runActive, active => {
  if (!active) {
    liveCardId.value = null
    if (liveClockTimer !== undefined) { clearInterval(liveClockTimer); liveClockTimer = undefined }
    return
  }
  liveNowTick.value = Date.now()
  if (liveClockTimer === undefined) {
    liveClockTimer = setInterval(() => { liveNowTick.value = Date.now() }, 1_000)
  }
}, { immediate: true })
// 流内容变化时跟随最新输出（用户往上翻历史时不打扰），并把新行纳入尺寸监听。
watch([() => visibleLines.value.length, () => visibleLines.value.at(-1)?.text.length ?? 0, runActive, runningLabel],
  () => { observeStreamRows(); void scrollToLatest() }, { flush: 'post' })
// 从坞里恢复的窗口此前没有布局，恢复后再贴一次底。
watch(() => props.minimized, minimized => { if (minimized !== true) void scrollToLatest(true) })

watch(projectId, async () => {
  emit('projectChange', projectId.value)
  lines.value = []
  attachedImages.value = []
  mcpWarningShown = false
  selectedCardId.value = ''
  sessionCard.value = null
  sawLiveOutput.value = false
  endPendingRun()
  liveCardId.value = null
  await load()
  connectEvents()
})
</script>

<template>
  <Teleport to="body">
    <div v-if="!minimized" class="tool-sheet-backdrop" aria-hidden="true" @pointerdown.stop.prevent @click.stop.prevent="emit('minimize')" />
    <section
      ref="panel"
      class="tool-window agent-panel"
      :class="{ minimized }"
      :style="panelStyle"
      aria-label="任务会话"
      @pointerdown.capture="emit('focus')"
    >
      <header class="agent-header">
        <div class="agent-heading">
          <span class="agent-dot" :class="{ offline: !connected }" />
          <strong :title="sessionLabel">{{ sessionLabel }}</strong>
          <span class="agent-status-pill" :class="{ offline: !connected }">{{ connected ? '在线' : '重连中' }}</span>
        </div>
        <div class="window-actions">
          <button class="agent-header-btn" type="button" aria-label="重命名窗口" title="重命名窗口" @click="emit('rename')"><Pencil :size="14" /></button>
          <button
            class="agent-header-btn"
            :class="{ active: historyOpen }"
            type="button"
            aria-label="执行记录"
            :title="historyOpen ? '收起执行记录' : '执行记录'"
            @click="historyOpen = !historyOpen"
          >
            <History :size="14" />
          </button>
          <button
            class="agent-header-btn"
            type="button"
            aria-label="清空对话"
            title="清空对话"
            :disabled="lines.length === 0"
            @click="lines = []"
          >
            <Trash2 :size="14" />
          </button>
          <span class="agent-header-sep" aria-hidden="true" />
          <button class="agent-header-btn agent-minimize-btn" type="button" aria-label="收起保持后台运行" title="收起" @click="emit('minimize')"><ChevronDown :size="17" /></button>
          <button class="agent-header-btn is-close" type="button" aria-label="关闭任务会话" title="关闭" @click="emit('close')"><X :size="16" /></button>
        </div>
      </header>

      <div class="agent-context-bar">
        <div class="agent-context-selects">
          <AppSelect v-model="projectId" class="agent-pill-select" :options="projectOptions" :title="project?.path" aria-label="项目" />
          <AppSelect v-model="selectedCardId" class="agent-pill-select" :options="sessionOptions" aria-label="会话" />
        </div>
      </div>

      <p v-if="error" class="inline-error agent-error" role="alert">{{ error }}</p>

      <section class="agent-stream" aria-live="polite">
        <div ref="streamBody" class="agent-stream-body" @scroll.passive="onStreamScroll">
          <div v-if="visibleLines.length === 0 && !runActive" class="agent-stream-empty">
            <Bot :size="26" />
            <strong>开始新的任务会话</strong>
            <span>向本地 CLI 下发指令，或选择一张看板卡片继续推进</span>
          </div>
          <article
            v-for="line in renderedLines"
            :key="line.id"
            class="agent-message"
            :data-role="line.stream"
            :data-channel="line.channel ?? 'answer'"
            :class="{ dimmed: isDimmed(line) }"
          >
            <!-- 思考区块：与正文完全分离，默认跟随流自动展开，定稿后收起。
                 用户手点过一次之后以点击为准（thoughtOverride）。 -->
            <div v-if="line.channel === 'reasoning'" class="agent-thought">
              <button
                class="agent-thought-toggle"
                type="button"
                :aria-expanded="isThoughtOpen(line)"
                @click="toggleThought(line)"
              >
                <ChevronRight :size="12" class="agent-thought-chevron" />
                <span>{{ thoughtLabel(line) }}</span>
              </button>
              <div v-show="isThoughtOpen(line)" class="agent-thought-body">
                <MarkdownRender
                  mode="chat"
                  html-policy="escape"
                  :custom-id="MARKSTREAM_CUSTOM_ID"
                  :content="line.output.body"
                  :final="line.id !== streamingLineId"
                  :fade="false"
                  :max-live-nodes="0"
                  :batch-rendering="true"
                  :render-batch-size="16"
                  :render-batch-delay="8"
                  :render-batch-budget-ms="4"
                  :render-code-blocks-as-pre="true"
                  :typewriter="false"
                />
              </div>
            </div>
            <div v-else class="chat-bubble">
              <!-- 助手输出走流式 Markdown 渲染器：同一行永远是同一个 content 字符串，
                   未定稿的行（本轮还在跑的最后一行）用 :final="false"，已完成的用 :final="true"。
                   typewriter 关闭：它把 DOM 显现钉在固定 ~2.4KB/s（实测 9.9KB 单块要 4s），
                   Agent 的输出量级下会长期落后真实进度；关闭后同一块在一个渲染批内落地。 -->
              <MarkdownRender
                v-if="line.stream === 'assistant'"
                mode="chat"
                html-policy="escape"
                :custom-id="MARKSTREAM_CUSTOM_ID"
                :content="line.output.body"
                :final="line.id !== streamingLineId"
                :fade="false"
                :max-live-nodes="0"
                :batch-rendering="true"
                :render-batch-size="16"
                :render-batch-delay="8"
                :render-batch-budget-ms="4"
                :render-code-blocks-as-pre="true"
                :typewriter="false"
              />
              <!-- 用户气泡是自己的指令，不是要渲染的 Markdown：维持纯文本。 -->
              <template v-else>
                <div v-if="line.images && line.images.length > 0" class="chat-bubble-images">
                  <a v-for="img in line.images" :key="img.filename" :href="img.url" target="_blank" rel="noopener noreferrer" :title="img.originalName">
                    <img :src="img.url" :alt="img.originalName" />
                  </a>
                </div>
                <p>{{ line.output.body }}</p>
              </template>
              <div v-if="line.stream === 'assistant' && line.output.targets.length" class="memory-chips">
                <BookMarked :size="13" />项目记忆
                <code v-for="target in line.output.targets" :key="target">{{ target }}</code>
              </div>
            </div>
          </article>
          <!-- 流内运行标记：Agent 在跑的时候，正文区必须自己说明「在跑」，而不是只留一片空白。 -->
          <div v-if="runActive" class="agent-message agent-running" data-role="assistant" role="status">
            <div class="chat-bubble">
              <span class="agent-running-dot" />
              <span>{{ runningLabel }}</span>
            </div>
          </div>
        </div>
      </section>

      <section v-if="historyOpen" class="agent-history">
        <h3>会话与执行记录</h3>
        <ol>
          <li v-for="execution in executions.slice(0, 12)" :key="execution.id" :class="{ selected: execution.cardId === selectedCardId }" @click="selectExecution(execution)">
            <span :data-status="execution.status">{{ execution.status }}</span>
            <strong>{{ execution.adapterType }}</strong>
            <time>{{ new Date(execution.startedAt).toLocaleString() }}</time>
            <small>{{ executionTokenMetrics(execution).compactLine || `IN ${execution.inputTokens ?? 0} / OUT ${execution.outputTokens ?? 0}` }}</small>
          </li>
        </ol>
      </section>

      <section class="agent-composer">
        <div v-if="documentPath" class="agent-attached-doc">
          <FileText :size="12" />
          <span :title="documentPath">{{ documentPath.split('/').pop() }}</span>
          <button type="button" aria-label="移除文档" title="移除文档" @click="documentPath = ''"><X :size="11" /></button>
        </div>
        <div
          class="agent-input-box"
          :class="{ 'is-dragover': dragOver }"
          @dragover.prevent="dragOver = true"
          @dragleave.self="dragOver = false"
          @drop.prevent="handleDrop"
        >
          <div v-if="attachedImages.length > 0 || uploadingImages" class="agent-attached-images">
            <div v-for="img in attachedImages" :key="img.filename" class="agent-image-chip" :title="img.path">
              <img :src="img.url" :alt="img.originalName" />
              <span>{{ img.originalName }}</span>
              <button type="button" aria-label="移除图片" title="移除图片" @click="removeAttachedImage(img.filename)">
                <X :size="11" />
              </button>
            </div>
            <span v-if="uploadingImages" class="agent-image-uploading">上传图片中…</span>
          </div>
          <div v-if="documentPickerOpen" ref="documentPickerEl" class="document-picker-popover">
            <div class="document-picker-head">
              <span>选择参考文档</span>
              <button class="agent-header-btn" type="button" aria-label="关闭文档选择器" title="关闭" @click="documentPickerOpen = false"><X :size="13" /></button>
            </div>
            <input v-model="documentQuery" placeholder="过滤文档名称或路径…" aria-label="过滤文档" @keydown.esc.stop="documentPickerOpen = false" />
            <p v-if="documentLoading" class="muted-copy">正在读取文档…</p>
            <button v-for="file in filteredDocumentFiles" :key="file.path" type="button" class="document-picker-item" @click="chooseDocument(file)">
              <FileText :size="13" /><span>{{ file.relativePath }}</span>
            </button>
            <p v-if="!documentLoading && filteredDocumentFiles.length === 0" class="muted-copy">没有匹配的 Markdown 文档</p>
          </div>
          <input
            ref="imageFileInput"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            @change="handleImageInputChange"
          />
          <textarea
            v-model="instruction"
            rows="2"
            maxlength="32768"
            placeholder="输入指令…（支持粘贴或拖拽图片）"
            :disabled="project?.status !== 'active'"
            @paste="handlePaste"
            @keydown.meta.enter.prevent="run"
            @keydown.ctrl.enter.prevent="run"
          />
          <div class="agent-input-toolbar">
            <div class="agent-input-left">
              <AppSelect v-model="adapterType" class="agent-pill-select agent-adapter-select" :options="adapterOptions" aria-label="Agent" />
              <AppSelect v-model="permissionMode" class="agent-pill-select agent-perm-select" :options="permissionOptions" aria-label="权限" />
              <button class="composer-ghost" type="button" title="附加图片（也支持直接粘贴/拖拽）" :disabled="busy || uploadingImages || project === null || attachedImages.length >= MAX_ATTACHED_IMAGES" @click="openImagePicker"><ImagePlus :size="13" /><span>图片</span></button>
              <button ref="documentPickerButton" class="composer-ghost" type="button" title="附加项目文档" :disabled="busy || project === null" @click="toggleDocumentPicker"><FileText :size="13" /><span>文档</span></button>
            </div>
            <div class="agent-input-right">
              <button v-if="activeExecution" class="agent-send is-stop" type="button" :disabled="busy" aria-label="停止执行" title="停止" @click="stop">
                <span class="stop-square" aria-hidden="true" />
              </button>
              <button v-else class="agent-send" type="button" :disabled="busy || uploadingImages || (!instruction.trim() && attachedImages.length === 0) || project?.status !== 'active'" aria-label="发送并执行" title="发送并执行（⌘/Ctrl + Enter）" @click="run">
                <ArrowUp :size="14" />
              </button>
            </div>
          </div>
        </div>
        <div v-if="activeExecution || lines.length > 0 || footerTokenLine" class="agent-foot">
          <div class="agent-foot-status">
            <span v-if="activeExecution" class="execution-indicator"><span /> {{ activeExecution.adapterType }} 正在执行…</span>
            <span v-if="footerTokenLine" class="agent-token-metrics" :title="footerTokenLine">{{ footerTokenLine }}</span>
          </div>
          <div v-if="lines.length > 0" class="agent-foot-actions">
            <button class="composer-ghost" type="button" title="从对话生成需求卡" :disabled="busy || project === null" @click="formRequirement">形成需求卡</button>
            <button class="composer-ghost" type="button" :title="bookmark?.id ? '打开这条备忘' : '将对话记为备忘'" :disabled="busy || runActive || project === null || !memoText" @click="saveMemo"><StickyNote :size="13" /><span>{{ bookmark?.id ? '查看备忘' : '记为备忘' }}</span></button>
          </div>
        </div>
      </section>

      <template v-if="resizable">
        <span class="tool-resize" data-edge="n" title="拖动调整高度" @pointerdown.prevent="startResize('n', $event)" />
        <span class="tool-resize" data-edge="w" title="拖动调整宽度" @pointerdown.prevent="startResize('w', $event)" />
        <span class="tool-resize" data-edge="nw" title="拖动调整尺寸" @pointerdown.prevent="startResize('nw', $event)" />
      </template>
    </section>
  </Teleport>
</template>

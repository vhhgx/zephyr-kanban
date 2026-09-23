<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowUp, BookMarked, Bot, ChevronRight, CircleStop, FileText, Play, StickyNote, Trash2, X } from '@lucide/vue'
import type { AgentEvent, Card, Execution, Project, DocumentFile } from '@zephyr-kanban/core'
import MarkdownRender from 'markstream-vue'
import { api, type RuntimeInfo } from '../api/client.ts'
import { preferredPermissionMode } from '../agent-options.ts'
import { useAgentSelection } from '../agent-selection.ts'
import { MARKSTREAM_CUSTOM_ID } from '../markstream.ts'
import { clampToolWindowSize } from '../stores/windows.ts'
import AppSelect from './AppSelect.vue'

const props = defineProps<{
  projects: readonly Project[]
  initialProjectId: string
  cards: readonly Card[]
  windowIndex: number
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
}

const runtime = ref<RuntimeInfo | null>(null)
const projectId = ref(props.initialProjectId)
const executions = ref<readonly Execution[]>([])
const selectedCardId = ref('')
const sessionCard = ref<Card | null>(null)
const requirementSessionId = ref<string | null>(null)
const { adapterType, permissionMode, adapterOptions, permissionOptions } = useAgentSelection(runtime, 'write')
const instruction = ref('')
const documentPath = ref('')
const documentPickerOpen = ref(false)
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
// Agent 会把结构化协议写进 stdout；会话记录保留原文，但展示层折叠为记忆芯片。
const MEMORY_WRITE_PATTERN = /<<<MEMORY_WRITE>>>([\s\S]*?)<<<END_MEMORY_WRITE>>>/g
function memoryWriteTargets(text: string): string[] {
  const targets: string[] = []
  for (const match of text.matchAll(MEMORY_WRITE_PATTERN)) {
    try {
      const parsed = JSON.parse(match[1] ?? '') as { target_file?: unknown }
      targets.push(typeof parsed.target_file === 'string' ? parsed.target_file : '项目记忆')
    } catch { targets.push('项目记忆') }
  }
  return targets
}
function displayText(text: string): string {
  return text.replace(MEMORY_WRITE_PATTERN, '').replace(/\n{3,}/g, '\n\n').trim()
}
function sessionIdFromTag(tag: string): string | null {
  const compact = tag.startsWith('rs:') ? tag.slice(3) : tag.startsWith('requirement-session:') ? tag.slice('requirement-session:'.length) : ''
  if (!/^[0-9a-f]{32}$/i.test(compact)) return tag.startsWith('requirement-session:') && compact.length <= 36 ? compact : null
  return `${compact.slice(0,8)}-${compact.slice(8,12)}-${compact.slice(12,16)}-${compact.slice(16,20)}-${compact.slice(20)}`
}

function persistDraft(): void {
  if (typeof localStorage === 'undefined') return
  localStorage.setItem(draftStorageKey.value, JSON.stringify({ lines: lines.value, updatedAt: Date.now() }))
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
const availableCards = computed(() => props.cards.filter(card => card.projectId === projectId.value))
const selectedCard = computed(() => availableCards.value.find(card => card.id === selectedCardId.value) ?? sessionCard.value)
const activeExecution = computed(() => executions.value.find(item => item.cardId === selectedCardId.value
  && (item.status === 'pending' || item.status === 'running')) ?? null)
const visibleLines = computed(() => lines.value.filter(item => item.stream === 'user' || item.stream === 'assistant'))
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
let pendingRunTimer: ReturnType<typeof setTimeout> | undefined
const runActive = computed(() => activeExecution.value !== null || pendingRun.value)
const runningLabel = computed(() => {
  if (!runActive.value) return ''
  const who = activeExecution.value?.adapterType ?? (adapterType.value === '' ? 'Agent' : adapterType.value)
  if (sawLiveOutput.value) return `${who} 正在执行…`
  if (activeExecution.value !== null) return `${who} 正在执行，等待首个输出…`
  return `${who} 正在启动…`
})
const projectOptions = computed(() => props.projects.map(item => ({ value: item.id, label: item.name })))
const sessionOptions = computed(() => [
  { value: '', label: '新需求会话（未绑定卡片）' },
  ...availableCards.value.map(card => ({ value: card.id, label: card.type === 'project' ? '项目审查' : card.title })),
])
// 头部标题：当前会话卡（无绑定即新需求会话）。
const sessionLabel = computed(() => selectedCard.value?.title ?? '新需求会话')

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

type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

/** 边缘拖拽改尺寸（仅桌面平铺态）：西 / 北把手跟随指针，东 / 南把手钉住行边向内收放。 */
function startResize(edge: ResizeEdge, event: PointerEvent): void {
  const handle = event.currentTarget as HTMLElement | null
  if (props.tileRight === null || handle === null) return
  const origin = { x: event.clientX, y: event.clientY, width: size.value.width, height: size.value.height }
  const move = (moveEvent: PointerEvent): void => {
    const dx = moveEvent.clientX - origin.x
    const dy = moveEvent.clientY - origin.y
    const width = edge.includes('e') ? origin.width + dx : edge.includes('w') ? origin.width - dx : origin.width
    const height = edge.includes('s') ? origin.height + dy : edge.includes('n') ? origin.height - dy : origin.height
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

/** 跟随最新输出：默认贴底；用户自己翻看历史时不打扰，直到再次贴底或主动发指令。 */
async function scrollToLatest(force = false): Promise<void> {
  if (!force && !stickToLatest) return
  stickToLatest = true
  await nextTick()
  const body = streamBody.value
  if (body !== null) body.scrollTop = body.scrollHeight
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

function append(stream: ConsoleLine['stream'], text: string, cardId: string | null = null, channel: ConsoleLine['channel'] = undefined): void {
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
  const line: ConsoleLine = { id: ++lineId, stream, text, cardId, channel }
  lines.value = [...lines.value, line].slice(-500)
  persistDraft()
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
    const message = JSON.parse(String(event.data)) as {
      type?: string
      cardId?: string
      payload?: AgentEvent | Execution
      executions?: Execution[]
    }
    if (message.type === 'snapshot' && Array.isArray(message.executions)) {
      executions.value = message.executions
      if (hasRecordForLiveCard(message.executions)) endPendingRun()
    }
    if (message.type === 'execution' && message.payload !== undefined) {
      const execution = message.payload as Execution
      upsertExecution(execution)
      if (execution.cardId === liveCardId.value) endPendingRun()
    }
    if (message.type === 'agent' && message.payload !== undefined) {
      const payload = message.payload as AgentEvent
      if (payload.type === 'stdout') {
        const cardId = message.cardId ?? null
        append('assistant', payload.text, cardId, payload.stream === 'reasoning' ? 'reasoning' : undefined)
        // 本轮已经吐字：运行态从「等待首个输出」切成「正在执行」。
        if (cardId === null || liveCardId.value === null || cardId === liveCardId.value) sawLiveOutput.value = true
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
    const [runtimeInfo, history] = await Promise.all([api.runtime(), api.projectExecutions(projectId.value)])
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

async function run(): Promise<void> {
  if (busy.value || instruction.value.trim() === '' || project.value === null) return
  busy.value = true
  error.value = null
  try {
    // 面板一打开就能输入：等首屏初始化落地再发指令，否则会带着空的 adapter / 权限启动，
    // 并且随后返回的 load() 会覆盖掉这一轮刚建立的会话绑定。
    await initialLoad
    const text = instruction.value.trim()
    pendingRun.value = true
    sawLiveOutput.value = false
    liveCardId.value = selectedCard.value?.id ?? null
    if (pendingRunTimer !== undefined) clearTimeout(pendingRunTimer)
    pendingRunTimer = setTimeout(endPendingRun, PENDING_RUN_TIMEOUT_MS)
    void scrollToLatest(true)
    if (selectedCard.value === null) {
      append('user', text)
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
      append('user', text, selectedCard.value.id)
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

async function saveMemo(): Promise<void> {
  if (busy.value || project.value === null) return
  const content = visibleLines.value.map(line => line.text).join('\n\n').trim()
  if (content === '') return
  busy.value = true
  try {
    const title = (content.split('\n')[0] ?? '备忘').slice(0, 60)
    const card = await api.createCard({
      projectId: project.value.id,
      type: 'memo',
      title,
      body: content,
      columnKey: 'backlog',
      tags: ['备忘'],
    })
    if (requirementSessionId.value) await api.updateRequirementSession(requirementSessionId.value, 'formed', content)
    selectedCardId.value = card.id
    sessionCard.value = card
    append('system', `已记为备忘「${title}」，AI 分析中`)
    localStorage.removeItem(draftStorageKey.value)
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

async function openDocumentPicker(): Promise<void> {
  if (project.value === null) return
  documentPickerOpen.value = true
  documentLoading.value = true
  try { documentFiles.value = (await api.documentIndex(project.value.id)).files }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '无法读取文档列表' }
  finally { documentLoading.value = false }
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
  // 焦点在面板内（如指令输入框）时 Esc 不关窗，避免误关。
  if (panel.value.contains(event.target as Node)) return
  if (document.querySelector('[role="dialog"]:not(.tool-window)') !== null) return
  const visibleTools = [...document.querySelectorAll<HTMLElement>('.tool-window:not(.minimized)')]
  const topLayer = Math.max(...visibleTools.map(item => Number.parseInt(getComputedStyle(item).zIndex, 10) || 0))
  if (!visibleTools.includes(panel.value) || Number.parseInt(getComputedStyle(panel.value).zIndex, 10) !== topLayer) return
  event.preventDefault()
  emit('close')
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
  window.addEventListener('keydown', handleKeydown, true)
  if (typeof ResizeObserver !== 'undefined') {
    streamObserver = new ResizeObserver(() => { void scrollToLatest() })
    observeStreamRows()
  }
  initialLoad = load()
  connectEvents()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown, true)
  disposed = true
  if (reconnectTimer !== undefined) clearTimeout(reconnectTimer)
  socket?.close()
  streamObserver?.disconnect()
  streamObserver = null
  for (const record of persistedMessages.values()) if (record.timer !== undefined) clearTimeout(record.timer)
  persistedMessages.clear()
  if (pendingRunTimer !== undefined) clearTimeout(pendingRunTimer)
})

// 本轮结束后收回减淡豁免（此后它会按「历史」规则正常变淡）。
watch(runActive, active => { if (!active) liveCardId.value = null })
// 流内容变化时跟随最新输出（用户往上翻历史时不打扰），并把新行纳入尺寸监听。
watch([() => visibleLines.value.length, () => visibleLines.value.at(-1)?.text.length ?? 0, runActive, runningLabel],
  () => { observeStreamRows(); void scrollToLatest() }, { flush: 'post' })
// 从坞里恢复的窗口此前没有布局，恢复后再贴一次底。
watch(() => props.minimized, minimized => { if (minimized !== true) void scrollToLatest(true) })

watch(projectId, async () => {
  emit('projectChange', projectId.value)
  lines.value = []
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
    <section
      ref="panel"
      class="tool-window agent-panel"
      :class="{ minimized }"
      :style="panelStyle"
      aria-label="Agent GUI 工作台"
      @pointerdown.capture="emit('focus')"
    >
      <header class="agent-header">
        <div class="agent-heading">
          <span class="agent-dot" />
          <strong>{{ sessionLabel }}</strong>
          <small>{{ connected ? '在线' : '重新连接中' }} · {{ adapterType || '未选择 Agent' }}</small>
        </div>
        <div class="window-actions">
          <button class="window-minimize" type="button" aria-label="最小化 Agent GUI" title="最小化" @click="emit('minimize')">−</button>
          <button class="icon-button" type="button" aria-label="关闭 Agent GUI" title="关闭" @click="emit('close')"><X :size="17" /></button>
        </div>
      </header>

      <div class="composer-controls agent-controls">
        <label class="agent-inline-select">项目<AppSelect v-model="projectId" :options="projectOptions" aria-label="项目" /></label>
        <label class="agent-inline-select">会话<AppSelect v-model="selectedCardId" :options="sessionOptions" aria-label="会话" /></label>
        <label class="agent-inline-select">Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="Agent" /></label>
        <label class="agent-inline-select">权限<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限" /></label>
        <button class="composer-ghost" type="button" :disabled="busy || project === null" @click="openDocumentPicker"><FileText :size="14" /> 文档</button>
        <span v-if="documentPath" class="selected-document">{{ documentPath.split('/').pop() }}</span>
        <code class="agent-cwd" :title="project?.path">cwd: {{ project?.path }}</code>
        <div v-if="documentPickerOpen" class="document-picker-popover">
          <input v-model="documentQuery" placeholder="过滤文档名称或路径…" aria-label="过滤文档" />
          <p v-if="documentLoading" class="muted-copy">正在读取文档…</p>
          <button v-for="file in filteredDocumentFiles" :key="file.path" type="button" class="document-picker-item" @click="chooseDocument(file)">
            <FileText :size="14" /><span>{{ file.relativePath }}</span>
          </button>
          <p v-if="!documentLoading && filteredDocumentFiles.length === 0" class="muted-copy">没有匹配的 Markdown 文档</p>
        </div>
      </div>

      <p v-if="error" class="inline-error agent-error" role="alert">{{ error }}</p>

      <section class="agent-stream" aria-live="polite">
        <div ref="streamBody" class="agent-stream-body" @scroll.passive="onStreamScroll">
          <div v-if="visibleLines.length === 0 && !runActive" class="agent-stream-empty">
            <Bot :size="26" />
            <strong>开始新的对话</strong>
            <span>向 Agent 描述需求，或从需求池选择一张卡片继续会话</span>
          </div>
          <article
            v-for="line in visibleLines"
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
                  :content="displayText(line.text)"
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
                :content="displayText(line.text)"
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
              <!-- 用户气泡是自己的指令，不是要渲染的 Markdown：维持纯文本（displayText）。 -->
              <p v-else>{{ displayText(line.text) }}</p>
              <div v-if="line.stream === 'assistant' && memoryWriteTargets(line.text).length" class="memory-chips">
                <span v-for="target in memoryWriteTargets(line.text)" :key="target"><BookMarked :size="12" /> 已写入 {{ target }}</span>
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

      <section class="agent-history-toggle">
        <button class="composer-ghost" type="button" @click="historyOpen = !historyOpen"><Play :size="13" /> {{ historyOpen ? '收起执行记录' : '执行记录' }}</button>
        <button class="icon-button" type="button" aria-label="清空对话" title="清空对话" @click="lines = []"><Trash2 :size="14" /></button>
      </section>
      <section v-if="historyOpen" class="agent-history">
        <h3>会话与执行记录</h3>
        <ol>
          <li v-for="execution in executions.slice(0, 12)" :key="execution.id" :class="{ selected: execution.cardId === selectedCardId }" @click="selectExecution(execution)">
            <span :data-status="execution.status">{{ execution.status }}</span>
            <strong>{{ execution.adapterType }}</strong>
            <time>{{ new Date(execution.startedAt).toLocaleString() }}</time>
            <small>IN {{ execution.inputTokens ?? 0 }} / OUT {{ execution.outputTokens ?? 0 }}</small>
          </li>
        </ol>
      </section>

      <section class="agent-composer">
        <div class="agent-input-box">
          <textarea
            v-model="instruction"
            rows="2"
            maxlength="32768"
            placeholder="给所选卡片补充指令，并启动或继续对应 Agent 会话"
            :disabled="project?.status !== 'active'"
            @keydown.meta.enter.prevent="run"
            @keydown.ctrl.enter.prevent="run"
          />
          <button v-if="activeExecution" class="agent-send is-stop" type="button" :disabled="busy" aria-label="停止执行" title="停止" @click="stop">
            <CircleStop :size="15" />
          </button>
          <button v-else class="agent-send" type="button" :disabled="busy || !instruction.trim() || project?.status !== 'active'" aria-label="发送并执行" title="发送并执行（⌘/Ctrl + Enter）" @click="run">
            <ArrowUp :size="15" />
          </button>
        </div>
        <div class="agent-foot">
          <span v-if="activeExecution" class="execution-indicator"><span /> {{ activeExecution.adapterType }} 正在执行</span>
          <span v-else class="composer-hint">{{ selectedCard?.sessionId ? '将优先恢复已有会话' : '将创建短会话并注入知识库' }}</span>
          <div class="composer-actions">
            <button class="composer-ghost" type="button" :disabled="busy || lines.length === 0 || project === null" @click="formRequirement">形成需求卡</button>
            <button class="composer-ghost" type="button" :disabled="busy || lines.length === 0 || project === null" @click="saveMemo"><StickyNote :size="14" /> 记为备忘</button>
          </div>
        </div>
      </section>

      <template v-if="resizable">
        <span class="tool-resize" data-edge="n" @pointerdown.prevent="startResize('n', $event)" />
        <span class="tool-resize" data-edge="s" @pointerdown.prevent="startResize('s', $event)" />
        <span class="tool-resize" data-edge="w" @pointerdown.prevent="startResize('w', $event)" />
        <span class="tool-resize" data-edge="e" @pointerdown.prevent="startResize('e', $event)" />
        <span class="tool-resize" data-edge="nw" @pointerdown.prevent="startResize('nw', $event)" />
        <span class="tool-resize" data-edge="ne" @pointerdown.prevent="startResize('ne', $event)" />
        <span class="tool-resize" data-edge="sw" @pointerdown.prevent="startResize('sw', $event)" />
        <span class="tool-resize" data-edge="se" @pointerdown.prevent="startResize('se', $event)" />
      </template>
    </section>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  ArrowUp,
  AtSign,
  Bot,
  Bug,
  ChevronRight,
  FileText,
  ImagePlus,
  Layers,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  PanelLeft,
  Search,
  Sparkles,
  StickyNote,
  Trash2,
  X,
} from '@lucide/vue'
import type { BoardMode, Card, DocumentFile, Project, RequirementSession, RequirementSessionMessage, SessionFeatureLink, SessionProgress, SessionSnapshot } from '@zephyr-kanban/core'
import MarkdownRender from 'markstream-vue'
import { api, type RuntimeInfo } from '../api/client.ts'
import { fromConversation } from '../api/memos.ts'
import { uuid } from '../uuid.ts'
import { preferredPermissionMode } from '../agent-options.ts'
import { useAgentSelection } from '../agent-selection.ts'
import { MARKSTREAM_CUSTOM_ID } from '../markstream.ts'
import { loadRuntime } from '../runtime-cache.ts'
import AppSelect from './AppSelect.vue'
import ReplyProjectSelect from './ReplyProjectSelect.vue'
import SessionFeatureDialog from './SessionFeatureDialog.vue'
import SessionActivity from './SessionActivity.vue'
import { sessionTimeline } from './sessionTimeline.ts'
import { useConversationLayout } from './useConversationLayout.ts'
import { MAX_ATTACHED_IMAGES, useConversationImages } from './useConversationImages.ts'

const props = defineProps<{
  open: boolean
  projects: readonly Project[]
  cards: readonly Card[]
  mode?: BoardMode
}>()

const emit = defineEmits<{
  close: []
  changed: [card: Card]
  openCard: [id: string]
  openMemo: [id: string]
  memoSaved: []
  toast: [message: string]
}>()

interface ChatItem {
  readonly id: string
  readonly role: 'user' | 'assistant' | 'system'
  readonly channel: NonNullable<RequirementSessionMessage['channel']>
  readonly content: string
  readonly streaming?: boolean
  readonly progress?: SessionProgress
  readonly images?: readonly { filename: string; originalName: string; url: string }[]
}

const sessions = ref<readonly RequirementSession[]>([])
const activeSessionId = ref<string | null>(null)
const messages = ref<readonly ChatItem[]>([])
const streamingAnswer = ref('')
const streamingReasoning = ref('')
const progress = shallowRef<SessionProgress | null>(null)
const running = computed(() => progress.value !== null)
const reconnecting = ref(false)
let turnId: string | undefined
const loadingSessions = ref(false)
const sending = ref(false)
const selecting = ref(false)
let selectionGeneration = 0
const error = ref<string | null>(null)

const {
  expanded, sidebarOpen, mobile, overlay, resizing, shellStyle, width, minWidth, maxWidth,
  startResizeDrawer, adjustWidth, resetWidth,
  inputHeight, minInputHeight, maxInputHeight, startResizeInput, adjustInputHeight, resetInputHeight, finishResize,
} = useConversationLayout()
const sessionQuery = ref('')

/** 作用域：'' 表示全局（全看板只读），否则为具体项目 ID。 */
const scopeProjectId = ref('')
const instruction = ref('')
const runtime = ref<RuntimeInfo | null>(null)
const { adapterType, permissionMode, adapterOptions, permissionOptions } = useAgentSelection(runtime, 'review')

const attachedCardIds = ref<string[]>([])
const attachedDocumentPaths = ref<string[]>([])
const { attachedImages, addImages, removeImage, clearImages, uploadImages } = useConversationImages()
const uploadingImages = ref(false)
const dragOver = ref(false)
const imageFileInput = ref<HTMLInputElement | null>(null)
const attachMenuMode = ref<'card' | 'doc' | null>(null)
const attachQuery = ref('')
const docFiles = ref<readonly DocumentFile[]>([])
const docLoading = ref(false)

const streamBody = ref<HTMLElement | null>(null)
const inputEl = ref<HTMLTextAreaElement | null>(null)
const attachPopoverEl = ref<HTMLElement | null>(null)
const thoughtOverride = ref<Record<string, boolean>>({})

let socket: WebSocket | null = null
let socketGeneration = 0
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
let scrollRaf: number | null = null
let stickToBottom = true
let disposed = false
let finishedTurns = 0

const activeSession = computed(() => sessions.value.find(item => item.id === activeSessionId.value) ?? null)
const scopeProject = computed(() => props.projects.find(item => item.id === scopeProjectId.value) ?? null)

const scopeOptions = computed(() => [
  { value: '', label: '全局 · 全看板（只读）' },
  ...props.projects.map(project => ({ value: project.id, label: `项目 · ${project.name}` })),
])

const filteredSessions = computed(() => {
  const q = sessionQuery.value.trim().toLowerCase()
  if (q === '') return sessions.value
  return sessions.value.filter(item => (item.title || '新对话').toLowerCase().includes(q))
})

const attachableCards = computed(() => {
  const q = attachQuery.value.trim().toLowerCase()
  const base = props.cards.filter(card =>
    card.archivedAt === null
    && card.type !== 'project'
    && (scopeProjectId.value === '' || card.projectId === scopeProjectId.value),
  )
  const filtered = q === ''
    ? base
    : base.filter(card => card.title.toLowerCase().includes(q) || `#${card.cardNumber}`.includes(q))
  return filtered.slice(0, 20)
})

const filteredDocs = computed(() => {
  const q = attachQuery.value.trim().toLowerCase()
  if (q === '') return docFiles.value.slice(0, 20)
  return docFiles.value.filter(file => file.relativePath.toLowerCase().includes(q)).slice(0, 20)
})

const attachedCards = computed(() =>
  attachedCardIds.value
    .map(id => props.cards.find(card => card.id === id))
    .filter((card): card is Card => card !== undefined),
)

const displayItems = computed<readonly ChatItem[]>(() => {
  const list: ChatItem[] = [...messages.value]
  if (streamingReasoning.value !== '') {
    list.push({
      id: '__stream_reasoning__',
      role: 'assistant',
      channel: 'reasoning',
      content: streamingReasoning.value,
      streaming: true,
    })
  }
  if (streamingAnswer.value !== '' || progress.value) {
    list.push({
      id: '__stream_answer__',
      role: 'assistant',
      channel: 'answer',
      content: streamingAnswer.value,
      ...(progress.value ? { progress: progress.value } : {}),
      streaming: true,
    })
  }
  return list
})

function isThoughtOpen(item: ChatItem): boolean {
  const override = thoughtOverride.value[item.id]
  if (override !== undefined) return override
  return item.streaming === true
}

function toggleThought(item: ChatItem): void {
  thoughtOverride.value = { ...thoughtOverride.value, [item.id]: !isThoughtOpen(item) }
}

function mapStoredMessage(msg: RequirementSessionMessage): ChatItem {
  return {
    id: msg.id,
    role: msg.role,
    channel: msg.channel ?? 'answer',
    content: msg.content,
    ...(msg.progress ? { progress: msg.progress } : {}),
    ...(msg.images?.length ? {
      images: msg.images.map(({ projectId, filename, originalName }) => {
        const scope = projectId === null
          ? `requirement-sessions/${encodeURIComponent(msg.sessionId)}`
          : `projects/${encodeURIComponent(projectId)}`
        return { filename, originalName, url: `/api/v1/${scope}/attachments/${encodeURIComponent(filename)}` }
      }),
    } : {}),
  }
}

function openChatCard(event: MouseEvent): void {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return
  const link = event.target instanceof Element ? event.target.closest('a') : null
  const href = link?.getAttribute('href')
  if (!href?.startsWith('?card=')) return
  const id = new URLSearchParams(href).get('card')
  if (!id || !/^[\w-]{1,128}$/.test(id)) return
  event.preventDefault()
  event.stopPropagation()
  emit('openCard', id)
}

function failedDirectoryCheck(item: ChatItem): boolean {
  return item.role === 'assistant' && !item.streaming &&
    item.content.trim() === 'Not inside a trusted directory and --skip-git-repo-check was not specified.'
}

function onStreamScroll(): void {
  const el = streamBody.value
  if (el === null) return
  stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 48
}

function scheduleScrollToBottom(force = false): void {
  if (force) stickToBottom = true
  if (!stickToBottom || scrollRaf !== null) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = null
    const el = streamBody.value
    if (el !== null && stickToBottom) el.scrollTop = el.scrollHeight
  })
}

async function scrollToBottom(force = false): Promise<void> {
  if (force) stickToBottom = true
  await nextTick()
  scheduleScrollToBottom(force)
}

function handleInputKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void send()
  }
}

function closeSocket(): void {
  socketGeneration += 1
  reconnecting.value = false
  if (reconnectTimer !== undefined) {
    clearTimeout(reconnectTimer)
    reconnectTimer = undefined
  }
  socket?.close()
  socket = null
}

function clearTurn(): void {
  turnId = undefined
  progress.value = null
  streamingAnswer.value = ''
  streamingReasoning.value = ''
}

function beginTurn(message: RequirementSessionMessage | undefined, adapter: string, at = message?.createdAt ?? Date.now(), reviewing = false): void {
  clearTurn()
  if (message) appendUserMessage(message)
  turnId = message?.id
  progress.value = { adapterType: adapter, startedAt: at, lastUpdateAt: at, activities: [], reviewing }
}

function restoreTurn(snapshot: SessionSnapshot): void {
  const { userMessage, answer, reasoning, ...status } = snapshot
  appendUserMessage(userMessage)
  turnId = userMessage.id
  progress.value = status
  streamingAnswer.value = answer
  streamingReasoning.value = reasoning
  scheduleScrollToBottom()
}

// A turn can finish after the history request but before the socket subscribes,
// or while the connection is down. Reconcile only that session's missing reply.
async function restoreFinishedMessages(sessionId: string, generation: number): Promise<void> {
  const finished = finishedTurns
  try {
    const detail = await api.getRequirementSession(sessionId)
    if (generation !== socketGeneration || finished !== finishedTurns || running.value) return
    messages.value = detail.messages.map(mapStoredMessage)
    if (detail.turn) restoreTurn(detail.turn)
    void scrollToBottom()
  } catch {
    if (generation === socketGeneration && !running.value) error.value = '未能恢复最新消息，请重新打开对话'
  }
}

function connectSessionSocket(sessionId: string): void {
  const wasReconnecting = reconnecting.value
  closeSocket()
  reconnecting.value = wasReconnecting
  const generation = ++socketGeneration
  const ws = api.sessionEventSocket(sessionId)
  socket = ws
  ws.addEventListener('message', event => {
    if (generation !== socketGeneration) return
    let parsed: { type?: string; running?: boolean; turn?: SessionSnapshot | null; lastMessageId?: string | null; payload?: any }
    try {
      parsed = JSON.parse(String(event.data))
    } catch {
      return
    }
    if (parsed.type === 'session_snapshot') {
      reconnecting.value = false
      if (parsed.turn) restoreTurn(parsed.turn)
      else if (parsed.running) {
        if (!running.value) beginTurn(undefined, adapterType.value)
      } else {
        const missed = parsed.lastMessageId && parsed.lastMessageId !== messages.value.at(-1)?.id
        const legacyReconnect = parsed.lastMessageId === undefined && running.value
        // Mark a terminal snapshot before refetching. The delayed /run response
        // must not restart the spinner while the saved answer is in flight.
        if (missed || running.value) finishedTurns++
        clearTurn()
        if (missed || legacyReconnect) void restoreFinishedMessages(sessionId, generation)
      }
      return
    }
    if (parsed.type !== 'session' || parsed.payload === undefined) return
    const payload = parsed.payload
    if (payload.kind !== 'started' && payload.turnId && turnId && payload.turnId !== turnId) return
    if (['completed', 'stopped', 'error'].includes(payload.kind)) finishedTurns++
    if (payload.kind === 'started') {
      beginTurn(payload.userMessage, payload.adapterType ?? adapterType.value, payload.startedAt, payload.reviewing)
      error.value = null
    } else if (payload.kind === 'activity' && progress.value && Array.isArray(payload.activities)) {
      progress.value = { ...progress.value, lastUpdateAt: payload.at, activities: payload.activities, omitted: payload.omitted ?? 0 }
      scheduleScrollToBottom()
    } else if (payload.kind === 'delta' && typeof payload.text === 'string') {
      if (progress.value) progress.value = { ...progress.value, lastUpdateAt: payload.at ?? Date.now() }
      if (payload.channel === 'reasoning') streamingReasoning.value += payload.text
      else streamingAnswer.value += payload.text
      scheduleScrollToBottom()
    } else if (payload.kind === 'completed') {
      const appended: ChatItem[] = []
      if (payload.reasoningMessage) appended.push(mapStoredMessage(payload.reasoningMessage))
      if (payload.assistantMessage) {
        const item = mapStoredMessage(payload.assistantMessage)
        const status = progress.value
        appended.push(!item.progress && status?.activities.length && item.content === streamingAnswer.value
          ? { ...item, progress: status } : item)
      }
      if (appended.length > 0) messages.value = [...messages.value, ...appended]
      clearTurn()
      void refreshSessionsList()
      void scrollToBottom()
    } else if (payload.kind === 'stopped') {
      if (streamingAnswer.value.trim() !== '' || progress.value?.activities.length) {
        messages.value = [
          ...messages.value,
          { id: `stopped-${Date.now()}`, role: 'assistant', channel: 'answer', content: `${streamingAnswer.value}\n\n*（已手动停止）*`,
            ...(progress.value ? { progress: progress.value } : {}) },
        ]
      }
      clearTurn()
    } else if (payload.kind === 'error') {
      clearTurn()
      error.value = typeof payload.message === 'string' ? payload.message : 'Agent 执行失败'
    }
  })
  ws.addEventListener('close', () => {
    if (disposed || generation !== socketGeneration || !props.open || activeSessionId.value !== sessionId) return
    reconnecting.value = true
    reconnectTimer = setTimeout(() => {
      if (!disposed && generation === socketGeneration && props.open && activeSessionId.value === sessionId) {
        connectSessionSocket(sessionId)
      }
    }, 2_000)
  })
}

async function refreshSessionsList(): Promise<void> {
  try {
    sessions.value = await api.listRequirementSessions()
  } catch {
    // 静默，避免打断当前对话
  }
}

async function selectSession(sessionId: string): Promise<void> {
  if (sending.value) return
  const generation = ++selectionGeneration
  selecting.value = true
  if (overlay.value) sidebarOpen.value = false
  error.value = null
  clearTurn()
  const switching = activeSessionId.value !== sessionId
  if (switching) {
    instruction.value = ''
    clearImages()
    attachedCardIds.value = []
    attachedDocumentPaths.value = []
    scopeProjectId.value = ''
  }
  activeSessionId.value = sessionId
  // Previous messages and their project must never be actionable during a session switch.
  messages.value = []
  closeSocket()
  try {
    const detail = await api.getRequirementSession(sessionId)
    if (generation !== selectionGeneration || !props.open) return
    messages.value = detail.messages.map(mapStoredMessage)
    if (detail.turn) restoreTurn(detail.turn)
    else if (detail.running) beginTurn(detail.messages.findLast(msg => msg.role === 'user'), detail.session.adapterType ?? adapterType.value)
    scopeProjectId.value = detail.session.projectId ?? ''
    if (detail.session.adapterType) {
      const matched = runtime.value?.adapters.find(item => item.type === detail.session.adapterType && item.available)
      if (matched) {
        adapterType.value = matched.type
        permissionMode.value = preferredPermissionMode(matched, 'review')
      }
    }
    connectSessionSocket(sessionId)
    void scrollToBottom()
  } catch (cause) {
    if (generation !== selectionGeneration) return
    activeSessionId.value = null
    error.value = cause instanceof Error ? cause.message : '无法加载会话'
  } finally {
    if (generation === selectionGeneration) selecting.value = false
  }
}

function startNewSession(): void {
  if (sending.value) return
  selectionGeneration += 1
  selecting.value = false
  if (overlay.value) sidebarOpen.value = false
  closeSocket()
  activeSessionId.value = null
  instruction.value = ''
  scopeProjectId.value = ''
  clearImages()
  messages.value = []
  clearTurn()
  error.value = null
  attachedCardIds.value = []
  attachedDocumentPaths.value = []
  void nextTick(() => inputEl.value?.focus())
}

async function removeSession(sessionId: string): Promise<void> {
  if (sending.value) return
  try {
    await api.deleteRequirementSession(sessionId)
    sessions.value = sessions.value.filter(item => item.id !== sessionId)
    if (activeSessionId.value === sessionId) startNewSession()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '删除会话失败'
  }
}

async function ensureInitialized(): Promise<void> {
  loadingSessions.value = true
  try {
    const [rt, list] = await Promise.all([loadRuntime(), api.listRequirementSessions()])
    runtime.value = rt
    sessions.value = list
    if (adapterType.value === '') {
      const preferred = rt.adapters.find(item => item.type === rt.defaultAdapter && item.available)
        ?? rt.adapters.find(item => item.available)
      if (preferred) {
        adapterType.value = preferred.type
        permissionMode.value = preferredPermissionMode(preferred, 'review')
      }
    }
    if (activeSessionId.value !== null && list.some(item => item.id === activeSessionId.value)) {
      await selectSession(activeSessionId.value)
    } else if (activeSessionId.value === null && list.length > 0 && messages.value.length === 0) {
      // 默认停留在干净的新对话，历史可在侧栏随时点开
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '初始化全局对话失败'
  } finally {
    loadingSessions.value = false
  }
}

function addImageFiles(files: readonly File[]): void {
  if (sending.value || selecting.value) return
  error.value = addImages(files)
}

function openImagePicker(): void {
  imageFileInput.value?.click()
}

function handleImageInputChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const files = input.files ? Array.from(input.files) : []
  input.value = ''
  if (files.length > 0) addImageFiles(files)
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
    addImageFiles(files)
  }
}

function handleDrop(event: DragEvent): void {
  dragOver.value = false
  const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : []
  const images = files.filter(file => file.type.startsWith('image/'))
  if (images.length > 0) addImageFiles(images)
}

function appendUserMessage(message: RequirementSessionMessage): void {
  if (messages.value.some(item => item.id === message.id)) return
  messages.value = [...messages.value, mapStoredMessage(message)]
  void scrollToBottom(true)
}

async function send(reviewMessageId?: string): Promise<void> {
  const rawText = reviewMessageId ? '将这条审计回复中未解决的问题逐项生成待开发审查卡，跳过已有卡片。' : instruction.value.trim()
  if ((!rawText && !attachedImages.value.length) || selecting.value || sending.value || running.value) return
  const projectId = (reviewMessageId ? destination(reviewMessageId) : scopeProjectId.value) || null
  if (reviewMessageId && (!projectId || !props.projects.some(p => p.id === projectId) || !activeSessionId.value)) {
    error.value = '请先在对话顶部选择项目，或在本条回复下选择审查卡的归属项目。'
    return
  }
  sending.value = true
  error.value = null
  try {
    let sessionId = activeSessionId.value
    if (sessionId === null) {
      const created = await api.createRequirementSession(projectId, '')
      sessionId = created.id
      activeSessionId.value = sessionId
      sessions.value = [created, ...sessions.value]
      if (props.open && !disposed) connectSessionSocket(sessionId)
    }
    uploadingImages.value = !reviewMessageId && attachedImages.value.length > 0
    const images = reviewMessageId ? [] : await uploadImages(sessionId, projectId)
    uploadingImages.value = false
    streamingAnswer.value = ''
    streamingReasoning.value = ''
    const finishedBeforeSend = finishedTurns
    const result = await api.runRequirementSession(sessionId, {
      content: rawText,
      images,
      ...(reviewMessageId ? { reviewMessageId } : {}),
      ...(props.mode === 'work' ? { boardMode: 'work' } : {}),
      ...(adapterType.value === '' ? {} : { adapterType: adapterType.value }),
      ...(!reviewMessageId && projectId !== null && permissionMode.value !== '' ? { permissionMode: permissionMode.value } : {}),
      projectId,
      ...(!reviewMessageId && attachedCardIds.value.length > 0 ? { attachedCardIds: [...attachedCardIds.value] } : {}),
      ...(!reviewMessageId && attachedDocumentPaths.value.length > 0 ? { attachedDocumentPaths: [...attachedDocumentPaths.value] } : {}),
    })
    appendUserMessage(result.userMessage)
    if (finishedBeforeSend === finishedTurns && !running.value) beginTurn(result.userMessage, result.adapterType, undefined, !!reviewMessageId)
    if (!reviewMessageId) {
      instruction.value = ''
      attachedCardIds.value = []
      attachedDocumentPaths.value = []
      clearImages()
    }
    sessions.value = [result.session, ...sessions.value.filter(item => item.id !== result.session.id)]
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '发送失败'
  } finally {
    uploadingImages.value = false
    sending.value = false
  }
}

async function stop(): Promise<void> {
  if (activeSessionId.value === null) return
  try {
    await api.stopRequirementSession(activeSessionId.value)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '停止失败'
  }
}

async function openAttachMenu(mode: 'card' | 'doc'): Promise<void> {
  if (attachMenuMode.value === mode) {
    attachMenuMode.value = null
    return
  }
  attachMenuMode.value = mode
  attachQuery.value = ''
  if (mode === 'doc' && scopeProjectId.value !== '') {
    docLoading.value = true
    try {
      const index = await api.documentIndex(scopeProjectId.value)
      docFiles.value = index.files
    } catch {
      docFiles.value = []
    } finally {
      docLoading.value = false
    }
  }
}

function toggleAttachCard(cardId: string): void {
  if (attachedCardIds.value.includes(cardId)) {
    attachedCardIds.value = attachedCardIds.value.filter(id => id !== cardId)
  } else if (attachedCardIds.value.length < 5) {
    attachedCardIds.value = [...attachedCardIds.value, cardId]
  }
  attachMenuMode.value = null
}

function toggleAttachDoc(path: string): void {
  if (attachedDocumentPaths.value.includes(path)) {
    attachedDocumentPaths.value = attachedDocumentPaths.value.filter(item => item !== path)
  } else if (attachedDocumentPaths.value.length < 5) {
    attachedDocumentPaths.value = [...attachedDocumentPaths.value, path]
  }
  attachMenuMode.value = null
}

// A reply's destination is independent from the next turn's working directory.
const destinations = ref(new Map<string, string>())
const featureMessage = ref<string | null>(null)
const featureReceipts = ref(new Map<string, readonly SessionFeatureLink[]>())
function destination(messageId: string): string {
  return destinations.value.get(messageId) ?? scopeProjectId.value
}
function destinationName(messageId: string): string {
  return props.projects.find(project => project.id === destination(messageId))?.name ?? '未分配'
}
function featureCount(messageId: string): number {
  const projectId = destination(messageId) || null
  return featureReceipts.value.get(messageId)?.filter(item =>
    item.projectId === projectId || item.originalProjectId === projectId).length ?? 0
}
function featuresCreated(projectId: string, cards: readonly Card[], links: readonly SessionFeatureLink[]) {
  const messageId = featureMessage.value
  if (messageId === null) return
  destinations.value.set(messageId, projectId)
  featureReceipts.value.set(messageId, links)
  featureMessage.value = null
  if (cards[0]) emit('changed', cards[0])
  emit('toast', cards.length ? '已创建 ' + cards.length + ' 张功能卡 · ' + destinationName(messageId) + ' · 待开发' : '所选功能已建卡')
}
function openFeature(id: string) {
  featureMessage.value = null
  emit('openCard', id)
}

function summarizeCardTitle(content: string, fallback?: string | null): string {
  const clean = (raw: string): string => raw
    .replace(/^#+\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[:：。.!！?？]+$/, '')
    .trim()

  const lines = content.split('\n').map(line => line.trim()).filter(Boolean)
  const heading = lines.find(line => /^#{1,4}\s+/.test(line))
  const candidate = clean(heading ?? lines[0] ?? '') || clean(fallback ?? '') || '来自全局对话'
  if (candidate.length <= 26) return candidate
  const firstClause = candidate.split(/[，,。；;：:]/)[0]?.trim() ?? ''
  if (firstClause.length >= 6 && firstClause.length <= 26) return firstClause
  return `${candidate.slice(0, 25)}…`
}

const bookmarks = ref(new Map<string, { request: string; id?: string; saving: boolean }>())
function bookmark(item: ChatItem) {
  return bookmarks.value.get([activeSessionId.value, destination(item.id), item.id].join('/'))
}
async function saveMemo(item: ChatItem) {
  const projectId = destination(item.id) || null
  const key = [activeSessionId.value, projectId, item.id].join('/')
  const prev = bookmarks.value.get(key)
  if (prev?.id) return emit('openMemo', prev.id)
  if (prev?.saving) return
  const request = prev?.request ?? uuid()
  bookmarks.value.set(key, { request, saving: true })
  try {
    const note = await fromConversation(projectId, summarizeCardTitle(item.content, activeSession.value?.title), item.content, request)
    bookmarks.value.set(key, { request, id: note.id, saving: false })
    emit('memoSaved')
    emit('toast', '已存入备忘 · ' + note.title)
  } catch (cause) {
    bookmarks.value.set(key, { request, saving: false })
    error.value = cause instanceof Error ? cause.message : '记为备忘失败'
  }
}
async function convertMessageToCard(item: ChatItem): Promise<void> {
  const projectId = destination(item.id) || null
  const target = destinationName(item.id)
  const title = summarizeCardTitle(item.content, activeSession.value?.title)
  try {
    const card = await api.createCard({
      projectId,
      mode: props.mode ?? 'development',
      type: 'requirement',
      title,
      body: item.content,
      columnKey: 'backlog',
    })
    const label = props.mode === 'work' ? '工作目标' : '需求卡'
    emit('changed', card)
    emit('toast', `已创建${label} · ${target} · ${title}`)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '创建卡片失败'
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (!props.open || event.key !== 'Escape' || event.defaultPrevented || featureMessage.value) return
  if (attachMenuMode.value !== null) {
    event.preventDefault()
    attachMenuMode.value = null
    return
  }
  event.preventDefault()
  if (sidebarOpen.value && overlay.value) sidebarOpen.value = false
  else emit('close')
}

function handleOutsideClick(event: PointerEvent): void {
  if (attachMenuMode.value === null) return
  const target = event.target as Node | null
  if (target !== null && attachPopoverEl.value?.contains(target)) return
  attachMenuMode.value = null
}

watch(inputHeight, () => scheduleScrollToBottom(), { flush: 'post' })

watch(() => props.open, open => {
  if (open) {
    void ensureInitialized()
    void nextTick(() => inputEl.value?.focus())
  } else {
    featureMessage.value = null
    finishResize()
    selectionGeneration += 1
    selecting.value = false
    attachMenuMode.value = null
    closeSocket()
  }
})

watch([activeSessionId, () => props.mode], () => {
  featureMessage.value = null
  destinations.value.clear()
  featureReceipts.value.clear()
})

watch(scopeProjectId, () => {
  destinations.value.clear()
  clearImages()
  attachedCardIds.value = []
  attachedDocumentPaths.value = []
  attachMenuMode.value = null
})

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  document.addEventListener('pointerdown', handleOutsideClick)
})

onBeforeUnmount(() => {
  disposed = true
  if (scrollRaf !== null) cancelAnimationFrame(scrollRaf)
  closeSocket()
  window.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('pointerdown', handleOutsideClick)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="global-agent-root" :class="{ expanded }">
      <div class="global-agent-backdrop" :class="{ 'mobile-only': !expanded }" @pointerdown.stop.prevent @click.stop.prevent="emit('close')" />
      <section
        class="global-agent-shell"
        :class="{ expanded, resizing: resizing === 'width', 'resizing-input': resizing === 'height', 'overlay-history': overlay }"
        :style="shellStyle"
        role="dialog"
        aria-label="AI 助手"
      >
        <div
          v-if="!expanded && !mobile"
          class="global-agent-resize-handle"
          tabindex="0"
          role="separator"
          aria-label="调整对话宽度"
          aria-orientation="vertical"
          :aria-valuemin="minWidth"
          :aria-valuemax="maxWidth"
          :aria-valuenow="width"
          title="拖动调整对话宽度，双击恢复默认"
          @pointerdown.prevent="startResizeDrawer"
          @dblclick="resetWidth"
          @keydown.left.prevent="adjustWidth(32)"
          @keydown.right.prevent="adjustWidth(-32)"
          @keydown.home.prevent="resetWidth"
        />

        <div v-if="sidebarOpen && overlay" class="ga-sidebar-backdrop" aria-hidden="true" @pointerdown.stop.prevent @click.stop.prevent="sidebarOpen = false" />

        <!-- 左侧可折叠历史会话栏 -->
        <aside v-if="sidebarOpen" id="assistant-history" class="global-agent-sidebar" aria-label="历史会话">
          <div class="ga-side-head">
            <button class="ga-new-btn" type="button" :disabled="sending" @click="startNewSession">
              <MessageSquarePlus :size="14" />
              <span>新建对话</span>
            </button>
            <button v-if="overlay" class="ga-icon-btn" type="button" aria-label="收起历史会话" @click="sidebarOpen = false"><X :size="15" /></button>
          </div>
          <div class="ga-side-search">
            <Search :size="13" />
            <input v-model="sessionQuery" placeholder="搜索历史对话…" aria-label="搜索历史对话" />
          </div>
          <div class="ga-side-list">
            <p v-if="loadingSessions && sessions.length === 0" class="ga-side-empty">加载中…</p>
            <p v-else-if="filteredSessions.length === 0" class="ga-side-empty">{{ sessionQuery.trim() ? '没有匹配的对话' : '暂无历史对话' }}</p>
            <div
              v-for="item in filteredSessions"
              :key="item.id"
              class="ga-side-item"
              :class="{ active: item.id === activeSessionId }"
              @click="selectSession(item.id)"
            >
              <button type="button" class="ga-side-item-main" :aria-current="item.id === activeSessionId ? 'true' : undefined" :disabled="sending">
                <strong :title="item.title || '未命名对话'">{{ item.title || '未命名对话' }}</strong>
                <small>{{ item.projectId ? (projects.find(p => p.id === item.projectId)?.name ?? '项目') : '全局' }} · {{ new Date(item.updatedAt).toLocaleDateString() }}</small>
              </button>
              <button
                class="ga-icon-btn ga-side-del"
                type="button"
                aria-label="删除对话"
                :disabled="sending"
                title="删除对话"
                @click.stop="removeSession(item.id)"
              >
                <Trash2 :size="12" />
              </button>
            </div>
          </div>
        </aside>

        <!-- 右侧主对话区 -->
        <div class="global-agent-main" :inert="sidebarOpen && overlay">
          <header class="ga-header">
            <div class="ga-header-left">
              <button
                class="ga-icon-btn"
                :class="{ active: sidebarOpen }"
                type="button"
                :title="sidebarOpen ? '收起历史会话' : '展开历史会话'"
                aria-label="历史会话"
                :aria-expanded="sidebarOpen"
                :aria-controls="sidebarOpen ? 'assistant-history' : undefined"
                @click="sidebarOpen = !sidebarOpen"
              >
                <PanelLeft :size="15" />
              </button>
              <span class="ga-brand-icon"><Sparkles :size="14" /></span>
              <strong class="ga-title" :title="activeSession?.title || 'AI 助手'">
                {{ activeSession?.title || 'AI 助手' }}
              </strong>
            </div>

            <div class="ga-header-right">
              <AppSelect
                v-model="scopeProjectId"
                class="ga-scope-select"
                :options="scopeOptions"
                :disabled="selecting || sending || uploadingImages || !!progress?.reviewing"
                aria-label="对话作用域"
              />
              <button class="ga-icon-btn" type="button" title="新建对话" aria-label="新建对话" :disabled="sending" @click="startNewSession">
                <MessageSquarePlus :size="15" />
              </button>
              <button
                class="ga-icon-btn ga-expand-btn"
                type="button"
                :title="expanded ? '还原右侧抽屉' : '放大居中显示'"
                :aria-label="expanded ? '还原右侧抽屉' : '放大居中显示'"
                @click="expanded = !expanded"
              >
                <Minimize2 v-if="expanded" :size="14" />
                <Maximize2 v-else :size="14" />
              </button>
              <button class="ga-icon-btn is-close" type="button" title="关闭 (Esc)" aria-label="关闭" @click="emit('close')">
                <X :size="15" />
              </button>
            </div>
          </header>

          <p v-if="error" class="ga-error" role="alert">{{ error }}</p>

          <!-- 消息流 -->
          <div ref="streamBody" class="ga-stream" @scroll.passive="onStreamScroll">
            <div v-if="displayItems.length === 0 && !running" class="ga-empty">
              <span class="ga-empty-mark"><Bot :size="24" /></span>
              <h3>随时和 AI 助手聊点什么</h3>
              <p>
                {{ scopeProject ? `当前聚焦「${scopeProject.name}」，已注入项目知识库与活跃卡片。` : '当前为全局只读模式，已注入全部项目与看板状态，不会自动创建多余卡片。' }}
              </p>
              <div v-if="mode === 'work'" class="ga-quick-prompts">
                <button type="button" @click="instruction = '请先和我梳理工作目标、交付标准、所需资源和时间安排，整理出一份可审阅的工作文档。'">梳理工作目标</button>
                <button type="button" @click="instruction = '请按工作目标整理待办清单，明确每项产出和检查方法。'">拆解工作任务</button>
                <button type="button" @click="instruction = '请根据已完成的工作和未达成的目标，帮我整理复盘报告与后续改进事项。'">准备工作复盘</button>
              </div>
              <div v-else class="ga-quick-prompts">
                <button type="button" @click="instruction = '帮我总结当前看板的整体进度，有哪些卡在阻塞或待测试？'">总结当前看板进度</button>
                <button type="button" @click="instruction = '我想规划一个新功能，请先和我讨论清楚需求和边界'">讨论一个新需求</button>
                <button type="button" @click="instruction = '帮我按优先级梳理接下来最应该先做的 3 件事'">梳理接下来优先级</button>
              </div>
            </div>

            <article
              v-for="item in displayItems"
              :key="item.id"
              class="ga-msg"
              :data-role="item.role"
              :data-channel="item.channel"
            >
              <div v-if="item.channel === 'reasoning'" class="ga-thought">
                <button
                  class="ga-thought-toggle"
                  type="button"
                  :aria-expanded="isThoughtOpen(item)"
                  @click="toggleThought(item)"
                >
                  <ChevronRight :size="12" class="ga-thought-chevron" />
                  <span>{{ item.streaming ? '思考中…' : '已思考' }}</span>
                </button>
                <div v-show="isThoughtOpen(item)" class="ga-thought-body">
                  <MarkdownRender
                    mode="chat"
                    html-policy="escape"
                    :custom-id="MARKSTREAM_CUSTOM_ID"
                    :content="item.content"
                    :final="!item.streaming"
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

              <div v-else class="ga-bubble-wrap" :class="{ 'ga-with-tools': item.progress?.activities.length }">
                <div v-if="failedDirectoryCheck(item)" class="ga-bubble ga-past-error">
                  <strong>上次请求未执行</strong>
                  <p>当时 Codex 没有通过目录检查。现在普通文件夹也能直接对话，无需初始化 Git。</p>
                  <details><summary>查看原始错误</summary><code>{{ item.content }}</code></details>
                </div>
                <template v-else-if="item.role === 'assistant'">
                  <template v-for="part in sessionTimeline(item.content, item.progress, item.streaming)" :key="part.key">
                    <SessionActivity v-if="part.kind === 'activity'" :progress="part.progress" :current="part.current"
                      :reconnecting="part.current && reconnecting" :streaming="!!item.content || !!streamingReasoning"
                      :finished="!item.streaming" @resize="scheduleScrollToBottom()" />
                    <div v-else class="ga-bubble" @click.capture="item.channel === 'review_receipt' && openChatCard($event)">
                      <MarkdownRender
                        mode="chat"
                        html-policy="escape"
                        :custom-id="MARKSTREAM_CUSTOM_ID"
                        :content="part.content"
                        :final="!part.streaming"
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
                  </template>
                </template>
                <div v-else class="ga-bubble">
                  <div v-if="item.images && item.images.length > 0" class="ga-bubble-images">
                    <a v-for="img in item.images" :key="img.filename" :href="img.url" target="_blank" rel="noopener noreferrer" :title="img.originalName">
                      <img :src="img.url" :alt="img.originalName" />
                    </a>
                  </div>
                  <p class="ga-user-text">{{ item.content }}</p>
                </div>
                <div v-if="item.role === 'assistant' && item.channel === 'answer' && !item.streaming && !failedDirectoryCheck(item)" class="ga-msg-actions">
                  <button type="button" @click="convertMessageToCard(item)">
                    <Sparkles :size="14" /> <span><span class="ga-action-verb">形成</span>{{ mode === 'work' ? '工作目标' : '需求卡' }}</span>
                  </button>
                  <template v-if="mode !== 'work' && !item.id.startsWith('stopped-')">
                    <button type="button" title="从这条回复中勾选功能点，每项生成一张待开发功能卡"
                      :disabled="selecting" @click="featureMessage = item.id">
                      <Layers :size="14" /> <span><span class="ga-action-verb">生成</span>功能卡</span>
                      <span v-if="featureCount(item.id)" class="ga-created-count" :title="'已创建 ' + featureCount(item.id) + ' 张，点击查看'">{{ featureCount(item.id) }}</span>
                    </button>
                    <button type="button"
                      :title="destination(item.id) ? '将未解决的问题逐项放入「' + destinationName(item.id) + '」的待开发列，跳过已有卡片，不启动修复' : '请先在本条回复下选择审计所属的项目'"
                      :disabled="running || sending || selecting" @click="send(item.id)"
                    ><Bug :size="14" /> <span><span class="ga-action-verb">生成</span>审查卡</span></button>
                  </template>
                  <button type="button" :disabled="bookmark(item)?.saving" @click="saveMemo(item)">
                    <StickyNote :size="14" />
                    <span v-if="bookmark(item)?.saving">保存中…</span>
                    <span v-else><span class="ga-action-verb">{{ bookmark(item)?.id ? '查看' : '记为' }}</span>备忘</span>
                  </button>
                  <ReplyProjectSelect :model-value="destination(item.id)" :projects="projects"
                    :disabled="selecting || bookmark(item)?.saving === true" @update:model-value="destinations.set(item.id, $event)" />
                </div>
              </div>
            </article>
          </div>

          <!-- 底部输入卡 -->
          <footer class="ga-composer">
            <div
              class="ga-input-grip" role="separator" tabindex="0"
              aria-orientation="horizontal" aria-label="调整提示词输入框高度"
              :aria-valuemin="minInputHeight" :aria-valuemax="maxInputHeight" :aria-valuenow="inputHeight"
              title="上下拖动调整输入框高度，双击恢复默认"
              @pointerdown.prevent="startResizeInput"
              @dblclick="resetInputHeight"
              @keydown.up.prevent="adjustInputHeight(24)"
              @keydown.down.prevent="adjustInputHeight(-24)"
              @keydown.home.prevent="resetInputHeight"
              @keydown.end.prevent="adjustInputHeight(maxInputHeight)"
            />
            <div v-if="attachedCards.length > 0 || attachedDocumentPaths.length > 0" class="ga-attachments">
              <span v-for="card in attachedCards" :key="card.id" class="ga-attach-chip">
                <AtSign :size="11" /> #{{ card.cardNumber }} {{ card.title }}
                <button type="button" aria-label="移除引用" @click="toggleAttachCard(card.id)"><X :size="11" /></button>
              </span>
              <span v-for="path in attachedDocumentPaths" :key="path" class="ga-attach-chip">
                <FileText :size="11" /> {{ path.split(/[\\/]/).pop() }}
                <button type="button" aria-label="移除文档" @click="toggleAttachDoc(path)"><X :size="11" /></button>
              </span>
            </div>

            <div
              class="ga-input-card"
              :class="{ 'is-dragover': dragOver }"
              @dragover.prevent="dragOver = true"
              @dragleave.self="dragOver = false"
              @drop.prevent="handleDrop"
            >
              <div v-if="attachedImages.length > 0 || uploadingImages" class="ga-attached-images">
                <div v-for="img in attachedImages" :key="img.url" class="ga-image-chip" :title="img.file.name">
                  <a :href="img.url" target="_blank" rel="noopener noreferrer">
                    <img :src="img.url" :alt="img.file.name || '粘贴的图片'" />
                  </a>
                  <span>{{ img.file.name || '粘贴的图片' }}</span>
                  <button type="button" aria-label="移除图片" title="移除图片" :disabled="sending" @click="removeImage(img.url)">
                    <X :size="11" />
                  </button>
                </div>
                <span v-if="uploadingImages" class="ga-image-uploading">上传图片中…</span>
              </div>
              <div v-if="attachMenuMode !== null" ref="attachPopoverEl" class="ga-attach-popover">
                <div class="ga-attach-head">
                  <span>{{ attachMenuMode === 'card' ? '引用看板卡片作为上下文' : '引用项目文档' }}</span>
                  <button class="ga-icon-btn" type="button" aria-label="关闭" @click="attachMenuMode = null"><X :size="13" /></button>
                </div>
                <input v-model="attachQuery" :placeholder="attachMenuMode === 'card' ? '搜索卡片标题或编号…' : '搜索文档路径…'" />
                <div class="ga-attach-list">
                  <template v-if="attachMenuMode === 'card'">
                    <p v-if="attachableCards.length === 0" class="ga-side-empty">没有可引用的卡片</p>
                    <button v-for="card in attachableCards" :key="card.id" type="button" class="ga-attach-option" @click="toggleAttachCard(card.id)">
                      <span class="ga-attach-code">#{{ card.cardNumber }}</span>
                      <span class="ga-attach-title">{{ card.title }}</span>
                    </button>
                  </template>
                  <template v-else>
                    <p v-if="docLoading" class="ga-side-empty">加载文档中…</p>
                    <p v-else-if="filteredDocs.length === 0" class="ga-side-empty">当前项目没有可引用的文档</p>
                    <button v-for="file in filteredDocs" :key="file.path" type="button" class="ga-attach-option" @click="toggleAttachDoc(file.path)">
                      <FileText :size="12" />
                      <span class="ga-attach-title">{{ file.relativePath }}</span>
                    </button>
                  </template>
                </div>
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
                ref="inputEl"
                v-model="instruction"
                :style="{ height: inputHeight + 'px' }"
                :readonly="selecting || sending"
                rows="2"
                maxlength="32768"
                :placeholder="mode === 'work' ? '输入工作目标、计划或复盘问题…' : '输入问题或需求想法…（支持粘贴或拖拽图片）'"
                @paste="handlePaste"
                @keydown="handleInputKeydown"
              />

              <div class="ga-input-toolbar">
                <div class="ga-input-left">
                  <AppSelect v-model="adapterType" class="ga-pill-select ga-adapter-select" :options="adapterOptions" aria-label="选择 Agent CLI" />
                  <AppSelect
                    v-if="scopeProjectId !== ''"
                    v-model="permissionMode"
                    class="ga-pill-select ga-perm-select"
                    :options="permissionOptions"
                    aria-label="权限模式"
                  />
                  <span v-else class="ga-readonly-badge" title="全局模式强制只读安全执行">只读</span>
                  <button
                    class="ga-ghost-btn"
                    type="button"
                    title="附加图片（也支持直接粘贴/拖拽）"
                    :disabled="selecting || sending || attachedImages.length >= MAX_ATTACHED_IMAGES"
                    @click="openImagePicker"
                  >
                    <ImagePlus :size="13" /><span>图片</span>
                  </button>
                  <button class="ga-ghost-btn" type="button" title="引用看板卡片" @click="openAttachMenu('card')">
                    <AtSign :size="13" /><span>卡片</span>
                  </button>
                  <button
                    v-if="scopeProjectId !== ''"
                    class="ga-ghost-btn"
                    type="button"
                    title="引用项目文档"
                    @click="openAttachMenu('doc')"
                  >
                    <FileText :size="13" /><span>文档</span>
                  </button>
                </div>

                <div class="ga-input-right">
                  <button
                    v-if="running"
                    class="ga-send-btn is-stop"
                    type="button"
                    aria-label="停止生成"
                    title="停止"
                    @click="stop"
                  >
                    <span class="stop-square" aria-hidden="true" />
                  </button>
                  <button
                    v-else
                    class="ga-send-btn"
                    type="button"
                    :disabled="selecting || sending || uploadingImages || (!instruction.trim() && attachedImages.length === 0)"
                    aria-label="发送"
                    title="发送（⌘/Ctrl + Enter）"
                    @click="send()"
                  >
                    <ArrowUp :size="14" />
                  </button>
                </div>
              </div>
            </div>
          </footer>
        </div>
      </section>
    </div>
  </Teleport>
  <SessionFeatureDialog v-if="open && mode !== 'work' && featureMessage && activeSessionId"
    :key="featureMessage" :message-id="featureMessage" :session-id="activeSessionId"
    :project-id="destination(featureMessage)" :projects="projects"
    @close="featureMessage = null" @open-card="openFeature" @created="featuresCreated" />
</template>

<style scoped>
.global-agent-root {
  position: fixed;
  inset: 0;
  z-index: 410;
  pointer-events: none;
}

.global-agent-root.expanded {
  z-index: var(--z-dialog);
  display: grid;
  place-items: center;
  padding: 24px;
  pointer-events: auto;
}

.global-agent-backdrop {
  position: fixed;
  inset: 0;
  background: rgb(15 17 20 / 32%);
}

.global-agent-shell {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  display: flex;
  max-width: calc(100vw - 24px);
  pointer-events: auto;
  border-left: 1px solid var(--line-strong);
  background: var(--paper);
  box-shadow: -16px 0 48px rgb(0 0 0 / 12%);
  contain: layout style;
}

.global-agent-shell.expanded {
  height: min(90dvh, calc(100dvh - 48px));
  margin-block: auto;
  max-width: none;
  border: 1px solid var(--line-strong);
  border-radius: 16px;
  overflow: hidden;
  box-shadow: 0 28px 80px rgb(0 0 0 / 22%);
}

.global-agent-resize-handle {
  position: absolute;
  top: 0;
  left: -4px;
  bottom: 0;
  width: 8px;
  cursor: ew-resize;
  touch-action: none;
  z-index: 2;
}

.global-agent-shell.resizing {
  cursor: ew-resize;
  user-select: none;
}

.global-agent-resize-handle::before {
  content: '';
  position: absolute;
  top: calc(50% - 24px);
  left: 2px;
  height: 48px;
  width: 3px;
  border-radius: 2px;
  background: var(--line-strong);
}

.global-agent-resize-handle:is(:hover, :focus-visible)::before,
.resizing .global-agent-resize-handle::before {
  background: var(--accent);
}

.global-agent-sidebar {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: var(--history-width);
  flex: none;
  border-right: 1px solid var(--line);
  background: var(--canvas);
}

.ga-side-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 12px 8px;
}

.ga-new-btn {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--paper);
  color: var(--ink);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background .15s ease, border-color .15s ease;
}

.ga-new-btn:hover {
  background: var(--wash);
  border-color: var(--ink-ter);
}

.ga-side-search {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 12px 8px;
  padding: 0 8px;
  height: 30px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
  color: var(--ink-ter);
}

.ga-side-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: 12px;
  outline: none;
}

.ga-side-list {
  flex: 1;
  overflow-y: auto;
  padding: 0 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ga-side-empty {
  margin: 20px 8px;
  color: var(--ink-ter);
  font-size: 12px;
  text-align: center;
}

.ga-side-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
  transition: background .15s ease;
}

.ga-side-item:hover {
  background: var(--wash);
}

.ga-side-item.active {
  background: var(--accent-soft);
  box-shadow: inset 3px 0 var(--accent);
}

.ga-side-item-main {
  min-width: 0;
  flex: 1;
  border: 0;
  padding: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ga-side-item-main strong {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
  overflow: hidden;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.45;
  font-weight: 500;
}

.ga-side-item-main small {
  color: var(--ink-muted);
  font-size: 11px;
  overflow-wrap: anywhere;
}

.ga-side-del {
  opacity: 0;
  flex: none;
}

.ga-side-item:hover .ga-side-del,
.ga-side-item:focus-within .ga-side-del,
.ga-side-item.active .ga-side-del {
  opacity: 1;
}

.global-agent-main {
  container-type: inline-size;
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
}

.ga-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  height: 50px;
  padding: 0 12px;
  border-bottom: 1px solid var(--line);
  background: rgb(255 255 255 / 86%);
}

.ga-header-left,
.ga-header-right {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ga-brand-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent-dark);
  flex: none;
}

.ga-title {
  overflow: hidden;
  color: var(--ink);
  font-size: 13.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ga-scope-select {
  width: auto;
  max-width: 190px;
}

.ga-scope-select :deep(.app-select-trigger) {
  height: 28px;
  min-height: 28px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--canvas);
  color: var(--ink-muted);
  font-size: 11.5px;
  font-weight: 500;
}

.ga-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
  flex: none;
  transition: background .15s ease, color .15s ease;
}

.ga-icon-btn:hover {
  background: var(--wash);
  color: var(--ink);
}

.ga-icon-btn.active {
  background: var(--accent-soft);
  color: var(--accent-dark);
}

.ga-icon-btn.is-close:hover {
  background: rgb(225 29 72 / 10%);
  color: var(--danger);
}

.ga-error {
  margin: 8px 16px 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: rgb(225 29 72 / 8%);
  color: var(--danger);
  font-size: 12px;
}

.ga-stream {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ga-empty {
  margin: auto;
  max-width: 420px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 24px 12px;
}

.ga-empty-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: 14px;
  background: var(--canvas);
  border: 1px solid var(--line);
  color: var(--ink-muted);
}

.ga-empty h3 {
  margin: 0;
  color: var(--ink);
  font-size: 16px;
  font-weight: 600;
}

.ga-empty p {
  margin: 0;
  color: var(--ink-muted);
  font-size: 12.5px;
  line-height: 1.6;
}

.ga-quick-prompts {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 6px;
}

.ga-quick-prompts button {
  padding: 6px 12px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--paper);
  color: var(--ink-muted);
  font-size: 12px;
  cursor: pointer;
  transition: border-color .15s ease, color .15s ease, background .15s ease;
}

.ga-quick-prompts button:hover {
  border-color: var(--accent);
  color: var(--ink);
  background: var(--accent-soft);
}

.ga-msg {
  display: flex;
  min-width: 0;
}

.ga-msg[data-role='user'] {
  justify-content: flex-end;
}

.ga-msg[data-role='assistant'] {
  justify-content: flex-start;
}

.ga-bubble-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  max-width: 88%;
}
.ga-with-tools {
  width: 100%;
  max-width: min(100%, 900px);
  gap: 10px;
}
.ga-msg[data-role='assistant'] .ga-bubble { width: fit-content; max-width: 100%; }
.ga-past-error p { margin: 3px 0 7px; }
.ga-past-error details { color: var(--ink-muted); font-size: 12px; }
.ga-past-error summary { cursor: pointer; }
.ga-past-error code { display: block; margin-top: 6px; overflow-wrap: anywhere; }

.ga-bubble {
  min-width: 0;
  padding: 10px 14px;
  border-radius: 14px;
  font-size: 13px;
  line-height: 1.6;
}

.ga-bubble :deep(.markstream-vue) {
  min-width: 0;
  max-width: 100%;
  --ms-text-body: 13px;
  --ms-leading-body: 1.6;
  --ms-flow-paragraph-y: 0.55em;
  --ms-flow-list-y: 0.5em;
  --ms-flow-list-item-y: 0.25em;
  --ms-flow-heading-1-mt: 0;
  --ms-flow-heading-1-mb: 0.5em;
  --ms-flow-heading-2-mt: 0.9em;
  --ms-flow-heading-2-mb: 0.4em;
  --ms-flow-heading-3-mt: 0.75em;
  --ms-flow-heading-3-mb: 0.25em;
  --ms-flow-blockquote-y: 0.6em;
  --ms-flow-table-y: 0.6em;
  --ms-flow-hr-y: 0.9em;
}

.ga-bubble :deep(.markstream-vue > :first-child),
.ga-bubble :deep(.markstream-vue p:first-child) {
  margin-top: 0 !important;
}

.ga-bubble :deep(.markstream-vue > :last-child),
.ga-bubble :deep(.markstream-vue p:last-child) {
  margin-bottom: 0 !important;
}

.ga-bubble :deep(.markstream-vue pre),
.ga-bubble :deep(.markstream-vue .table-node-wrapper) {
  max-width: 100%;
  overflow-x: auto;
}

.ga-thought-body :deep(.markstream-vue) {
  --ms-text-body: 12px;
  --ms-leading-body: 1.5;
  --ms-flow-paragraph-y: 0.25em;
}

.ga-thought-body :deep(blockquote),
.ga-thought-body :deep(p) {
  margin: 3px 0;
}

.ga-thought-body :deep(.markstream-vue > :first-child) { margin-top: 0 !important; }
.ga-thought-body :deep(.markstream-vue > :last-child) { margin-bottom: 0 !important; }

.ga-msg[data-role='assistant'] .ga-bubble {
  border: 1px solid var(--line);
  border-top-left-radius: 4px;
  background: var(--canvas);
  color: var(--ink);
}

.ga-msg[data-role='user'] .ga-bubble {
  border-top-right-radius: 4px;
  background: var(--ink);
  color: #fff;
}

.ga-user-text {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ga-msg-actions {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 4px 2px;
}
.ga-msg-actions > button {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  min-height: 28px;
  gap: 5px;
  padding: 4px 7px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: color .15s ease, background .15s ease;
}
.ga-msg-actions .reply-project { margin-left: 6px; }
.ga-created-count {
  padding: 1px 5px;
  border-radius: 5px;
  font-size: 11px;
  color: var(--accent-dark);
  background: var(--accent-soft);
}
.ga-msg-actions > button:disabled {
  opacity: 0.5;
  cursor: default;
}

.ga-msg-actions > button:hover:not(:disabled), .ga-msg-actions > button:focus-visible {
  background: var(--accent-soft);
  color: var(--accent-dark);
}
@container (max-width: 620px) {
  .ga-msg[data-role='assistant'] .ga-bubble-wrap { max-width: 100%; }
  .ga-msg-actions > button { padding: 7px 5px; gap: 3px; }
  .ga-msg-actions .reply-project { margin-left: 3px; }
  .ga-action-verb { display: none; }
}
@container (max-width: 455px) {
  .ga-msg-actions > button > svg { display: none; }
  .ga-msg-actions > button { padding: 9px 6px; }
  .ga-msg-actions .reply-project :deep(.app-select-trigger) { height: 32px; gap: 3px; }
}
@container (max-width: 355px) {
  .ga-msg-actions > button { padding-inline: 4px; }
  .ga-msg-actions .reply-project > :deep(svg) { display: none; }
  .ga-msg-actions .reply-project :deep(.app-select-trigger) { padding-inline: 5px; }
}

.ga-thought {
  display: grid;
  gap: 4px;
  min-width: 0;
  max-width: 88%;
}

.ga-thought-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: fit-content;
  padding: 2px 8px 2px 4px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-ter);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.ga-thought-toggle:hover {
  background: var(--wash);
  color: var(--ink-muted);
}

.ga-thought-chevron {
  transition: transform .15s ease;
}

.ga-thought-toggle[aria-expanded='true'] .ga-thought-chevron {
  transform: rotate(90deg);
}

.ga-thought-body {
  padding: 2px 0 2px 12px;
  border-left: 2px solid var(--line-strong);
  color: var(--ink-muted);
  font-size: 12px;
}

.ga-composer {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px 14px;
  border-top: 1px solid var(--line);
  background: var(--canvas);
}

.ga-input-grip {
  position: absolute;
  inset: -8px 12px auto;
  display: grid;
  place-items: center;
  height: 18px;
  touch-action: none;
  cursor: ns-resize;
  z-index: 1;
}
.ga-input-grip::before {
  content: '';
  width: 42px;
  height: 4px;
  border-radius: 4px;
  background: var(--line-strong);
}
.ga-input-grip:is(:hover, :focus-visible)::before,
.resizing-input .ga-input-grip::before { background: var(--accent); }
.resizing-input, .resizing-input * { cursor: ns-resize !important; user-select: none; }

.ga-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: max(30px, 10dvh);
  overflow-y: auto;
}

.ga-attach-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 240px;
  padding: 3px 8px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--paper);
  color: var(--ink-muted);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ga-attach-chip button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--ink-ter);
  cursor: pointer;
}

.ga-attach-chip button:hover {
  background: var(--wash);
  color: var(--ink);
}

.ga-input-card {
  position: relative;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line-strong);
  border-radius: 14px;
  background: var(--paper);
  box-shadow: 0 1px 2px rgb(0 0 0 / 3%);
  transition: border-color .15s ease, box-shadow .15s ease;
}

.ga-input-card:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgb(16 185 129 / 12%);
}

.ga-input-card textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 48px;
  overflow-y: auto;
  padding: 10px 12px 4px;
  border: 0;
  background: transparent;
  color: var(--ink);
  font: 13px/1.55 var(--font-sans);
  resize: none;
  outline: none;
}

.ga-input-card textarea:focus,
.ga-input-card textarea:focus-visible {
  border: 0;
  box-shadow: none;
  outline: none;
}

.ga-input-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px 8px;
}

.ga-input-left {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 auto;
  align-items: center;
  gap: 6px;
}

.ga-input-right {
  display: flex;
  flex: none;
  align-items: center;
}

.ga-pill-select {
  width: auto;
  min-width: 0;
  flex: 0 1 auto;
}

.ga-adapter-select { max-width: 168px; }
.ga-perm-select { max-width: 132px; }

.ga-pill-select :deep(.app-select-trigger) {
  width: auto;
  max-width: 100%;
  min-height: 26px;
  height: 26px;
  padding: 0 8px 0 10px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--canvas);
  color: var(--ink-muted);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.ga-readonly-badge {
  flex: none;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--canvas);
  border: 1px solid var(--line);
  color: var(--ink-ter);
  font-size: 11px;
  white-space: nowrap;
}

.ga-ghost-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.ga-ghost-btn:hover {
  background: var(--wash);
  color: var(--ink);
}

.ga-send-btn {
  display: grid;
  flex: none;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--ink);
  color: #fff;
  cursor: pointer;
  transition: opacity .15s ease, transform .15s ease;
}

.ga-send-btn:hover:not(:disabled) {
  opacity: 0.88;
}

.ga-send-btn:disabled {
  background: rgb(0 0 0 / 12%);
  cursor: not-allowed;
}

.ga-send-btn.is-stop {
  background: var(--ink);
  color: #fff;
  box-shadow: 0 0 0 3px rgb(15 23 42 / 10%);
  transition: background .15s ease, box-shadow .15s ease, transform .15s ease;
}

.ga-send-btn.is-stop:hover:not(:disabled) {
  opacity: 1;
  background: var(--danger);
  box-shadow: 0 0 0 3px rgb(220 38 38 / 16%);
}

.ga-send-btn.is-stop .stop-square {
  display: block;
  width: 9px;
  height: 9px;
  border-radius: 2.5px;
  background: currentColor;
}

.ga-attach-popover {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 0;
  width: min(340px, calc(100% - 8px));
  padding: 10px;
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  background: rgb(255 255 255 / 98%);
  backdrop-filter: blur(20px);
  box-shadow: 0 14px 36px rgb(0 0 0 / 14%);
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ga-attach-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}

.ga-attach-popover input {
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  font-size: 12px;
}

.ga-attach-list {
  max-height: 200px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ga-attach-option {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.ga-attach-option:hover {
  background: var(--wash);
}

.ga-attach-code {
  flex: none;
  color: var(--ink-ter);
  font-family: var(--font-mono);
  font-size: 11px;
}

.ga-attach-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ga-sidebar-backdrop {
  position: absolute;
  inset: 0;
  z-index: 4;
  background: rgb(20 24 21 / 32%);
}

.overlay-history .global-agent-sidebar {
  position: absolute;
  inset: 0 auto 0 0;
  z-index: 5;
  width: min(var(--history-width), 80vw);
  box-shadow: 12px 0 32px rgb(0 0 0 / 16%);
}

@container (max-width: 520px) {
  .ga-header {
    height: auto;
    min-height: 50px;
    padding-block: 8px;
    flex-wrap: wrap;
  }
  .ga-ghost-btn {
    padding-inline: 6px;
  }
  .ga-ghost-btn span { display: none; }
  .ga-input-left { gap: 4px; }
  .ga-scope-select { max-width: 148px; }
  .ga-header-left { flex: 1 1 0; }
  .ga-header-right { margin-left: auto; }
  .ga-adapter-select { max-width: min(32cqw, 138px); }
  .ga-perm-select { max-width: 22cqw; }
}

@container (max-width: 400px) {
  .ga-header-left { flex-basis: 100%; }
  .ga-header-right { width: 100%; }
  .ga-scope-select { margin-right: auto; }
  .ga-adapter-select { max-width: 28cqw; }
  .ga-readonly-badge { padding-inline: 5px; }
  .ga-input-toolbar { padding-inline: 5px; }
}

.ga-input-card.is-dragover {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.ga-attached-images {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 8px 0;
  max-height: max(50px, 12dvh);
  overflow-y: auto;
}

.ga-image-chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 180px;
  padding: 3px 22px 3px 3px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--canvas);
  font-size: 11px;
  color: var(--ink-muted);
}

.ga-image-chip img {
  display: block;
  width: 40px;
  height: 40px;
  border-radius: 5px;
  object-fit: cover;
  flex: none;
  background: #ffffff;
}

.ga-image-chip span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ga-image-chip button {
  position: absolute;
  top: 2px;
  right: 2px;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-ter);
  cursor: pointer;
}

.ga-image-chip button:hover {
  background: rgb(0 0 0 / 8%);
  color: var(--ink);
}

.ga-image-uploading {
  font-size: 11px;
  color: var(--ink-ter);
}

.ga-bubble-images {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}

.ga-bubble-images a {
  display: block;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 18%);
}

.ga-bubble-images img {
  display: block;
  max-width: 160px;
  max-height: 120px;
  object-fit: cover;
}

.global-agent-backdrop.mobile-only {
  display: none;
}

@media (max-width: 620px) {
  .global-agent-root,
  .global-agent-root.expanded {
    padding: 0;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    pointer-events: auto;
  }
  .global-agent-backdrop.mobile-only {
    display: block;
    background: rgb(20 24 21 / 42%);
    animation: fade-in 160ms ease;
  }
  .global-agent-shell,
  .global-agent-shell.expanded {
    position: relative;
    top: auto;
    right: auto;
    bottom: auto;
    z-index: 1;
    width: 100vw !important;
    margin: 0;
    height: 90dvh;
    max-height: 90dvh;
    max-width: 100vw;
    border-radius: 16px 16px 0 0;
    border: 0;
    overflow: hidden;
    animation: detail-drawer-in 200ms cubic-bezier(.32,.72,0,1);
  }
  .ga-header {
    flex-wrap: wrap;
    height: auto;
    min-height: 48px;
    padding: 10px 12px 8px;
    gap: 8px;
  }
  .ga-header-left { min-width: 0; }
  .ga-header-right {
    flex: none;
    gap: 4px;
  }
  .ga-expand-btn {
    display: none;
  }
  .ga-scope-select {
    max-width: 148px;
  }
  .ga-composer {
    padding: 8px 12px calc(10px + env(safe-area-inset-bottom));
  }
}
</style>

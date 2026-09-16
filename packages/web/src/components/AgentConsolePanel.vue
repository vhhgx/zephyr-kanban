<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { BookMarked, Bot, CircleStop, FileText, Play, RefreshCw, Send, StickyNote, Trash2, X } from '@lucide/vue'
import type { AgentEvent, Card, Execution, Project, DocumentFile } from '@zephyr-kanban/core'
import { api, type RuntimeInfo } from '../api/client.ts'
import { adapterSelectOptions, permissionSelectOptions, preferredPermissionMode } from '../agent-options.ts'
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
}>()
const emit = defineEmits<{ close: []; changed: []; minimize: []; focus: []; projectChange: [projectId: string] }>()

interface ConsoleLine {
  readonly id: number
  readonly cardId: string | null
  readonly stream: 'system' | 'user' | 'assistant' | 'error'
  readonly text: string
  readonly html: string | null
}

const runtime = ref<RuntimeInfo | null>(null)
const projectId = ref(props.initialProjectId)
const executions = ref<readonly Execution[]>([])
const selectedCardId = ref('')
const sessionCard = ref<Card | null>(null)
const requirementSessionId = ref<string | null>(null)
const adapterType = ref('')
const permissionMode = ref('')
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
const renderTimers = new Map<number, ReturnType<typeof setTimeout>>()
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
    if (Array.isArray(parsed?.lines)) lines.value = parsed.lines.slice(-500)
  } catch { /* ignore malformed local draft */ }
}

const project = computed(() => props.projects.find(item => item.id === projectId.value) ?? null)
const panel = ref<HTMLElement | null>(null)
const availableCards = computed(() => props.cards.filter(card => card.projectId === projectId.value))
const selectedCard = computed(() => availableCards.value.find(card => card.id === selectedCardId.value) ?? sessionCard.value)
const activeExecution = computed(() => executions.value.find(item => item.cardId === selectedCardId.value
  && (item.status === 'pending' || item.status === 'running')) ?? null)
const adapter = computed(() => runtime.value?.adapters.find(item => item.type === adapterType.value) ?? null)
const projectOptions = computed(() => props.projects.map(item => ({ value: item.id, label: item.name })))
const sessionOptions = computed(() => [
  { value: '', label: '新需求会话（未绑定卡片）' },
  ...availableCards.value.map(card => ({ value: card.id, label: card.type === 'project' ? '项目审查' : card.title })),
])
const adapterOptions = computed(() => adapterSelectOptions(runtime.value))
const permissionOptions = computed(() => permissionSelectOptions(adapter.value))

watch(adapter, value => {
  if (value === null) return
  if (!value.permissionModes.includes(permissionMode.value)) permissionMode.value = preferredPermissionMode(value, 'write')
})

function append(stream: ConsoleLine['stream'], text: string, cardId: string | null = null): void {
  const previous = lines.value.at(-1)
  if (stream === 'assistant' && previous?.stream === 'assistant' && previous.cardId === cardId) {
    // Keep the last rendered block visible while a stream is still arriving.
    // This avoids swapping the DOM between Markdown and plain text on every chunk.
    const merged: ConsoleLine = { ...previous, text: previous.text + text }
    lines.value = [...lines.value.slice(0, -1), merged]
    persistDraft()
    persistSessionLine(merged.id)
    scheduleMarkdown(merged)
    return
  }
  const line: ConsoleLine = { id: ++lineId, stream, text, cardId, html: null }
  lines.value = [...lines.value, line].slice(-500)
  persistDraft()
  persistSessionLine(line.id)
  if (stream !== 'system') scheduleMarkdown(line)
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
    void api.addRequirementMessage(sessionId, line.stream === 'assistant' ? 'assistant' : 'system', line.text)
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

function scheduleMarkdown(line: ConsoleLine): void {
  const timer = renderTimers.get(line.id)
  if (timer !== undefined) clearTimeout(timer)
  renderTimers.set(line.id, setTimeout(async () => {
    renderTimers.delete(line.id)
    try {
      const html = await api.renderMarkdown(displayText(line.text))
      lines.value = lines.value.map(item => item.id === line.id ? { ...item, html } : item)
    } catch {
      // Plain text remains visible if rendering is unavailable while streaming.
    }
  }, 220))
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
    if (message.type === 'snapshot' && Array.isArray(message.executions)) executions.value = message.executions
    if (message.type === 'execution' && message.payload !== undefined) upsertExecution(message.payload as Execution)
    if (message.type === 'agent' && message.payload !== undefined) {
      const payload = message.payload as AgentEvent
      if (payload.type === 'stdout') append('assistant', payload.text, message.cardId ?? null)
      if (payload.type === 'stderr') {
        const optionalMcpFailure = payload.text.includes('rmcp::transport::worker')
          || payload.text.includes('UnexpectedServerResponse("HTTP 403')
        if (optionalMcpFailure) mcpWarningShown = true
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
        lines.value = history.messages.map((message, index) => ({ id:index + 1, cardId:null, stream: message.role === 'user' ? 'user' : message.role === 'assistant' ? 'assistant' : 'system', text:message.content, html:null }))
        lineId = lines.value.length
      }
    }
    if (props.initialCardId !== undefined && lines.value.length === 0) restoreDraft()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取 Agent 运行时'
  }
}

async function run(): Promise<void> {
  if (busy.value || instruction.value.trim() === '') return
  if (selectedCard.value === null) {
    if (project.value === null) return
    busy.value = true
    error.value = null
    const text = instruction.value.trim()
    append('user', text)
    if (requirementSessionId.value) void api.addRequirementMessage(requirementSessionId.value, 'user', text)
    try {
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
      await api.continueCard(card.id, {
        conversationOnly: true,
        ...(adapterType.value === '' ? {} : { adapterType: adapterType.value }),
        ...(permissionMode.value === '' || permissionMode.value === 'default' ? {} : { permissionMode: permissionMode.value }),
      })
      emit('changed')
      instruction.value = ''
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : 'Agent 启动失败'
    } finally { busy.value = false }
    return
  }
  busy.value = true
  error.value = null
  try {
    const text = instruction.value.trim()
    append('user', text, selectedCard.value.id)
    await api.addComment(selectedCard.value.id, text)
    await api.continueCard(selectedCard.value.id, {
      conversationOnly: true,
      ...(adapterType.value === '' ? {} : { adapterType: adapterType.value }),
      ...(permissionMode.value === '' || permissionMode.value === 'default' ? {} : { permissionMode: permissionMode.value }),
    })
    append('system', `Instruction queued for ${selectedCard.value.title}`, selectedCard.value.id)
    instruction.value = ''
    executions.value = await api.projectExecutions(projectId.value)
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Agent 启动失败'
  } finally {
    busy.value = false
  }
}

async function formRequirement(): Promise<void> {
  if (busy.value || project.value === null) return
  const content = lines.value.filter(line => line.stream === 'user' || line.stream === 'assistant').map(line => line.text).join('\n\n').trim()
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
  const content = lines.value.filter(line => line.stream === 'user' || line.stream === 'assistant').map(line => line.text).join('\n\n').trim()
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

onMounted(() => {
  window.addEventListener('keydown', handleKeydown, true)
  void load()
  connectEvents()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown, true)
  disposed = true
  if (reconnectTimer !== undefined) clearTimeout(reconnectTimer)
  socket?.close()
  for (const timer of renderTimers.values()) clearTimeout(timer)
  renderTimers.clear()
  for (const record of persistedMessages.values()) if (record.timer !== undefined) clearTimeout(record.timer)
  persistedMessages.clear()
})

watch(projectId, async () => {
  emit('projectChange', projectId.value)
  lines.value = []
  mcpWarningShown = false
  selectedCardId.value = ''
  sessionCard.value = null
  await load()
  connectEvents()
})
</script>

<template>
  <Teleport to="body">
        <section
          ref="panel"
          class="tool-window agent-panel chatgpt-agent"
          :class="{ minimized }"
          :style="{ '--tool-offset': `${windowIndex * 28}px`, '--tool-layer': String(layer) }"
          aria-label="Agent GUI 工作台"
          @pointerdown.capture="emit('focus')"
        >
          <header class="panel-header agent-header agent-chat-header">
            <div class="agent-chat-heading">
              <Bot :size="18" />
              <div><strong>Agent GUI</strong><span>{{ connected ? '在线' : '重新连接中' }} · {{ adapterType || '未选择 Agent' }}</span></div>
            </div>
            <div class="window-actions">
              <button class="window-minimize" type="button" aria-label="最小化 Agent GUI" title="最小化" @click="emit('minimize')">−</button>
              <button class="icon-button" type="button" aria-label="关闭 Agent GUI" title="关闭" @click="emit('close')"><X :size="18" /></button>
            </div>
          </header>

          <code class="agent-cwd">cwd: {{ project?.path }}</code>

          <p v-if="error" class="inline-error agent-error" role="alert">{{ error }}</p>

          <section class="agent-stream" aria-live="polite">
            <div class="agent-stream-body">
              <div v-if="lines.filter(item => item.stream === 'user' || item.stream === 'assistant').length === 0" class="agent-stream-empty">
                <Bot :size="26" />
                <strong>开始新的对话</strong>
                <span>向 Agent 描述需求，或从需求池选择一张卡片继续会话</span>
              </div>
              <article
                v-for="line in lines.filter(item => item.stream === 'user' || item.stream === 'assistant')"
                :key="line.id"
                class="agent-message"
                :data-role="line.stream"
                :class="{ dimmed: line.cardId !== null && line.cardId !== selectedCardId }"
              >
                <template v-if="line.stream === 'assistant'">
                  <header class="agent-message-head">
                    <span class="agent-avatar"><Bot :size="14" /></span>
                    <span class="agent-name">{{ adapterType || 'agent' }}</span>
                  </header>
                  <div class="agent-bubble">
                    <div v-if="line.html" class="vp-doc" v-html="line.html" />
                    <p v-else>{{ displayText(line.text) }}</p>
                    <div v-if="memoryWriteTargets(line.text).length" class="memory-chips">
                      <span v-for="target in memoryWriteTargets(line.text)" :key="target"><BookMarked :size="12" /> 已写入 {{ target }}</span>
                    </div>
                  </div>
                </template>
                <template v-else>
                  <div v-if="line.html" class="vp-doc" v-html="line.html" />
                  <p v-else>{{ displayText(line.text) }}</p>
                </template>
              </article>
            </div>
          </section>

          <section class="agent-composer">
            <div class="composer-controls">
              <label class="agent-inline-select">项目<AppSelect v-model="projectId" :options="projectOptions" aria-label="项目" /></label>
              <label class="agent-inline-select">会话<AppSelect v-model="selectedCardId" :options="sessionOptions" aria-label="会话" /></label>
              <label class="agent-inline-select">Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="Agent" /></label>
              <label class="agent-inline-select">权限<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限" /></label>
              <button class="composer-ghost" type="button" :disabled="busy || project === null" @click="openDocumentPicker"><FileText :size="14" /> 文档</button>
              <span v-if="documentPath" class="selected-document">{{ documentPath.split('/').pop() }}</span>
              <div v-if="documentPickerOpen" class="document-picker-popover">
                <input v-model="documentQuery" placeholder="过滤文档名称或路径…" aria-label="过滤文档" />
                <p v-if="documentLoading" class="muted-copy">正在读取文档…</p>
                <button v-for="file in filteredDocumentFiles" :key="file.path" type="button" class="document-picker-item" @click="chooseDocument(file)">
                  <FileText :size="14" /><span>{{ file.relativePath }}</span>
                </button>
                <p v-if="!documentLoading && filteredDocumentFiles.length === 0" class="muted-copy">没有匹配的 Markdown 文档</p>
              </div>
            </div>
            <div class="composer-box">
              <textarea
                v-model="instruction"
                rows="1"
                maxlength="32768"
                placeholder="给所选卡片补充指令，并启动或继续对应 Agent 会话"
                :disabled="project?.status !== 'active'"
                @keydown.meta.enter.prevent="run"
                @keydown.ctrl.enter.prevent="run"
              />
              <div class="composer-foot">
                <span v-if="activeExecution" class="execution-indicator"><span /> {{ activeExecution.adapterType }} 正在执行</span>
                <span v-else class="composer-hint">{{ selectedCard?.sessionId ? '将优先恢复已有会话' : '将创建短会话并注入知识库' }}</span>
                <div class="composer-actions">
                  <button class="composer-ghost" type="button" :disabled="busy || lines.length === 0 || project === null" @click="formRequirement">形成需求卡</button>
                  <button class="composer-ghost" type="button" :disabled="busy || lines.length === 0 || project === null" @click="saveMemo"><StickyNote :size="14" /> 记为备忘</button>
                  <button v-if="activeExecution" class="composer-send is-stop" type="button" :disabled="busy" aria-label="停止执行" title="停止" @click="stop">
                    <CircleStop :size="17" />
                  </button>
                  <button v-else class="composer-send" type="button" :disabled="busy || !instruction.trim() || project?.status !== 'active'" aria-label="发送并执行" title="发送并执行（⌘/Ctrl + Enter）" @click="run">
                    <Send :size="17" />
                  </button>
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
        </section>
  </Teleport>
</template>

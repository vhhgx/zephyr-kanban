<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Activity,
  ArchiveRestore,
  Bell,
  FolderPlus,
  Bot,
  BookOpenText,
  Command,
  RefreshCw,
  Rocket,
  FileSearch,
  Settings,
  TerminalSquare,
  Wind,
  X,
} from '@lucide/vue'
import type { AgentRunOptions, Card, ColumnKey, GitSplitGranularity, Project, ProjectReviewScope } from '@zephyr-kanban/core'
import { useBoardStore } from '../stores/board.ts'
import BoardColumn from '../components/board/BoardColumn.vue'
import CreateProjectDialog, { type ProjectWizardStage } from '../components/CreateProjectDialog.vue'
import CardDetailPanel from '../components/CardDetailPanel.vue'
import KnowledgePanel from '../components/KnowledgePanel.vue'
import TerminalPanel from '../components/TerminalPanel.vue'
import AgentConsolePanel from '../components/AgentConsolePanel.vue'
import NotificationPanel from '../components/NotificationPanel.vue'
import DocumentReviewPanel from '../components/DocumentReviewPanel.vue'
import ExecutionLaunchDialog from '../components/ExecutionLaunchDialog.vue'
import WorktreeGuideDialog from '../components/WorktreeGuideDialog.vue'
import WorktreePickerDialog from '../components/WorktreePickerDialog.vue'
import ProjectGitDialog from '../components/ProjectGitDialog.vue'
import ProjectReviewDialog from '../components/ProjectReviewDialog.vue'
import ArchivedCardsPanel from '../components/ArchivedCardsPanel.vue'
import SettingsDialog from '../components/SettingsDialog.vue'
import ToolLaunchDialog, { type ToolLaunchInput } from '../components/ToolLaunchDialog.vue'
import { api } from '../api/client.ts'
import { uuid } from '../uuid.ts'

const store = useBoardStore()
const route = useRoute()
const router = useRouter()
interface CardLayer {
  readonly card: Card
  readonly anchor: HTMLElement | null
  readonly side?: 'left' | 'right'
}
const cardLayers = ref<readonly CardLayer[]>([])
const knowledgeOpen = ref(false)
const documentReviewOpen = ref(false)
const initialDocumentReviewId = ref<string | null>(null)
const notificationsOpen = ref(false)
const archivedCardsOpen = ref(false)
const settingsOpen = ref(false)
const createProjectOpen = ref(false)
const projectActionBusy = ref(false)
const pendingDevelopmentMove = ref<{ card: Card; beforeCardId?: string } | null>(null)
const pendingProjectReview = ref<Project | null>(null)
const pendingToolLaunch = ref<'terminal' | 'agent' | null>(null)
const mobileColumn = ref<ColumnKey>('project')
const mobileDockOpen = ref(false)
const MOBILE_COLUMN_KEY = 'zephyr-kanban.mobile-column'
const toolProjectId = ref('')
let refreshTimer: ReturnType<typeof setInterval> | undefined
// 安卓侧滑 / 浏览器返回:卡片浮层打开时优先关浮层而不是离开页面。
let suppressPopCloseCount = 0
function isZephyrState(): boolean {
  const state = window.history.state as { zephyrCardLayer?: boolean; zephyrPanel?: string } | null
  return state?.zephyrCardLayer === true || typeof state?.zephyrPanel === 'string'
}
function handlePopState(): void {
  if (suppressPopCloseCount > 0) { suppressPopCloseCount -= 1; return }
  if (cardLayers.value.length > 0) { cardLayers.value = cardLayers.value.slice(0, -1); return }
  if (knowledgeOpen.value) { knowledgeOpen.value = false; return }
  if (documentReviewOpen.value) { documentReviewOpen.value = false; return }
}
interface ToolWindow { readonly id: string; readonly projectId: string; readonly minimized: boolean; readonly layer: number; readonly sessionId?: string | null }
interface AgentWindow extends ToolWindow {
  readonly initialCardId?: string
  readonly initialAdapterType?: string
  readonly initialPermissionMode?: string
}
const terminalWindows = ref<readonly ToolWindow[]>([])
const agentWindows = ref<readonly AgentWindow[]>([])
let nextToolLayer = 300
const TERMINAL_WINDOWS_KEY = 'zephyr-kanban.terminal-windows'

const cardsByColumn = computed(() => {
  const groups = new Map<ColumnKey, Card[]>()
  for (const card of store.board?.cards ?? []) {
    const cards = groups.get(card.columnKey) ?? []
    cards.push(card)
    groups.set(card.columnKey, cards)
  }
  return groups
})

const activeCount = computed(() => store.board?.cards.filter(card => card.columnKey === 'dev').length ?? 0)
const readyCount = computed(() => store.board?.cards.filter(card => card.columnKey === 'ready').length ?? 0)
const approvalCount = computed(() => store.board?.cards.filter(card => card.columnKey === 'review'
  || (card.type === 'acceptance' && card.columnKey === 'test')).length ?? 0)
// 未读备忘：最近 24h 内创建且未在本地标记已读；打开详情即标记。
const SEEN_MEMOS_KEY = 'zephyr.seen-memos'
const seenMemos = ref<Set<string>>((() => {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_MEMOS_KEY) ?? '[]') as string[]) } catch { return new Set() }
})())
function markMemoSeen(cardId: string): void {
  if (seenMemos.value.has(cardId)) return
  seenMemos.value.add(cardId)
  try { localStorage.setItem(SEEN_MEMOS_KEY, JSON.stringify([...seenMemos.value])) } catch { /* 隐私模式等场景忽略 */ }
}
const memoNotifications = computed(() => (store.board?.cards ?? [])
  .filter(card => card.type === 'memo' && Date.now() - card.createdAt < 24 * 3_600_000 && !seenMemos.value.has(card.id))
  .sort((a, b) => b.createdAt - a.createdAt))
const approvalBadgeCount = computed(() => approvalCount.value + memoNotifications.value.length)
const releaseCount = computed(() => store.board?.cards.filter(card => card.columnKey === 'release').length ?? 0)
const pendingDevelopmentProject = computed(() => store.projects.find(project => project.id === pendingDevelopmentMove.value?.card.projectId) ?? null)

// 执行队列浮窗：挂在 board-metrics 的“执行中”指标上。
interface QueueItem {
  readonly card: Card
  readonly state: 'running' | 'queued'
  readonly position: number | null
  readonly projectName: string
}
const queueOpen = ref(false)
const queueBusyId = ref<string | null>(null)
const queueButton = ref<HTMLElement | null>(null)
const queueStyle = ref({ top: 0, left: 0 })
const queueItems = computed<readonly QueueItem[]>(() => {
  const activity = store.board?.cardActivity ?? {}
  const items: QueueItem[] = []
  for (const card of store.board?.cards ?? []) {
    const entry = activity[card.id]
    if (entry === undefined) continue
    const projectName = store.projects.find(project => project.id === card.projectId)?.name ?? '未知项目'
    if (entry.running) items.push({ card, state: 'running', position: null, projectName })
    else if (entry.queued) items.push({ card, state: 'queued', position: entry.queuePosition, projectName })
  }
  return items.sort((a, b) => {
    if (a.state !== b.state) return a.state === 'running' ? -1 : 1
    return (a.position ?? 0) - (b.position ?? 0)
  })
})
const queueRunningCount = computed(() => queueRunning.value.length)
const queuePendingCount = computed(() => queueQueued.value.length)
const queueRunning = computed(() => queueItems.value.filter(item => item.state === 'running'))
const queueQueued = computed(() => queueItems.value.filter(item => item.state === 'queued'))

async function toggleQueue(): Promise<void> {
  queueOpen.value = !queueOpen.value
  if (!queueOpen.value) return
  await nextTick()
  const rect = queueButton.value?.getBoundingClientRect()
  if (rect === undefined) return
  queueStyle.value = {
    top: Math.round(rect.bottom + 8),
    left: Math.round(Math.max(12, Math.min(rect.right - 320, window.innerWidth - 332))),
  }
}

function handleQueueOutside(event: PointerEvent): void {
  const element = event.target as Element
  // 队列浮窗自身与触发按钮（顶栏「执行中」胶囊）都不算外部点击。
  if (typeof element.closest === 'function' && element.closest('.queue-popover, .status-chip.is-queue') !== null) return
  queueOpen.value = false
}

function openFromQueue(card: Card): void {
  queueOpen.value = false
  openCard(card, null)
}

async function cancelQueued(cardId: string): Promise<void> {
  if (queueBusyId.value !== null) return
  queueBusyId.value = cardId
  try {
    await api.cancelQueued(cardId)
    await store.refresh()
  } finally {
    queueBusyId.value = null
  }
}

watch(() => store.currentProjectId, projectId => {
  if (projectId !== null) toolProjectId.value = projectId
})

watch(mobileColumn, value => {
  localStorage.setItem(MOBILE_COLUMN_KEY, value)
})

// 移动端在卡片区域左右滑动切换列；竖向滑动与点按不受影响。
let swipeStart: { x: number; y: number } | null = null

function handleSwipeStart(event: TouchEvent): void {
  const touch = event.touches[0]
  swipeStart = touch === undefined ? null : { x: touch.clientX, y: touch.clientY }
}

function handleSwipeEnd(event: TouchEvent): void {
  if (swipeStart === null) return
  const touch = event.changedTouches[0]
  const deltaX = (touch?.clientX ?? 0) - swipeStart.x
  const deltaY = (touch?.clientY ?? 0) - swipeStart.y
  swipeStart = null
  if (Math.abs(deltaX) < 64 || Math.abs(deltaX) < Math.abs(deltaY) * 1.2) return
  const columns = store.board?.columns ?? []
  const index = columns.findIndex(column => column.key === mobileColumn.value)
  const next = columns[deltaX < 0 ? index + 1 : index - 1]
  if (next !== undefined) mobileColumn.value = next.key
}

watch(terminalWindows, windows => {
  const resumable = windows
    .filter(window => typeof window.sessionId === 'string')
    .map(window => ({ id: window.id, projectId: window.projectId, sessionId: window.sessionId }))
  localStorage.setItem(TERMINAL_WINDOWS_KEY, JSON.stringify(resumable))
}, { deep: true })

onMounted(async () => {
  await store.initialize()
  // 移动端列 tab 选中状态跨刷新保留。
  const savedColumn = localStorage.getItem(MOBILE_COLUMN_KEY)
  if (savedColumn !== null && store.board?.columns.some(column => column.key === savedColumn)) {
    mobileColumn.value = savedColumn as ColumnKey
  }
  // 复制链接打开：?card=<id> 直接弹出对应卡片浮窗，随后清掉 query。
  const requestedCardId = route.query.card
  if (typeof requestedCardId === 'string' && requestedCardId !== '') {
    const target = store.board?.cards.find(card => card.id === requestedCardId)
    if (target !== undefined) { cardLayers.value = [{ card: target, anchor: null }]; history.pushState({ zephyrCardLayer: true }, '') }
    void router.replace({ query: {} })
  }
  try {
    const saved = JSON.parse(localStorage.getItem(TERMINAL_WINDOWS_KEY) ?? '[]') as Array<{ id?: unknown; projectId?: unknown; sessionId?: unknown }>
    terminalWindows.value = saved.flatMap(item => (
      typeof item.id === 'string'
      && typeof item.projectId === 'string'
      && typeof item.sessionId === 'string'
      && store.projects.some(project => project.id === item.projectId)
        ? [{ id: item.id, projectId: item.projectId, sessionId: item.sessionId, minimized: true, layer: ++nextToolLayer }]
        : []
    ))
  } catch {
    localStorage.removeItem(TERMINAL_WINDOWS_KEY)
  }
  refreshTimer = setInterval(() => {
    if (document.visibilityState === 'visible') void store.refresh()
  }, 2_000)
  document.addEventListener('pointerdown', handleQueueOutside)
  window.addEventListener('popstate', handlePopState)
})

onBeforeUnmount(() => {
  if (refreshTimer !== undefined) clearInterval(refreshTimer)
  document.removeEventListener('pointerdown', handleQueueOutside)
  window.removeEventListener('popstate', handlePopState)
})

const guideOpen = ref(false)
const guidePending = ref<{ card: Card; beforeCardId?: string } | null>(null)
// 轻量 toast:替代 alert 类确认反馈,2.2s 自动消失。
const toastMessage = ref<string | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | undefined
function showToast(message: string): void {
  toastMessage.value = message
  if (toastTimer !== undefined) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toastMessage.value = null }, 2_200)
}

async function selectProject(projectId: string): Promise<void> {
  if (projectId) await store.selectProject(projectId)
}

async function refreshBoard(): Promise<void> {
  await store.refresh()
}

async function openNotification(card: Card): Promise<void> {
  if (card.projectId !== store.currentProjectId) await store.selectProject(card.projectId)
  if (card.type === 'memo') markMemoSeen(card.id)
  cardLayers.value = [{ card, anchor: null }]
  history.pushState({ zephyrCardLayer: true }, '')
  notificationsOpen.value = false
}

function openCard(card: Card, anchor: HTMLElement | null = null, forceOverview = false): void {
  if (card.type === 'memo') markMemoSeen(card.id)
  // 项目卡 = 项目中心:多项目点击开概览浮窗;单项目点击即切换(概览走右键「项目概览」)。
  if (card.type === 'project' && store.projects.length <= 1 && !forceOverview) {
    void selectProject(card.projectId).then(() => showToast(`操作项目:${projectNameOf(card)}`))
    return
  }
  cardLayers.value = [{ card, anchor }]
  history.pushState({ zephyrCardLayer: true }, '')
}

function projectNameOf(card: Card): string {
  return store.projects.find(item => item.id === card.projectId)?.name ?? card.title
}

function projectSetActive(projectId: string): void {
  void selectProject(projectId).then(() => showToast(`操作项目:${store.projects.find(item => item.id === projectId)?.name ?? projectId}`))
}

function openCardSession(card: Card): void {
  // 已有绑定该卡的 Agent 窗口时聚焦复用，避免重复开窗。
  const existing = agentWindows.value.find(item => item.initialCardId === card.id)
  if (existing !== undefined) {
    agentWindows.value = agentWindows.value.map(item => item.id === existing.id
      ? { ...item, minimized: false, layer: ++nextToolLayer }
      : item)
    return
  }
  // 需求池卡片点击直达该卡会话的 Agent GUI；会话与卡片绑定由 AgentConsolePanel 依卡标签恢复。
  openAgent(card.projectId, card.id)
}

function openSubtask(card: Card, anchor: HTMLElement | null, side: 'left' | 'right', parentIndex: number): void {
  cardLayers.value = [...cardLayers.value.slice(0, parentIndex + 1), { card, anchor, side }]
  history.pushState({ zephyrCardLayer: true }, '')
}

function closeCardLayer(index: number): void {
  cardLayers.value = cardLayers.value.slice(0, index)
  if (isZephyrState()) { suppressPopCloseCount += 1; history.back() }
}

function closeAllCardLayers(): void {
  const closed = cardLayers.value.length
  cardLayers.value = []
  for (let i = 0; i < closed; i += 1) {
    if (isZephyrState()) { suppressPopCloseCount += 1; history.back() }
  }
}

async function projectAction(action: () => Promise<void>): Promise<void> {
  if (projectActionBusy.value) return
  projectActionBusy.value = true
  try { await action() }
  finally { projectActionBusy.value = false }
}

async function archiveProject(projectId: string): Promise<void> {
  if (!window.confirm('归档后项目卡和相关工作会标记为归档状态，可随时恢复。确认归档？')) return
  await projectAction(() => store.setProjectStatus('archived', projectId))
}

async function releaseWithVersion(): Promise<void> {
  const version = window.prompt('发布版本号（可选，例如 v1.2.0）', '') ?? ''
  await projectAction(() => store.releaseProject(version))
}

// 项目卡的右键菜单动作：AI 审查 / 暂停恢复 / 归档。
function handleProjectAction(action: 'review' | 'toggle-status' | 'archive' | 'set-active' | 'git', projectId: string): void {
  const project = store.projects.find(item => item.id === projectId)
  if (project === undefined) return
  if (action === 'set-active') {
    void selectProject(projectId).then(() => showToast(`操作项目:${project.name}`))
    return
  }
  if (action === 'review') {
    pendingProjectReview.value = project
    return
  }
  if (action === 'archive') {
    void archiveProject(projectId)
    return
  }
  if (action === 'git') {
    gitPanelProject.value = project
    return
  }
  void projectAction(() => store.setProjectStatus(project.status === 'paused' ? 'active' : 'paused', projectId))
}

// 需求池/待开发列的快速建卡：直接落列并排在第一位。
async function quickAddCard(columnKey: ColumnKey, title: string, beforeCardId?: string): Promise<void> {
  const card = await store.createCard({
    type: columnKey === 'backlog' ? 'requirement' : 'task',
    title,
    columnKey,
  })
  if (card !== null && beforeCardId !== undefined) await store.reorderCard(card.id, beforeCardId)
}

async function archiveCard(cardId: string): Promise<void> {
  if (!window.confirm('归档这张卡片？评论、Checklist、子任务与执行记录会保留。')) return
  await projectAction(async () => {
    await api.archiveCard(cardId)
    await refreshBoard()
  })
}

function openTerminal(projectId?: string | null): void {
  const target = typeof projectId === 'string' ? projectId : store.currentProjectId
  if (target === null) return
  mobileDockOpen.value = false
  terminalWindows.value = [...terminalWindows.value, {
    id: uuid(), projectId: target, minimized: false, layer: ++nextToolLayer,
  }]
}

function requestToolLaunch(kind: 'terminal' | 'agent', projectId?: string | null): void {
  if (typeof projectId === 'string' && projectId !== '') toolProjectId.value = projectId
  pendingToolLaunch.value = kind
}

function openProjectTool(kind: 'terminal' | 'agent', projectId: string): void {
  if (kind === 'terminal') openTerminal(projectId)
  else openAgent(projectId)
}

function confirmToolLaunch(input: ToolLaunchInput): void {
  const kind = pendingToolLaunch.value
  pendingToolLaunch.value = null
  toolProjectId.value = input.projectId
  if (kind === 'terminal') openTerminal(input.projectId)
  if (kind === 'agent') openAgent(input.projectId, undefined, {
    ...(input.adapterType === undefined ? {} : { adapterType: input.adapterType }),
    ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
  })
}

function openAgent(projectId?: string | null, initialCardId?: string, options: AgentRunOptions = {}): void {
  const target = typeof projectId === 'string' ? projectId : store.currentProjectId
  if (target === null) return
  mobileDockOpen.value = false
  agentWindows.value = [...agentWindows.value, {
    id: uuid(),
    projectId: target,
    ...(initialCardId === undefined ? {} : { initialCardId }),
    ...(options.adapterType === undefined ? {} : { initialAdapterType: options.adapterType }),
    ...(options.permissionMode === undefined ? {} : { initialPermissionMode: options.permissionMode }),
    minimized: false,
    layer: ++nextToolLayer,
  }]
}

function openRequirementAgent(): void {
  // 需求入口先进入 Agent GUI；需求卡在“形成需求”后再创建。
  openAgent(store.currentProjectId ?? store.projects[0]?.id ?? null)
}

async function createProject(input: {
  name: string
  path: string
  documentRoot: { label: string; path: string } | null
  startReview: boolean
  adapterType?: string
  permissionMode?: string
  reviewScope: readonly ProjectReviewScope[]
}, onStage?: (stage: ProjectWizardStage) => void): Promise<void> {
  const project = await store.createProject(input, onStage)
  if (input.startReview) {
    const projectCard = store.board?.cards.find(card => card.projectId === project.id && card.type === 'project')
    openAgent(project.id, projectCard?.id, {
      ...(input.adapterType === undefined ? {} : { adapterType: input.adapterType }),
      ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
    })
  }
}

function focusWindow(kind: 'terminal' | 'agent', id: string): void {
  const windows = kind === 'terminal' ? terminalWindows : agentWindows
  windows.value = windows.value.map(item => item.id === id
    ? { ...item, minimized: false, layer: ++nextToolLayer }
    : item)
}

async function confirmProjectReview(options: AgentRunOptions): Promise<void> {
  const project = pendingProjectReview.value
  if (project === null) return
  await store.reviewProject(project.id, options)
  pendingProjectReview.value = null
  const projectCard = store.board?.cards.find(card => card.projectId === project.id && card.type === 'project')
  openAgent(project.id, projectCard?.id, options)
}

function toggleWindow(kind: 'terminal' | 'agent', id: string): void {
  if (kind === 'terminal') {
    const target = terminalWindows.value.find(item => item.id === id)
    if (target === undefined) return
    terminalWindows.value = target.minimized
      ? [...terminalWindows.value.filter(item => item.id !== id), { ...target, minimized: false }]
      : terminalWindows.value.map(item => item.id === id ? { ...item, minimized: true } : item)
  } else {
    const target = agentWindows.value.find(item => item.id === id)
    if (target === undefined) return
    agentWindows.value = target.minimized
      ? [...agentWindows.value.filter(item => item.id !== id), { ...target, minimized: false }]
      : agentWindows.value.map(item => item.id === id ? { ...item, minimized: true } : item)
  }
}

function updateAgentWindowProject(id: string, projectId: string): void {
  agentWindows.value = agentWindows.value.map(item => item.id === id
    ? { ...item, projectId }
    : item)
}

function updateTerminalWindowProject(id: string, projectId: string): void {
  terminalWindows.value = terminalWindows.value.map(item => item.id === id ? { ...item, projectId } : item)
}

function updateTerminalWindowSession(id: string, sessionId: string): void {
  terminalWindows.value = terminalWindows.value.map(item => item.id === id ? { ...item, sessionId } : item)
}

function openDocumentReview(reviewId?: string): void {
  initialDocumentReviewId.value = reviewId ?? null
  documentReviewOpen.value = true
  history.pushState({ zephyrPanel: 'review' }, '')
}

function closeDocumentReviewPanel(): void {
  documentReviewOpen.value = false
  if (isZephyrState()) { suppressPopCloseCount += 1; history.back() }
}

function openKnowledgePanel(): void {
  if (!store.currentProjectId) return
  knowledgeOpen.value = true
  history.pushState({ zephyrPanel: 'knowledge' }, '')
}

function closeKnowledgePanel(): void {
  knowledgeOpen.value = false
  if (isZephyrState()) { suppressPopCloseCount += 1; history.back() }
}

async function requestMove(cardId: string, target: ColumnKey, beforeCardId?: string): Promise<void> {
  const card = store.board?.cards.find(item => item.id === cardId)
  if (card === undefined) return
  if (card.columnKey === target) {
    await store.reorderCard(cardId, beforeCardId)
    return
  }
  if (target === 'dev') {
    // 首次工作树引导：未读过引导且卡片未关联分支时，先弹维度说明弹窗。
    if (card.gitBranch === null) {
      const settings = await api.settings().catch(() => null)
      if (settings !== null && !settings.gitGuideDismissed) {
        guidePending.value = { card, ...(beforeCardId === undefined ? {} : { beforeCardId }) }
        guideOpen.value = true
        return
      }
    }
    pendingDevelopmentMove.value = { card, ...(beforeCardId === undefined ? {} : { beforeCardId }) }
    return
  }
  await store.moveCard(cardId, target, { ...(beforeCardId === undefined ? {} : { beforeCardId }) })
}

async function confirmDevelopment(options: AgentRunOptions): Promise<void> {
  const pending = pendingDevelopmentMove.value
  pendingDevelopmentMove.value = null
  guideIsolation.value = undefined
  if (pending !== null) await store.moveCard(pending.card.id, 'dev', {
    ...options,
    ...(pending.beforeCardId === undefined ? {} : { beforeCardId: pending.beforeCardId }),
  })
}

// 引导弹窗已把维度与"不再弹出"写入全局设置；确认后进入授权浮窗。
// 选「不拆分」时授权浮窗默认落在「直接在当前目录」。
const guideIsolation = ref<'none' | 'worktree' | undefined>(undefined)

function onGuideConfirm(granularity: GitSplitGranularity | 'none'): void {
  guideOpen.value = false
  guideIsolation.value = granularity === 'none' ? 'none' : 'worktree'
  const pending = guidePending.value
  guidePending.value = null
  if (pending !== null) pendingDevelopmentMove.value = pending
}

function onGuideCancel(): void {
  guideOpen.value = false
  guidePending.value = null
}

// 卡片右键「使用现有工作树」：选择项目内已开启的工作树并加入当前卡片。
const attachWorktreeCard = ref<Card | null>(null)
const gitPanelProject = ref<Project | null>(null)

function openWorktreePicker(card: Card): void {
  attachWorktreeCard.value = card
}

async function onWorktreeAttached(): Promise<void> {
  attachWorktreeCard.value = null
  await refreshBoard()
  showToast('已加入工作树，下次执行将在其中进行')
}
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="topbar-brand" title="zephyr-kanban · 本地服务">
        <span class="brand-mark"><Wind :size="16" stroke-width="2" /></span>
        <strong>zephyr</strong>
      </div>

      <dl v-if="store.board" class="status-chips">
        <div class="status-chip" title="待开发卡片">
          <dt>待开发</dt>
          <dd>{{ readyCount }}</dd>
        </div>
        <button ref="queueButton" class="status-chip is-queue" type="button" title="查看执行队列" aria-label="查看执行队列" @click="toggleQueue">
          <dt><Activity :size="12" /> 执行中</dt>
          <dd>{{ queueRunningCount }}<em v-if="queuePendingCount > 0">+{{ queuePendingCount }}</em></dd>
        </button>
        <div class="status-chip" title="看板修订号">
          <dt>修订</dt>
          <dd>{{ store.board.revision }}</dd>
        </div>
      </dl>

      <div class="topbar-flex" />

      <div class="topbar-tools">
        <button class="tool-button" type="button" title="打开知识库" aria-label="知识库" :disabled="!store.currentProjectId" @click="openKnowledgePanel"><BookOpenText :size="16" /></button>
        <button class="tool-button" type="button" title="文档审阅" aria-label="文档审阅" @click="openDocumentReview()"><FileSearch :size="16" /></button>
        <button class="tool-button" type="button" title="卡片归档" aria-label="卡片归档" @click="archivedCardsOpen = true"><ArchiveRestore :size="16" /></button>
        <button class="tool-button" type="button" title="设置" aria-label="设置" @click="settingsOpen = true"><Settings :size="16" /></button>
      </div>

      <div class="topbar-actions">
        <button
          v-if="releaseCount > 0"
          class="icon-button release-action"
          type="button"
          :aria-label="`发布本批 ${releaseCount} 张卡片`"
          :title="`发布本批 ${releaseCount} 张卡片`"
          :disabled="projectActionBusy"
          @click="releaseWithVersion"
        >
          <Rocket :size="16" />
        </button>
        <button
          v-if="approvalBadgeCount > 0"
          class="notification-button"
          type="button"
          aria-label="打开通知"
          title="通知"
          @click="notificationsOpen = true"
        >
          <Bell :size="16" />
          <span>{{ approvalBadgeCount }}</span>
        </button>
        <button
          v-if="store.currentProjectId"
          type="button"
          class="icon-button refresh-action"
          aria-label="刷新看板"
          title="刷新看板"
          @click="refreshBoard"
        >
          <RefreshCw :size="16" />
        </button>
      </div>
    </header>

    <main class="workspace">
      <section v-if="store.error" class="error-banner" role="alert">
        {{ store.error }}
      </section>

      <section v-if="store.board && store.projects.length" class="board-stage">
        <div class="board-scroll">
          <nav class="mobile-column-tabs" aria-label="看板列">
            <button
              v-for="column in store.board.columns"
              :key="column.id"
              type="button"
              :class="{ active: mobileColumn === column.key }"
              @click="mobileColumn = column.key"
            >
              {{ column.name }}
              <span>{{ cardsByColumn.get(column.key)?.length ?? 0 }}</span>
            </button>
          </nav>
          <div class="board-grid" @touchstart="handleSwipeStart" @touchend="handleSwipeEnd">
            <BoardColumn
              v-for="column in store.board.columns"
              :key="column.id"
              :column="column"
              :cards="cardsByColumn.get(column.key) ?? []"
              :moving-cards="store.movingCards"
              :can-move="store.canMove"
              :all-columns="store.board.columns"
              :projects="store.projects"
              :mobile-active="mobileColumn === column.key"
              :card-activity="store.board.cardActivity"
              :active-project-id="store.currentProjectId"
              @move="requestMove"
              @open="(card, anchor, force) => openCard(card, anchor, force)"
              @open-session="openCardSession"
              @open-tool="openProjectTool"
              @archive="archiveCard"
              @project-action="handleProjectAction"
              @add-project="createProjectOpen = true"
              @quick-add="quickAddCard"
              @add-requirement="openRequirementAgent"
              @attach-worktree="openWorktreePicker"
            />
          </div>
        </div>
      </section>

      <section v-else-if="store.error && !store.loading" class="fatal-state">
        <p>{{ store.error }}</p>
        <button class="button button-primary" type="button" @click="store.initialize">重试</button>
      </section>

      <section v-else-if="!store.loading" class="empty-workspace">
        <span class="empty-mark"><Wind :size="28" /></span>
        <p class="eyebrow">NO PROJECT REGISTERED</p>
        <h1>zephyr-kanban</h1>
        <button class="button button-primary" type="button" @click="createProjectOpen = true"><FolderPlus :size="16" /> 添加项目</button>
      </section>

      <section v-else class="loading-state" aria-live="polite">
        <RefreshCw :size="20" class="spin" />
        正在读取工作流
      </section>
    </main>
    <footer v-if="store.projects.length" class="tools-dock" aria-label="执行工作区">
      <div class="dock-launcher">
        <button class="dock-launch" type="button" title="在当前项目新建终端" @click="requestToolLaunch('terminal', store.currentProjectId)"><TerminalSquare :size="15" /><span>新终端</span></button>
        <button class="dock-launch" type="button" title="在当前项目新建 Agent GUI" @click="requestToolLaunch('agent', store.currentProjectId)"><Bot :size="15" /><span>新 Agent GUI</span></button>
      </div>
      <div class="dock-flex" />
      <nav class="window-pills" aria-label="已打开的执行窗口">
        <button
          v-for="(window, index) in terminalWindows"
          :key="window.id"
          type="button"
          :class="{ minimized: window.minimized }"
          :title="`恢复终端：${store.projects.find(item => item.id === window.projectId)?.name ?? ''}`"
          @click="focusWindow('terminal', window.id)"
        ><TerminalSquare :size="13" />T{{ index + 1 }}</button>
        <button
          v-for="(window, index) in agentWindows"
          :key="window.id"
          type="button"
          :class="{ minimized: window.minimized }"
          :title="`恢复 Agent GUI：${store.projects.find(item => item.id === window.projectId)?.name ?? ''}`"
          @click="focusWindow('agent', window.id)"
        ><Bot :size="13" />A{{ index + 1 }}</button>
      </nav>
    </footer>
    <footer v-if="store.projects.length" class="mobile-tool-sheet" :class="{ 'sheet-open': mobileDockOpen }" aria-label="执行工作区">
      <nav class="sheet-sessions" aria-label="已打开的执行窗口">
        <button
          v-for="(window, index) in terminalWindows"
          :key="window.id"
          type="button"
          :class="{ minimized: window.minimized }"
          @click="focusWindow('terminal', window.id)"
        ><TerminalSquare :size="14" /><span>{{ store.projects.find(item => item.id === window.projectId)?.name }} · T{{ index + 1 }}</span></button>
        <button
          v-for="(window, index) in agentWindows"
          :key="window.id"
          type="button"
          :class="{ minimized: window.minimized }"
          @click="focusWindow('agent', window.id)"
        ><Bot :size="14" /><span>{{ store.projects.find(item => item.id === window.projectId)?.name }} · A{{ index + 1 }}</span></button>
        <button type="button" @click="openTerminal(store.currentProjectId)"><TerminalSquare :size="14" /><span>新终端</span></button>
        <button type="button" @click="openAgent(store.currentProjectId)"><Bot :size="14" /><span>新 Agent GUI</span></button>
      </nav>
    </footer>
    <button
      v-if="store.projects.length"
      class="dock-fab"
      :class="{ active: mobileDockOpen }"
      type="button"
      aria-label="打开执行工具栏"
      title="执行工具"
      @click="mobileDockOpen = !mobileDockOpen"
    ><Command :size="19" /></button>
    <div v-if="toastMessage" class="toast-chip" role="status">{{ toastMessage }}</div>
    <!-- 项目接入向导的常驻挂载点：入口在项目列「添加项目」卡片与空态页。 -->
    <CreateProjectDialog v-model:open="createProjectOpen" :create-project="createProject" hide-trigger />
    <div
      v-if="queueOpen"
      class="queue-popover"
      :style="{ top: `${queueStyle.top}px`, left: `${queueStyle.left}px` }"
      @pointerdown.stop
    >
      <header>
        <strong>执行队列</strong>
        <button type="button" aria-label="关闭执行队列" title="关闭" @click="queueOpen = false"><X :size="15" /></button>
      </header>
      <ol v-if="queueRunning.length">
        <li class="queue-group-title">运行中 · {{ queueRunning.length }}</li>
        <li v-for="item in queueRunning" :key="item.card.id" :data-state="item.state">
          <button class="queue-open" type="button" :title="`打开「${item.card.title}」`" @click="openFromQueue(item.card)">
            <span class="queue-pos">执行中</span>
            <span class="queue-name">{{ item.projectName }} · {{ item.card.title }}</span>
          </button>
        </li>
      </ol>
      <ol v-if="queueQueued.length">
        <li class="queue-group-title">排队中 · {{ queueQueued.length }}</li>
        <li v-for="item in queueQueued" :key="item.card.id" :data-state="item.state">
          <button class="queue-open" type="button" :title="`打开「${item.card.title}」`" @click="openFromQueue(item.card)">
            <span class="queue-pos">#{{ item.position ?? '-' }}</span>
            <span class="queue-name">{{ item.projectName }} · {{ item.card.title }}</span>
          </button>
          <button
            class="queue-cancel"
            type="button"
            :disabled="queueBusyId === item.card.id"
            @click="cancelQueued(item.card.id)"
          >取消</button>
        </li>
      </ol>
      <p v-if="!queueItems.length" class="queue-empty">当前没有执行中或排队的任务</p>
    </div>
    <CardDetailPanel
      v-for="(layer, index) in cardLayers"
      :key="`${layer.card.id}:${index}`"
      :card="layer.card"
      :anchor="layer.anchor"
      :layer-index="index"
      v-bind="layer.side === undefined ? {} : { preferredSide: layer.side }"
      :project-name="store.projects.find(project => project.id === layer.card.projectId)?.name ?? '未知项目'"
      :projects="store.projects"
      :current-project-id="store.currentProjectId"
      @close="closeCardLayer(index)"
      @set-active="projectSetActive"
      @changed="refreshBoard"
      @open-subtask="(card, anchor, side) => openSubtask(card, anchor, side, index)"
      @open-document="openDocumentReview"
      @move="(cardId, target) => { closeAllCardLayers(); requestMove(cardId, target) }"
    />
    <KnowledgePanel
      v-if="knowledgeOpen && store.currentProjectId"
      :project-id="store.currentProjectId"
      :card-id="store.board?.cards.find(card => card.projectId === store.currentProjectId && card.type === 'project')?.id ?? null"
      @close="closeKnowledgePanel"
    />
    <TerminalPanel
      v-for="(window, index) in terminalWindows"
      :key="window.id"
      :projects="store.projects"
      :initial-project-id="window.projectId"
      :session-id="window.sessionId"
      :window-index="index"
      :layer="window.layer"
      :minimized="window.minimized"
      @close="terminalWindows = terminalWindows.filter(item => item.id !== window.id)"
      @minimize="toggleWindow('terminal', window.id)"
      @focus="focusWindow('terminal', window.id)"
      @project-change="updateTerminalWindowProject(window.id, $event)"
      @session="updateTerminalWindowSession(window.id, $event)"
    />
    <AgentConsolePanel
      v-for="(window, index) in agentWindows"
      :key="window.id"
      :projects="store.projects"
      :initial-project-id="window.projectId"
      :cards="store.board?.cards ?? []"
      :window-index="index"
      :layer="window.layer"
      :initial-card-id="window.initialCardId"
      :initial-adapter-type="window.initialAdapterType"
      :initial-permission-mode="window.initialPermissionMode"
      :minimized="window.minimized"
      @close="agentWindows = agentWindows.filter(item => item.id !== window.id)"
      @minimize="toggleWindow('agent', window.id)"
      @focus="focusWindow('agent', window.id)"
      @project-change="updateAgentWindowProject(window.id, $event)"
      @changed="refreshBoard"
    />
    <DocumentReviewPanel
      v-if="documentReviewOpen"
      :projects="store.projects"
      :current-project-id="store.currentProjectId"
      :initial-review-id="initialDocumentReviewId"
      @close="closeDocumentReviewPanel"
      @changed="refreshBoard"
    />
    <NotificationPanel
      v-if="notificationsOpen"
      :memos="memoNotifications"
      @close="notificationsOpen = false"
      @open="openNotification"
      @changed="refreshBoard"
    />
    <ArchivedCardsPanel
      v-if="archivedCardsOpen"
      :projects="store.projects"
      :current-project-id="store.currentProjectId"
      @close="archivedCardsOpen = false"
      @changed="refreshBoard"
    />
    <SettingsDialog
      v-if="settingsOpen"
      @close="settingsOpen = false"
    />
    <WorktreeGuideDialog
      v-if="guideOpen"
      @confirm="onGuideConfirm"
      @cancel="onGuideCancel"
    />
    <ProjectGitDialog
      v-if="gitPanelProject"
      :project="gitPanelProject"
      @close="gitPanelProject = null"
      @changed="refreshBoard"
    />
    <WorktreePickerDialog
      v-if="attachWorktreeCard"
      :card="attachWorktreeCard"
      :project-id="attachWorktreeCard.projectId"
      :project-name="store.projects.find(project => project.id === attachWorktreeCard?.projectId)?.name ?? '当前项目'"
      @close="attachWorktreeCard = null"
      @attached="onWorktreeAttached"
    />
    <ExecutionLaunchDialog
      v-if="pendingDevelopmentMove && pendingDevelopmentProject"
      :card="pendingDevelopmentMove.card"
      :project="pendingDevelopmentProject"
      :initial-isolation="guideIsolation"
      @cancel="pendingDevelopmentMove = null"
      @confirm="confirmDevelopment"
    />
    <ProjectReviewDialog
      v-if="pendingProjectReview"
      :project="pendingProjectReview"
      :start-review="confirmProjectReview"
      @cancel="pendingProjectReview = null"
    />
    <ToolLaunchDialog
      v-if="pendingToolLaunch"
      :kind="pendingToolLaunch"
      :projects="store.projects"
      :initial-project-id="toolProjectId || store.currentProjectId"
      @cancel="pendingToolLaunch = null"
      @launch="confirmToolLaunch"
    />
  </div>
</template>

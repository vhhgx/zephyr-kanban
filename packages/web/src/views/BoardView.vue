<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Activity,
  ChartNoAxesCombined,
  ArchiveRestore,
  Bell,
  SlidersHorizontal,
  GitBranch,
  Bot,
  BookOpenText,
  Command,
  MessageCircleQuestion,
  MoreHorizontal,
  RefreshCw,
  Rocket,
  FileSearch,
  Settings,
  Sparkles,
  StickyNote,
  TerminalSquare,
  Wind,
  X,
} from '@lucide/vue'
import type { AgentRunOptions, ReviewFixRequest, Card, ColumnKey, Project, ProjectReviewScope } from '@zephyr-kanban/core'
import { latestVersion, type VersionCardHint } from '@zephyr-kanban/core/domain/version'
import BaseDialog from '../components/BaseDialog.vue'
import ChooseProject from '../components/board/ChooseProject.vue'
import IntakeDialog from '../components/board/IntakeDialog.vue'
import { uuid } from '../uuid.ts'
import { reviewFixRestriction, cardRepository, columnsForMode, inMode, moduleFilters, type ProjectAction } from '../components/board/presentation.ts'
import { useProjectActions, type ProjectPanel } from '../components/board/useProjectActions.ts'
import { useBoardStore } from '../stores/board.ts'
import { MOBILE_COLUMN_KEY, useUiStore } from '../stores/ui.ts'
import { useLauncherStore } from '../stores/launcher.ts'
import type { GitFocus } from '../components/git/useGitManager.ts'
import {
  TOOL_SHEET_MAX_WIDTH,
  TOOL_TILE_BOTTOM,
  TOOL_TILE_GAP,
  TOOL_TILE_MARGIN,
  clampToolWindowSize,
  useWindowsStore,
  type ToolWindowKind,
} from '../stores/windows.ts'
import { useOverlayStack, type CardLayer } from '../use-overlay-stack.ts'
import BoardPreferences from '../components/board/BoardPreferences.vue'
import ReviewRecheckDialog from '../components/board/ReviewRecheckDialog.vue'
import ProjectPeek from '../components/board/ProjectPeek.vue'
import BoardColumn from '../components/board/BoardColumn.vue'
import CreateVersionDialog from '../components/board/CreateVersionDialog.vue'
import DirectoryPickerDialog from '../components/DirectoryPickerDialog.vue'
import CreateProjectDialog, { type ProjectWizardStage } from '../components/CreateProjectDialog.vue'
import CardDetailPanel from '../components/CardDetailPanel.vue'
import KnowledgePanel from '../components/KnowledgePanel.vue'
import RenameWindowDialog from '../components/RenameWindowDialog.vue'
import TerminalPanel from '../components/TerminalPanel.vue'
import AgentConsolePanel from '../components/AgentConsolePanel.vue'
import NotificationPanel from '../components/NotificationPanel.vue'
import DocumentReviewPanel from '../components/DocumentReviewPanel.vue'
import ExecutionLaunchDialog from '../components/ExecutionLaunchDialog.vue'
import WorktreePickerDialog from '../components/WorktreePickerDialog.vue'
const ProjectGitDialog = defineAsyncComponent(() => import('../components/ProjectGitDialog.vue'))
const ProjectOverview = defineAsyncComponent(() => import('../components/overview/ProjectOverview.vue'))
const ProjectLauncher = defineAsyncComponent(() => import('../components/overview/ProjectLauncher.vue'))
import ProjectReviewDialog from '../components/ProjectReviewDialog.vue'
import ArchivedCardsPanel from '../components/ArchivedCardsPanel.vue'
import { collaboration, needsCardAction } from '../collaboration.ts'
const SystemDialog = defineAsyncComponent(() => import('../components/SystemDialog.vue'))
import CollaborationDialog from '../components/CollaborationDialog.vue'
import SettingsDialog from '../components/SettingsDialog.vue'
import GlobalAgentDrawer from '../components/GlobalAgentDrawer.vue'
import { layoutKey, type MemoLayout } from '../components/memos/useMemos.ts'
import ToolLaunchDialog, { type ToolLaunchInput } from '../components/ToolLaunchDialog.vue'
import AppSelect, { type AppSelectOption } from '../components/AppSelect.vue'
import { api } from '../api/client.ts'
import { boardAnalysisOptions, loadRuntime } from '../runtime-cache.ts'
import { showToast, toastState } from '../toast.ts'

const store = useBoardStore()
const ui = useUiStore()
const windowsStore = useWindowsStore()
const route = useRoute()
const router = useRouter()
const MemoWorkspace = defineAsyncComponent(() => import('../components/memos/MemoWorkspace.vue'))
const memoOpen = computed(() => route.path === '/memos')
const memoLayout = computed<MemoLayout>(() => {
  const layout = route.query.layout
  return layout === 'quick' || layout === 'side' ? layout : 'page'
})
const overview = ref(route.query.view === 'overview')
const overviewProject = ref<string>()
const overviewTrees = ref(false)
const gitFocus = shallowRef<GitFocus>()
const launcher = useLauncherStore()
watch(() => overview.value || !!launcher.target || launcher.trialViews > 0, (visible, _, cleanup) => {
  if (!visible) return
  if (!overview.value) void launcher.refresh()
  const id = setInterval(() => { if (!document.hidden) void launcher.refresh() }, 3000)
  cleanup(() => clearInterval(id))
}, { immediate: true })
function showOverview(projectId?: string, trees = false) {
  dismissPreview()
  queueOpen.value = false
  overviewProject.value = projectId
  overviewTrees.value = trees
  overview.value = true
  overlays.openPanel('overview')
}
function closeOverview() {
  overview.value = false
  if (route.query.view === 'overview') void router.replace({ query: { ...route.query, view: undefined } })
  else overlays.closePanel()
}
function overviewGit(id: string, repoId: string, focus?: GitFocus) {
  gitFocus.value = focus
  handleProjectAction('git', id, undefined, repoId)
}
async function overviewCard(id: string) {
  try {
    const card = (await api.card(id)).card
    if (overview.value) overlays.openLayer({ card, anchor: null })
  } catch (e) { showToast(e instanceof Error ? e.message : '卡片已变化，请刷新', 'error') }
}
function overviewTerminal(projectId: string, cwd: string) {
  if (overview.value) closeOverview()
  openTerminal(projectId, cwd)
}
// 浮层栈：详情层 + 知识库 / 文档审阅的「系统返回 = 关浮层」手势。
const overlays = useOverlayStack({
  panels: [
    { isOpen: () => ui.knowledgeOpen, close: () => { ui.knowledgeOpen = false } },
    { isOpen: () => ui.documentReviewOpen, close: () => { ui.documentReviewOpen = false } },
    { isOpen: () => overview.value, close: () => { overview.value = false } },
  ],
})
// 模板里的 v-for 需要顶层 ref 绑定才会自动解包（overlays.layers 是嵌套在对象里的 ref）。
// 悬浮不写入浏览历史。固定时沿用同一组件和卡片 key，保留滚动位置及已加载的仓库。
const preview = shallowRef<CardLayer | null>(null)
const cardLayers = computed(() => preview.value ? [preview.value] : overlays.layers.value)
let previewTimer: ReturnType<typeof setTimeout> | undefined
function stayPreview() { clearTimeout(previewTimer) }
function dismissPreview() {
  stayPreview()
  preview.value = null
}
function leavePreview() {
  stayPreview()
  if (preview.value) previewTimer = setTimeout(dismissPreview, 200)
}
function previewProject(card: Card, anchor: HTMLElement, pin: boolean) {
  if (pin) return openCard(card, anchor)
  stayPreview()
  if (overlays.layers.value.length || preview.value?.card.id === card.id) return
  preview.value = null
  previewTimer = setTimeout(() => {
    if (anchor.isConnected && !overlays.layers.value.length && !document.querySelector('.dialog-positioner, .card-context-menu')) {
      preview.value = { card, anchor }
    }
  }, 350)
}
function pinPreview() {
  if (preview.value) openCard(preview.value.card, preview.value.anchor)
}
onBeforeUnmount(dismissPreview)
watch(() => ui.boardMode, dismissPreview)

let refreshTimer: ReturnType<typeof setInterval> | undefined

// —— 浮动工具窗平铺行 ——
// 行自右向左排列：右锚 24px、窗间 16px、底边距视口 60px（坞高 44 + 余量），窗口浮在坞上方。
// 「显示次序」直接复用 layer：allocateLayer 单调递增，open / focus 都会抬层，最小化与恢复
// 不改层号（既有测试语义），因此层号越高 = 越近显示；行满时按层号从低到高退回坞里。
const toolViewport = ref({
  width: typeof window === 'undefined' ? 1440 : window.innerWidth,
  height: typeof window === 'undefined' ? 900 : window.innerHeight,
})

function syncToolViewport(): void {
  toolViewport.value = { width: window.innerWidth, height: window.innerHeight }
}

interface ToolEntry {
  readonly kind: ToolWindowKind
  readonly id: string
  readonly layer: number
  readonly minimized: boolean
  readonly width: number
  readonly height: number
}

interface ToolTile extends ToolEntry {
  /** CSS right：窗口右边线到视口右边线的距离（右锚，行内自右向左累加）。 */
  readonly right: number
  readonly bottom: number
}

function toolWindowKey(entry: { kind: ToolWindowKind; id: string }): string {
  return `${entry.kind}:${entry.id}`
}

const toolEntries = computed<readonly ToolEntry[]>(() => {
  const { width: viewportWidth, height: viewportHeight } = toolViewport.value
  const entries: ToolEntry[] = []
  windowsStore.terminalWindows.forEach(item => {
    entries.push({
      kind: 'terminal', id: item.id, layer: item.layer, minimized: item.minimized,
      ...clampToolWindowSize('terminal', item, viewportWidth, viewportHeight),
    })
  })
  windowsStore.agentWindows.forEach(item => {
    entries.push({
      kind: 'agent', id: item.id, layer: item.layer, minimized: item.minimized,
      ...clampToolWindowSize('agent', item, viewportWidth, viewportHeight),
    })
  })
  return entries
})

/**
 * 平铺结果：tiles = 行内几何（仅平铺态下发，移动端整屏抽屉不给内联尺寸），
 * overflow = 挤不上墙的窗口 —— 它们由下面的 watch 自动收回坞里（进程 / 会话继续存活）。
 */
const toolLayout = computed<{ tiles: readonly ToolTile[]; overflow: readonly ToolEntry[] }>(() => {
  const { width: viewportWidth } = toolViewport.value
  const entries = toolEntries.value
  const recentlyShown = entries.filter(entry => !entry.minimized).sort((a, b) => b.layer - a.layer)
  const placed: ToolEntry[] = []
  const tiles: ToolTile[] = []
  if (viewportWidth <= TOOL_SHEET_MAX_WIDTH) {
    // 移动端只留一个窗口，铺满整屏（尺寸交给移动端样式表）。
    const latest = recentlyShown[0]
    if (latest !== undefined) placed.push(latest)
  } else {
    // 按「最近显示优先」收窗，放不下就停下（等价于 N = max(1, floor((vw − 48 + 16) / (w + 16)))）。
    let cursor = viewportWidth - TOOL_TILE_MARGIN
    for (const entry of recentlyShown) {
      if (entry.width > cursor - TOOL_TILE_MARGIN) break
      placed.push(entry)
      cursor -= entry.width + TOOL_TILE_GAP
    }
    // 行内几何按注册顺序铺（终端在前 → 终端在最右），自右向左累加 right。
    const placedKeys = new Set(placed.map(toolWindowKey))
    let right = TOOL_TILE_MARGIN
    for (const entry of entries) {
      if (!placedKeys.has(toolWindowKey(entry))) continue
      tiles.push({ ...entry, right, bottom: TOOL_TILE_BOTTOM })
      right += entry.width + TOOL_TILE_GAP
    }
  }
  const placedKeys = new Set(placed.map(toolWindowKey))
  return { tiles, overflow: recentlyShown.filter(entry => !placedKeys.has(toolWindowKey(entry))) }
})

const toolTileByKey = computed(() => new Map(toolLayout.value.tiles.map(tile => [toolWindowKey(tile), tile])))

function tileOf(kind: ToolWindowKind, id: string): ToolTile | null {
  return toolTileByKey.value.get(`${kind}:${id}`) ?? null
}

// 终端 / Agent 两个面板的视图模型：把注册表条目与行内几何合成一份，模板只读这里。
function namedWindows<T extends { id: string; projectId: string; customName?: string; sessionTitle?: string }>(
  kind: ToolWindowKind, windows: readonly T[],
) {
  const counts = new Map<string, number>()
  return windows.map((item, index) => {
    const projectName = store.projects.find(project => project.id === item.projectId)?.name
    const defaultName = item.sessionTitle || projectName || (kind === 'agent' ? 'Agent' : '终端')
    const name = item.customName || defaultName
    const count = (counts.get(name) ?? 0) + 1
    counts.set(name, count)
    return {
      ...item, index, kind, defaultName, projectName,
      label: count === 1 ? name : name + ' · ' + count,
      tile: tileOf(kind, item.id),
    }
  })
}
const terminalWindowViews = computed(() => namedWindows('terminal', windowsStore.terminalWindows))
const agentWindowViews = computed(() => namedWindows('agent', windowsStore.agentWindows))
const dockWindows = computed(() => [...terminalWindowViews.value, ...agentWindowViews.value])
const renameId = ref('')
const renameTarget = computed(() => dockWindows.value.find(item => item.id === renameId.value))
function saveWindowName(name: string) {
  const target = renameTarget.value
  if (target) windowsStore.rename(target.kind, target.id, name)
  renameId.value = ''
}

// 平铺行满了：把最早上墙的窗口自动收回坞里，只动 minimized，PTY / Agent 会话不受影响。
const toolOverflowKeys = computed(() => toolLayout.value.overflow.map(toolWindowKey).join(','))
watch(toolOverflowKeys, keys => {
  if (keys === '') return
  for (const key of keys.split(',')) {
    const separator = key.indexOf(':')
    windowsStore.minimize(key.slice(0, separator) as ToolWindowKind, key.slice(separator + 1))
  }
})

/** 边缘拖拽结束：按当前视口收敛后写回注册表（尺寸跨刷新保留）。 */
function resizeToolWindow(kind: ToolWindowKind, id: string, size: { width: number; height: number }): void {
  windowsStore.setSize(kind, id, clampToolWindowSize(kind, size, toolViewport.value.width, toolViewport.value.height))
}

const filterProjectId = ref('')
const work = computed(() => ui.boardMode === 'work')
const boardColumns = computed(() => columnsForMode(store.board?.columns ?? [], ui.boardMode))
const intakeOpen = ref(false)
const panelProjectId = ref<string | null>(null)
const directoryProject = ref<Project | null>(null)
const { pending, choices, labels, target: settingsTarget, choose, select, launch } = useProjectActions(openProjectPanel)
const filterOpen = ref(false)
const moduleFilter = ref('')
const moduleOptions = computed(() => {
  const values = new Map<string, string>()
  const names = new Map(store.projects.map(p => [p.id, p.name]))
  for (const card of store.board?.cards ?? []) {
    if (!card.projectId || (filterProjectId.value && card.projectId !== filterProjectId.value)) continue
    const name = filterProjectId.value || names.size < 2 ? undefined : names.get(card.projectId)
    for (const option of moduleFilters(card, name)) values.set(option.value, option.label)
  }
  const entries = [...values].map(([value, label]) => ({ value, label }))
  entries.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
  return [{ value: '', label: '全部模块' }, ...entries]
})
watch(moduleOptions,options=>{ if(!options.some(o=>o.value===moduleFilter.value)) moduleFilter.value='' })
const projectFilterOptions = computed<readonly AppSelectOption[]>(() => [
  { value: '', label: '全部项目' },
  { value: 'unassigned', label: '未分配' },
  ...store.projects.map(project => ({ value: project.id, label: project.name })),
])
watch(() => store.projects, projects => {
  if (filterProjectId.value && filterProjectId.value !== 'unassigned' && !projects.some(project => project.id === filterProjectId.value)) {
    filterProjectId.value = ''
  }
})

const cardsByColumn = computed(() => {
  const groups = new Map<ColumnKey, Card[]>()
  const selectedProject = filterProjectId.value
  for (const card of store.board?.cards ?? []) {
    // 已归入版本容器的卡片只在容器内展示：列里再摆一份会让人误以为可以单独流转，
    // 且与容器里的成员清单重复。待发布列与已上线列同样处理（发布后成员随容器进已上线）。
    if ((card.columnKey === 'release' || card.columnKey === 'done') && card.versionCardId !== null) continue
    // 按项目筛选时保留项目列全量卡片，其余工作列仅展示所选项目卡片。
    if (!inMode(card, ui.boardMode)) continue
    if (selectedProject !== '' && card.columnKey !== 'project' && (card.projectId ?? 'unassigned') !== selectedProject) continue
    if (card.columnKey !== 'project' && moduleFilter.value &&
      !moduleFilters(card).some(option => option.value === moduleFilter.value)) continue
    const cards = groups.get(card.columnKey) ?? []
    cards.push(card)
    groups.set(card.columnKey, cards)
  }
  return groups
})

const activeCount = computed(() => cardsByColumn.value.get('dev')?.length ?? 0)
const readyCount = computed(() => cardsByColumn.value.get('ready')?.length ?? 0)
const pendingAnswers = computed(() => store.board?.pendingAnswers ??
  store.board?.cards.filter(card => card.phase === 'awaiting_answer' && card.mode !== 'work' && card.type !== 'integration') ?? [])
const pendingPlans = computed(() => store.board?.pendingPlans ??
  store.board?.cards.flatMap(c => [c, ...c.reviewFix?.members ?? []]).filter(c => c.phase === 'awaiting_approval') ?? [])
const approvalCount = computed(() => pendingPlans.value.length + (store.board?.cards.filter(card => card.mode !== 'work' && !needsCardAction(card.phase) && (card.columnKey === 'review'
  || (card.type === 'acceptance' && card.columnKey === 'test' && !card.inactiveAcceptance))).length ?? 0))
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
const memoNotifications = computed(() => (store.board?.recentMemos ?? []).filter(note => !seenMemos.value.has(note.id)))
const notificationCount = computed(() => approvalCount.value + pendingAnswers.value.length + memoNotifications.value.length)
// 「发布本批」只统计「不属于版本容器、且自身不是容器」的待发布卡：后端
// releaseProject 用同一口径过滤，已归入的与容器卡一律由版本卡的发布按钮处理。
const releaseCount = computed(() => store.board?.cards.filter(card => (
  card.mode !== 'work' && card.columnKey === 'release' && card.versionCardId === null && card.type !== 'version'
)).length ?? 0)
const pendingDevelopmentProject = computed(() => {
  const card = ui.pendingDevelopmentMove?.card
  return card ? cardRepository(store.projects, card) : null
})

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
const queuePopoverEl = ref<HTMLElement | null>(null)
const queueStyle = ref({ top: 0, left: 0 })
const queueItems = computed<readonly QueueItem[]>(() => {
  const activity = store.board?.cardActivity ?? {}
  const items: QueueItem[] = []
  for (const card of store.board?.cards.flatMap(c => [c, ...c.reviewFix?.members ?? []]) ?? []) {
    const entry = activity[card.id]
    if (entry === undefined || card.mode === 'work') continue
    const projectName = store.projects.find(project => project.id === card.projectId)?.name ?? '未分配'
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

function positionQueue(): void {
  const rect = queueButton.value?.getBoundingClientRect()
  if (rect === undefined) return
  const popoverHeight = queuePopoverEl.value?.getBoundingClientRect().height ?? 320
  const belowTop = rect.bottom + 8
  const fitsBelow = belowTop + popoverHeight <= window.innerHeight - 12
  const top = fitsBelow
    ? belowTop
    : Math.max(12, rect.top - popoverHeight - 8)
  queueStyle.value = {
    top: Math.round(top),
    left: Math.round(Math.max(12, Math.min(rect.right - 320, window.innerWidth - 332))),
  }
}

async function toggleQueue(): Promise<void> {
  queueOpen.value = !queueOpen.value
  if (!queueOpen.value) return
  await nextTick()
  positionQueue()
}

function handleQueueResize(): void {
  if (queueOpen.value) positionQueue()
}

function handleQueueKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && queueOpen.value) queueOpen.value = false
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

watch(() => ui.boardMode, () => {
  moduleFilter.value = ''
  focusColumn('backlog')
}, { flush: 'sync' })

function focusColumn(column: ColumnKey) {
  ui.mobileColumn = column
  void nextTick(() => document.querySelector<HTMLElement>('.board-column[data-column="' + column + '"]')
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }))
}

function filterProject(id: string, column?: ColumnKey) {
  filterProjectId.value = id
  moduleFilter.value = ''
  if (column) focusColumn(column)
}

// 移动端在卡片区域左右滑动切换列；竖向滑动与点按不受影响。
let swipeStart: { x: number; y: number } | null = null

/** 看板横向滚动：按住 Shift + 滚轮（或触控板横向滑动）时直接驱动外层 .board-scroll 左右滚动，不被列内纵向滚动拦截。 */
function onBoardWheel(event: WheelEvent): void {
  const container = event.currentTarget as HTMLElement | null
  if (container === null) return
  if (event.shiftKey) {
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    if (delta !== 0) {
      container.scrollLeft += delta
      event.preventDefault()
    }
    return
  }
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && event.deltaX !== 0) {
    container.scrollLeft += event.deltaX
    event.preventDefault()
  }
}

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
  const columns = boardColumns.value
  const index = columns.findIndex(column => column.key === ui.mobileColumn)
  const next = columns[deltaX < 0 ? index + 1 : index - 1]
  if (next !== undefined) ui.mobileColumn = next.key
}

function handleGlobalAgentShortcut(event: KeyboardEvent): void {
  if (overview.value || memoOpen.value) return
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    ui.globalAgentOpen = !ui.globalAgentOpen
  }
}

onMounted(async () => {
  await store.initialize()
  syncToolViewport()
  window.addEventListener('resize', syncToolViewport)
  // 移动端列 tab 选中状态跨刷新保留。
  const savedColumn = localStorage.getItem(MOBILE_COLUMN_KEY)
  if (savedColumn !== null && store.board?.columns.some(column => column.key === savedColumn)) {
    ui.mobileColumn = savedColumn as ColumnKey
  }
  // 复制链接打开：?card=<id> 直接弹出对应卡片浮窗，随后清掉 query。
  const requestedCardId = route.query.card
  if (typeof requestedCardId === 'string' && requestedCardId !== '') {
    const target = store.board?.cards.find(card => card.id === requestedCardId)
      ?? store.board?.cards.flatMap(card => card.reviewFix?.members ?? []).find(card => card.id === requestedCardId)
    if (target !== undefined) {
      revealCard(target)
      await nextTick()
      openCard(target)
      void router.replace({ query: {} })
    } else {
      // 保留原备忘卡的分享链接，包括迁移前已经归档的条目。
      const old = await api.card(requestedCardId).catch(() => null)
      if (old?.card.type === 'memo') void router.replace({ path: '/memos', query: { memo: requestedCardId } })
      else void router.replace({ query: {} })
    }
  }
  windowsStore.restoreSavedTerminalWindows(store.projects.map(project => project.id))
  refreshTimer = setInterval(() => {
    if (document.visibilityState === 'visible') void store.refresh()
  }, 2_000)
  document.addEventListener('pointerdown', handleQueueOutside)
  window.addEventListener('resize', handleQueueResize)
  window.addEventListener('keydown', handleQueueKeydown)
  window.addEventListener('keydown', handleGlobalAgentShortcut)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', syncToolViewport)
  window.removeEventListener('resize', handleQueueResize)
  window.removeEventListener('keydown', handleQueueKeydown)
  window.removeEventListener('keydown', handleGlobalAgentShortcut)
  if (refreshTimer !== undefined) clearInterval(refreshTimer)
  document.removeEventListener('pointerdown', handleQueueOutside)
})

// 全局 toast 已提升到 ../toast.ts，供所有浮窗与抽屉共用（不占局部 DOM）。

async function refreshBoard(): Promise<void> {
  await store.refresh()
}

async function openNotification(card: Card): Promise<void> {
  ui.notificationView = null
  openCard(card)
}

function openMemo(id?: string) {
  dismissPreview()
  queueOpen.value = false
  ui.notificationView = null
  ui.globalAgentOpen = false
  let layout = 'side'
  try { layout = localStorage.getItem(layoutKey) || layout } catch { /* 隐私模式 */ }
  void router.push({ path: '/memos', query: { layout, memo: id }, state: { fromBoard: true } })
}
function navigateMemo(layout: MemoLayout, id?: string) {
  try { localStorage.setItem(layoutKey, layout) } catch { /* 隐私模式 */ }
  void router.replace({ path: '/memos', query: { layout, memo: id } })
}
function closeMemo() {
  if (window.history.state?.fromBoard) router.back()
  else void router.replace('/')
}
async function openConvertedCard(id: string) {
  try {
    const card = (await api.card(id)).card
    await router.replace('/')
    if (memoOpen.value) return
    await store.refresh()
    revealCard(card)
    await nextTick()
    openCard(card)
  } catch (cause) { showToast(cause instanceof Error ? cause.message : '无法打开关联卡片', 'error') }
}

// 统一点击语义：任何卡片（含项目卡）点击都开详情/概览浮窗。
// 多项目并行运行，不存在「正在操作的项目」——切换归属的动作全部从点击路径移除。
function openCard(card: Card, anchor: HTMLElement | null = null, forceOverview = false): void {
  dismissPreview()
  if (card.type === 'memo') return openMemo(card.id)
  if (card.type !== 'project') ui.boardMode = card.mode ?? 'development'
  overlays.openLayer({ card, anchor })
}

// 供工作树管理等面板按 id 打开卡片（并行运行，无需也不切换项目）。
async function openCardById(cardId: string): Promise<void> {
  const cached = store.board?.cards.find(item => item.id === cardId)
  const card = cached ?? (await api.card(cardId)).card
  openCard(card, null)
}

async function openChatCard(cardId: string): Promise<void> {
  try {
    await openCardById(cardId)
    ui.globalAgentOpen = false
  } catch {
    showToast('未能打开关联卡片，请刷新后重试')
  }
}

function openCardSession(card: Card): void {
  if (!card.projectId || card.mode === 'work') return
  // 已有绑定该卡的 Agent 窗口时聚焦复用，避免重复开窗。
  const existing = windowsStore.agentWindows.find(item => item.initialCardId === card.id)
  if (existing !== undefined) {
    windowsStore.focus('agent', existing.id)
    return
  }
  // 需求池卡片点击直达该卡会话的 Agent GUI；会话与卡片绑定由 AgentConsolePanel 依卡标签恢复。
  openAgent(card.projectId, card.id)
}

function openSubtask(card: Card, anchor: HTMLElement | null, side: 'left' | 'right', parentIndex: number): void {
  overlays.openSubtaskLayer({ card, anchor, side }, parentIndex)
}

function closeCardLayer(index: number): void {
  if (preview.value) return dismissPreview()
  overlays.closeLayer(index)
}

function closeAllCardLayers(): void {
  dismissPreview()
  overlays.closeAllLayers()
}

async function projectAction(action: () => Promise<void>): Promise<void> {
  if (ui.projectActionBusy) return
  ui.projectActionBusy = true
  try { await action() }
  finally { ui.projectActionBusy = false }
}

async function archiveProject(projectId: string): Promise<void> {
  if (!window.confirm('归档后项目卡和相关工作会标记为归档状态，可随时恢复。确认归档？')) return
  await projectAction(() => store.setProjectStatus('archived', projectId))
}

function checkPendingDelivery(cards: readonly Card[]) {
  const pending = cards.filter(c => c.phase === 'awaiting_merge')
  if (pending.length) {
    showToast('还有 ' + pending.length + ' 张卡待合并，请先确认合并再发布')
    openCard(pending[0]!)
    return false
  }
  if (cards.some(c => c.phase === 'merging')) {
    showToast('仍有卡片正在复验或等待合并，完成后才能发布')
    return false
  }
  return true
}

async function releaseWithVersion(project: Project): Promise<void> {
  const batch = store.board?.cards.filter(card => card.projectId === project.id && card.mode !== 'work'
    && card.columnKey === 'release' && !card.versionCardId && card.type !== 'version')
  if (!batch?.length || !checkPendingDelivery(batch)) return
  const version = window.prompt(project.name + ' · 发布 ' + batch.length + ' 张卡片，版本号可选', '')
  if (version !== null) await projectAction(() => store.releaseProject(project.id, version.trim()))
}

// —— 版本容器卡（BL-38 一期）——
const createVersionOpen = ref(false)
const versionReleasingId = ref<string | null>(null)
const terminalPickerOpen = ref(false)

// 各项目的版本基准：最新版本卡（已发布优先，其次未发布）；没有则 0.0.0。
// 弹窗内可切换目标项目，档位基准按所选项目实时重算。
const versionBaseByProject = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {}
  for (const project of store.projects) {
    const hints: VersionCardHint[] = (store.board?.cards ?? [])
      .filter(card => card.type === 'version' && card.projectId === project.id)
      .map(card => ({ version: card.title, released: card.columnKey === 'done' }))
    out[project.id] = latestVersion(hints) ?? '0.0.0'
  }
  return out
})

async function confirmCreateVersion(version: string, projectId: string): Promise<void> {
  try {
    await store.createCard({ projectId, type: 'version', title: version, columnKey: 'release' })
    showToast(`已创建版本容器 ${version}`)
  } catch {
    // 失败信息已由 store.error 呈现，这里只避免未处理的拒绝。
  }
}

async function releaseVersionCard(versionCardId: string): Promise<void> {
  if (versionReleasingId.value !== null) return
  if (!checkPendingDelivery(store.board?.cards.filter(c => c.versionCardId === versionCardId) ?? [])) return
  versionReleasingId.value = versionCardId
  try {
    await store.releaseVersion(versionCardId)
    showToast('版本已发布，随版卡片一起进入已上线')
  } catch (cause) {
    showToast(cause instanceof Error ? cause.message : '发布失败')
  } finally {
    versionReleasingId.value = null
  }
}

// 拖卡入版本容器：不移动卡片，只把 versionCardId 记到源卡上（服务端校验归属合法性）。
async function assignCardVersion(cardId: string, versionCardId: string): Promise<void> {
  try {
    await api.updateCard(cardId, { versionCardId })
    await refreshBoard()
  } catch (cause) {
    showToast(cause instanceof Error ? cause.message : '归入版本失败')
  }
}

// 从版本容器取出：清 versionCardId，卡片仍留在待发布列，可重新归入其它版本。
async function unassignCardVersion(cardId: string): Promise<void> {
  try {
    await api.updateCard(cardId, { versionCardId: null })
    await refreshBoard()
  } catch (cause) {
    showToast(cause instanceof Error ? cause.message : '取出失败')
  }
}

// 跨列一步拖入版本容器：先按流转矩阵移进待发布列，再归入版本。
async function moveAndAssignVersion(cardId: string, versionCardId: string): Promise<void> {
  try {
    await requestMove(cardId, 'release')
    await api.updateCard(cardId, { versionCardId })
    await refreshBoard()
  } catch (cause) {
    showToast(cause instanceof Error ? cause.message : '归入版本失败')
  }
}

// 版本卡右键动作：重命名版本号（标题即版本号，服务端会再归一化一次）。
async function renameVersionCard(card: Card): Promise<void> {
  const next = window.prompt('新的版本号', card.title)?.trim()
  if (next === undefined || next === '') return
  try {
    await api.updateCard(card.id, { title: next })
    await refreshBoard()
  } catch (cause) {
    showToast(cause instanceof Error ? cause.message : '重命名失败')
  }
}

function handleVersionAction(action: 'release' | 'rename', card: Card): void {
  if (action === 'rename') void renameVersionCard(card)
}

// 项目卡的右键菜单动作：AI 审查 / 暂停恢复 / 归档。
function handleProjectAction(action: ProjectAction, projectId: string, column?: ColumnKey, repoId?: string): void {
  const project = store.projects.find(item => item.id === projectId)
  if (!project) return
  if (action === 'filter') return filterProject(projectId, column)
  if (action === 'overview') return showOverview(projectId)
  if (action === 'launcher') {
    launcher.open({ id: project.id, repoId: project.id, name: project.name, path: project.path })
    return
  }
  if (action === 'settings' || action === 'repos' || action === 'collaboration') return launch(action, project)
  if (action === 'review') {
    ui.pendingProjectReview = project
    return
  }
  if (action === 'archive') {
    void archiveProject(projectId)
    return
  }
  if (action === 'git') {
    gitPanelProject.value = repoId ? { ...project, repoId } : project
    return
  }
  void projectAction(() => store.setProjectStatus(project.status === 'paused' ? 'active' : 'paused', projectId))
}

// 需求池/待开发列的快速建卡：直接落列并排在第一位。
async function quickAddCard(columnKey: ColumnKey, title: string, projectId: string | null, beforeCardId?: string, moduleId?: string): Promise<void> {
  const card = await store.createCard({
    type: columnKey === 'backlog' ? 'requirement' : 'task',
    ...(moduleId ? { repoScope: [moduleId] } : {}),
    projectId, mode: ui.boardMode,
    title,
    columnKey,
  })
  revealCard(card)
  if (beforeCardId !== undefined) await store.reorderCard(card.id, beforeCardId)
}

async function archiveCard(cardId: string): Promise<void> {
  if (!window.confirm('归档这张卡片？评论、Checklist、子任务与执行记录会保留。')) return
  await projectAction(async () => {
    await api.archiveCard(cardId)
    await refreshBoard()
  })
}

function openTerminal(projectId?: string | null, cwd?: string): void {
  if (!projectId) return
  const target = projectId
  ui.mobileDockOpen = false
  windowsStore.openTerminal(target, cwd)
}

function openTerminalWithPicker(): void {
  choose('terminal')
}

function confirmTerminalPath(path: string): void {
  terminalPickerOpen.value = false
  if (directoryProject.value) openTerminal(directoryProject.value.id, path)
  directoryProject.value = null
}

function requestToolLaunch(kind: 'terminal' | 'agent', projectId?: string | null): void {
  ui.toolProjectId = projectId ?? ''
  ui.pendingToolLaunch = kind
}

function openProjectTool(kind: 'terminal' | 'agent', projectId: string): void {
  if (kind === 'terminal') openTerminal(projectId)
  else openAgent(projectId)
}

function confirmToolLaunch(input: ToolLaunchInput): void {
  const kind = ui.pendingToolLaunch
  ui.pendingToolLaunch = null
  ui.toolProjectId = input.projectId
  if (kind === 'terminal') openTerminal(input.projectId)
  if (kind === 'agent') openAgent(input.projectId, undefined, {
    ...(input.adapterType === undefined ? {} : { adapterType: input.adapterType }),
    ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
  })
}

function openAgent(projectId?: string | null, initialCardId?: string, options: AgentRunOptions = {}): void {
  if (!projectId) return
  const target = projectId
  ui.mobileDockOpen = false
  windowsStore.openAgent(target, initialCardId, options)
}

function openProjectPanel(panel: ProjectPanel, project: Project): void {
  if (panel === 'knowledge') openKnowledgePanel(project.id)
  if (panel === 'documents') openDocumentReview(project.id)
  if (panel === 'release') void releaseWithVersion(project)
  if (panel === 'git') gitPanelProject.value = project
  if (panel === 'agent') requestToolLaunch('agent', project.id)
  if (panel === 'worktrees') showOverview(project.id)
  if (panel === 'terminal') {
    directoryProject.value = project
    terminalPickerOpen.value = true
  }
}

function revealCard(card: Card) {
  ui.boardMode = card.mode ?? 'development'
  if (filterProjectId.value && filterProjectId.value !== (card.projectId ?? 'unassigned')) filterProjectId.value = ''
  moduleFilter.value = ''
  focusColumn(card.columnKey)
}

async function createdCard(card: Card, analyze = false) {
  intakeOpen.value = false
  revealCard(card)
  await refreshBoard()
  if (analyze) await runAnalysis(card, 'draft')
  else if (!ui.globalAgentOpen) openCard(card)
}

async function runAnalysis(card: Card, action: 'draft' | 'recheck') {
  try {
    const { preferred, types } = boardAnalysisOptions(await loadRuntime())
    if (!preferred) {
      openCard(card)
      if (!types.length) showToast('没有可用的只读助手，请检查 CLI 配置', 'error')
      return
    }
    showToast(action === 'draft' ? '正在分析工作目标' : '正在复查此问题，结果会写入缺陷卡')
    const result = await store.analyzeCard(card, action, preferred)
    showToast(result.message)
    if (action === 'draft' && work.value && !cardLayers.value.length) openCard(result.card)
  } catch (cause) {
    showToast(cause instanceof Error ? cause.message : '处理失败，请重试', 'error')
  }
}

async function createProject(input: {
  name: string
  path: string
  startReview: boolean
  adapterType?: string
  permissionMode?: string
  reviewScope: readonly ProjectReviewScope[]
  customReviewInstruction?: string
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

async function confirmProjectReview(options: AgentRunOptions): Promise<void> {
  const project = ui.pendingProjectReview
  if (project === null) return
  await store.reviewProject(project.id, options)
  ui.pendingProjectReview = null
  const projectCard = store.board?.cards.find(card => card.projectId === project.id && card.type === 'project')
  openAgent(project.id, projectCard?.id, options)
}

function openDocumentReview(projectId: string | null, reviewId?: string): void {
  if (!projectId) return
  panelProjectId.value = projectId
  if (ui.knowledgeOpen) ui.knowledgeOpen = false
  ui.openDocumentReview(reviewId)
  overlays.openPanel('review')
}

function closeDocumentReviewPanel(): void {
  ui.closeDocumentReview()
  overlays.closePanel()
}

function openKnowledgePanel(projectId: string): void {
  panelProjectId.value = projectId
  if (ui.documentReviewOpen) ui.closeDocumentReview()
  ui.knowledgeOpen = true
  overlays.openPanel('knowledge')
}

function closeKnowledgePanel(): void {
  ui.knowledgeOpen = false
  overlays.closePanel()
}

async function requestMove(cardId: string, target: ColumnKey, beforeCardId?: string): Promise<void> {
  const card = store.board?.cards.find(item => item.id === cardId)
  if (card === undefined) return
  if (card.columnKey === target) {
    await store.reorderCard(cardId, beforeCardId)
    return
  }
  if (target === 'dev' && card.mode !== 'work') {
    if (!card.projectId) return
    ui.pendingDevelopmentMove = { card, ...(beforeCardId === undefined ? {} : { beforeCardId }) }
    return
  }
  await store.moveCard(cardId, target, { ...(beforeCardId === undefined ? {} : { beforeCardId }) })
}

const recheckDialog = ref<InstanceType<typeof ReviewRecheckDialog> | null>(null)
const reviewLaunch = ref<{ members: Card[]; anchor: Card; project: Project; requestId: string } | null>(null)
const reviewBusy = ref(false)
const reviewError = ref('')

function openReviewFixes(ids: string[], anchorId?: string) {
  if (reviewBusy.value) return
  const cards = new Map(store.board?.cards.map(c => [c.id, c]))
  const members = ids.map(id => cards.get(id)).filter((c): c is Card => !!c && c.columnKey === 'ready')
  const anchor = members.find(c => c.id === anchorId) ?? members.find(c => !reviewFixRestriction(c)) ?? members[0]
  const project = anchor && cardRepository(store.projects, anchor)
  if (!anchor || !project || members.length !== ids.length) return showToast('卡片状态已变化，请刷新后再试', 'error')
  reviewError.value = ''
  reviewLaunch.value = { members, anchor, project, requestId: uuid() }
}

async function confirmReviewFixes(input: Omit<ReviewFixRequest, 'requestId'>) {
  const launch = reviewLaunch.value
  if (!launch || reviewBusy.value) return
  reviewBusy.value = true
  reviewError.value = ''
  try {
    await api.startReviewFixes(launch.project.id, { ...input, requestId: launch.requestId })
    reviewLaunch.value = null
    showToast('已启动 ' + input.members.length + ' 项审查问题修复', 'success')
    await store.refresh()
  } catch (error) {
    reviewError.value = error instanceof Error ? error.message : '批量修复启动失败'
  } finally {
    reviewBusy.value = false
  }
}

async function confirmDevelopment(options: AgentRunOptions): Promise<void> {
  const pending = ui.pendingDevelopmentMove
  ui.pendingDevelopmentMove = null
  if (pending !== null) await store.moveCard(pending.card.id, 'dev', {
    ...options,
    ...(pending.beforeCardId === undefined ? {} : { beforeCardId: pending.beforeCardId }),
  })
}


// 卡片右键「使用现有工作树」：选择项目内已开启的工作树并加入当前卡片。
const attachWorktreeCard = ref<Card | null>(null)
const gitPanelProject = ref<Project | null>(null)
const moreMenuOpen = ref(false)
const moreMenuBtn = ref<HTMLButtonElement | null>(null)
const moreMenuEl = ref<HTMLElement | null>(null)
const mobileColumnTabsEl = ref<HTMLElement | null>(null)
const moreMenuPos = ref<{ top: number; right: number }>({ top: 52, right: 16 })

watch(() => ui.mobileColumn, () => {
  void nextTick(() => {
    mobileColumnTabsEl.value?.querySelector<HTMLElement>('button.active')?.scrollIntoView({
      behavior: 'smooth',
      inline: 'center',
      block: 'nearest',
    })
  })
}, { immediate: true })

function toggleMoreMenu(): void {
  if (moreMenuOpen.value) {
    moreMenuOpen.value = false
    return
  }
  const rect = moreMenuBtn.value?.getBoundingClientRect()
  if (rect !== undefined) {
    moreMenuPos.value = {
      top: Math.round(rect.bottom + 6),
      right: Math.max(8, Math.round(window.innerWidth - rect.right)),
    }
  }
  moreMenuOpen.value = true
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!moreMenuOpen.value) return
  const target = event.target as Node
  if (moreMenuBtn.value?.contains(target) || moreMenuEl.value?.contains(target)) return
  moreMenuOpen.value = false
}

function closeMoreMenu(): void {
  moreMenuOpen.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  window.addEventListener('resize', closeMoreMenu)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('resize', closeMoreMenu)
})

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

      <button type="button" class="view-switch" title="项目总览与启动器" aria-haspopup="dialog"
        aria-label="项目总览" :aria-expanded="overview" @click="showOverview()">
        <ChartNoAxesCombined :size="16" /><span>项目总览</span>
      </button>
      <BoardPreferences />
      <button v-if="store.projects.length" type="button" class="tool-button mobile-filter" :class="{ active: !!filterProjectId || !!moduleFilter }" aria-label="筛选看板" @click="filterOpen = true"><SlidersHorizontal :size="16" /></button>
      <div v-if="store.board" class="status-chips" role="group" aria-label="看板状态">
        <div class="status-chip" :title="work ? 'Todo 待办' : '待开发卡片'" >
          <span class="status-chip-label">{{ work ? '待办' : '待开发' }}</span>
          <span class="status-chip-value">{{ readyCount }}</span>
        </div>
        <div v-if="work" class="status-chip"><span class="status-chip-label">执行中</span><span class="status-chip-value">{{ activeCount }}</span></div>
        <button v-else ref="queueButton" class="status-chip is-queue" type="button" title="查看执行队列" aria-label="查看执行队列" :aria-expanded="queueOpen" @click="toggleQueue">
          <span class="status-chip-label"><Activity :size="12" /> 执行中</span>
          <span class="status-chip-value">{{ queueRunningCount }}<em v-if="queuePendingCount > 0">+{{ queuePendingCount }}</em></span>
        </button>
        <button v-if="!work && approvalCount > 0" type="button" class="status-chip is-review" title="查看待审阅事项和计划审批"
          :aria-label="`待审阅 ${approvalCount}`" :aria-expanded="ui.notificationView === 'review'" @click="ui.notificationView = 'review'">
          <span class="status-chip-label">待审阅</span>
          <span class="status-chip-value">{{ approvalCount }}</span>
        </button>
        <button
          v-if="!work" type="button" class="status-chip is-answer" title="查看待回答卡片"
          :aria-label="`待回答 ${pendingAnswers.length}`"
          :aria-expanded="ui.notificationView === 'answer'" @click="ui.notificationView = 'answer'"
        >
          <MessageCircleQuestion class="answer-icon" :size="16" />
          <span class="status-chip-label">待回答</span>
          <span class="status-chip-value">{{ pendingAnswers.length }}</span>
        </button>
      </div>

      <div class="topbar-flex" />

      <div v-if="!work && moduleOptions.length>1" class="topbar-project-filter">
        <AppSelect v-model="moduleFilter" :options="moduleOptions" aria-label="按仓库、模块、角色或负责人筛选" />
      </div>
      <div v-if="store.projects.length" class="topbar-project-filter">
        <AppSelect
          v-model="filterProjectId"
          :options="projectFilterOptions"
          aria-label="按项目筛选看板卡片"
        />
      </div>

      <span v-if="store.projects.length" class="topbar-divider" aria-hidden="true" />

      <div class="topbar-launch-group">
        <button
          v-if="store.projects.length"
          class="topbar-terminal-btn"
          type="button"
          title="选择项目并新建终端"
          aria-label="新建终端"
          @click="requestToolLaunch('terminal')"
        >
          <TerminalSquare :size="14" />
          <span>终端</span>
        </button>
        <button type="button" class="topbar-ai-btn topbar-memo-btn" title="备忘" aria-label="备忘" @click="openMemo()">
          <StickyNote :size="15" />
          <span>备忘</span>
        </button>
        <button
          class="topbar-ai-btn"
          :class="{ active: ui.globalAgentOpen }"
          type="button"
          title="打开 AI 助手 (Ctrl+K)"
          aria-label="AI 助手"
          @click="ui.globalAgentOpen = !ui.globalAgentOpen"
        >
          <Sparkles :size="14" />
          <span>AI 助手</span>
          <kbd>⌘K</kbd>
        </button>
      </div>

      <span class="topbar-divider" aria-hidden="true" />

      <div class="topbar-tools">
        <button class="tool-button" type="button" title="打开知识库" aria-label="知识库" :disabled="!store.projects.length" @click="choose('knowledge')"><BookOpenText :size="16" /></button>
        <button class="tool-button" type="button" title="文档审阅" aria-label="文档审阅" :disabled="!store.projects.length" @click="choose('documents')"><FileSearch :size="16" /></button>
        <div class="topbar-more-wrap">
          <button
            ref="moreMenuBtn"
            class="tool-button"
            :class="{ active: moreMenuOpen }"
            type="button"
            title="更多工具"
            aria-label="更多工具"
            :aria-expanded="moreMenuOpen"
            @click="toggleMoreMenu"
          ><MoreHorizontal :size="16" /></button>
          <Teleport to="body">
            <div
              v-if="moreMenuOpen"
              ref="moreMenuEl"
              class="topbar-more-menu"
              role="menu"
              :style="{ top: `${moreMenuPos.top}px`, right: `${moreMenuPos.right}px` }"
            >
              <button v-if="store.projects.length" type="button" role="menuitem" class="mobile-panel-item" @click="moreMenuOpen = false; choose('knowledge')">
                <BookOpenText :size="15" /> 项目知识库
              </button>
              <button v-if="store.projects.length" type="button" role="menuitem" class="mobile-panel-item" @click="moreMenuOpen = false; choose('documents')">
                <FileSearch :size="15" /> 文档审阅
              </button>
              <button v-if="store.projects.length" type="button" role="menuitem" class="mobile-only-menu-item" @click="moreMenuOpen = false; requestToolLaunch('agent')">
                <Bot :size="15" />
                <span>新建任务会话</span>
              </button>
              <button v-if="store.projects.length" type="button" role="menuitem" class="mobile-only-menu-item" @click="moreMenuOpen = false; openTerminalWithPicker()">
                <TerminalSquare :size="15" />
                <span>新建终端</span>
              </button>
              <button v-if="store.projects.length" type="button" role="menuitem" @click="moreMenuOpen = false; choose('settings')">
                <Settings :size="15" /><span>项目设置</span>
              </button>
              <button v-if="store.projects.length" type="button" role="menuitem" @click="moreMenuOpen = false; choose('collaboration')">
                <GitBranch :size="15" /><span>多 Agent 协同</span>
              </button>
              <button type="button" role="menuitem" @click="moreMenuOpen = false; ui.archivedCardsOpen = true">
                <ArchiveRestore :size="15" />
                <span>卡片归档</span>
              </button>
              <button type="button" role="menuitem" @click="moreMenuOpen = false; showOverview(undefined, true)">
                <GitBranch :size="15" />
                <span>工作树管理</span>
              </button>
              <button
                v-if="!work && releaseCount > 0"
                type="button"
                role="menuitem"
                :disabled="ui.projectActionBusy"
                @click="moreMenuOpen = false; choose('release')"
              >
                <Rocket :size="15" />
                <span>选择项目发布</span>
              </button>
              <button v-if="store.projects.length" type="button" role="menuitem" @click="moreMenuOpen = false; refreshBoard()">
                <RefreshCw :size="15" />
                <span>刷新看板</span>
              </button>
            </div>
          </Teleport>
        </div>
      </div>

      <span class="topbar-divider" aria-hidden="true" />

      <div class="topbar-actions">
        <button
          v-if="notificationCount > 0"
          class="notification-button"
          type="button"
          aria-label="打开通知"
          title="通知"
          @click="ui.notificationView = 'all'"
        >
          <Bell :size="16" />
          <span>{{ notificationCount }}</span>
        </button>
        <button class="icon-button" type="button" title="设置" aria-label="设置" @click="ui.settingsOpen = true">
          <Settings :size="16" />
        </button>
      </div>
    </header>

    <main class="workspace">
      <section v-if="store.error" class="error-banner" role="alert">
        {{ store.error }}
      </section>

      <section v-if="store.board" class="board-stage" :data-density="ui.density" :data-mode="ui.boardMode">
        <div class="board-scroll" :style="{ '--col-width': ui.columnWidthPx }" @wheel="onBoardWheel">
          <nav ref="mobileColumnTabsEl" class="mobile-column-tabs" aria-label="看板列">
            <button
              v-for="column in boardColumns"
              :key="column.id"
              type="button"
              :class="{ active: ui.mobileColumn === column.key }"
              @click="ui.mobileColumn = column.key"
            >
              {{ column.name }}
              <span>{{ cardsByColumn.get(column.key)?.length ?? 0 }}</span>
            </button>
          </nav>
          <div class="board-grid" @touchstart="handleSwipeStart" @touchend="handleSwipeEnd">
            <BoardColumn
              v-for="column in boardColumns"
              :key="column.id"
              :column="column"
              :cards="cardsByColumn.get(column.key) ?? []"
              :board-cards="store.board?.cards ?? []"
              :moving-cards="store.movingCards"
              :can-move="store.canMove"
              :all-columns="boardColumns"
              :projects="store.projects"
              :mobile-active="ui.mobileColumn === column.key"
              :card-activity="store.board.cardActivity"
              :mode="ui.boardMode"
              :compact="ui.density === 'compact'"
              :analyzing="store.analyzing"
              @recheck-group="members => recheckDialog?.open(members)"
              @review-fix="openReviewFixes"
              @recheck="card => runAnalysis(card, 'recheck')"
              @open-card="openCardById"
              :releasing-version-id="versionReleasingId"
              @move="requestMove"
              @open="(card, anchor, force) => openCard(card, anchor, force)"
              @preview-project="previewProject"
              @leave-preview="leavePreview"
              @dismiss-preview="dismissPreview"
              @open-session="openCardSession"
              @open-tool="openProjectTool"
              @archive="archiveCard"
              @project-action="handleProjectAction"
              @add-project="ui.createProjectOpen = true"
              @quick-add="quickAddCard"
              @add-requirement="intakeOpen = true"
              @attach-worktree="openWorktreePicker"
              @create-version="createVersionOpen = true"
              @release-version="releaseVersionCard"
              @assign-version="assignCardVersion"
              @move-and-assign-version="moveAndAssignVersion"
              @unassign-version="unassignCardVersion"
              @version-action="handleVersionAction"
            />
          </div>
        </div>
      </section>

      <section v-else-if="store.error && !store.loading" class="fatal-state">
        <p>{{ store.error }}</p>
        <button class="button button-primary" type="button" @click="store.initialize">重试</button>
      </section>

      <section v-else class="loading-state" aria-live="polite">
        <span class="loading-spinner" aria-hidden="true" />
        <span>正在读取工作流…</span>
      </section>
    </main>
    <nav
      v-if="store.projects.length && (terminalWindowViews.length || agentWindowViews.length)"
      class="window-pills floating-window-pills"
      aria-label="已打开的执行窗口"
    >
      <button
        v-for="window in dockWindows"
        :key="window.id"
        type="button"
        :class="{ minimized: window.minimized, shown: !window.minimized }"
        :title="[window.label, window.projectName !== window.label && window.projectName, '右键或 F2 重命名'].filter(Boolean).join(' · ')"
        :aria-label="(window.minimized ? '恢复' : '聚焦') + (window.kind === 'agent' ? '会话 ' : '终端 ') + window.label"
        @click="windowsStore.focus(window.kind, window.id)"
        @contextmenu.prevent.stop="renameId = window.id"
        @keydown.f2.prevent="renameId = window.id"
      >
        <component :is="window.kind === 'agent' ? Bot : TerminalSquare" :size="13" /><span>{{ window.label }}</span>
      </button>
    </nav>
    <footer v-if="store.projects.length" class="mobile-tool-sheet" :class="{ 'sheet-open': ui.mobileDockOpen }" aria-label="执行工作区">
      <nav class="sheet-sessions" aria-label="已打开的执行窗口">
        <button
          v-for="window in dockWindows"
          :key="window.id"
          type="button"
          :class="{ minimized: window.minimized, shown: !window.minimized }"
          @click="windowsStore.focus(window.kind, window.id)"
        ><component :is="window.kind === 'agent' ? Bot : TerminalSquare" :size="14" /><span>{{ window.label }}</span></button>
        <button type="button" @click="openTerminalWithPicker"><TerminalSquare :size="14" /><span>新终端</span></button>
        <button type="button" @click="requestToolLaunch('agent')"><Bot :size="14" /><span>新任务会话</span></button>
      </nav>
    </footer>
    <nav
      v-if="terminalWindowViews.length + agentWindowViews.length > 0"
      class="mobile-session-bar"
      aria-label="后台运行中的会话"
    >
      <button
        v-for="window in dockWindows"
        :key="window.id"
        type="button"
        class="mobile-session-chip"
        :class="{ active: !window.minimized }"
        @click="windowsStore.focus(window.kind, window.id)"
      >
        <component :is="window.kind === 'agent' ? Bot : TerminalSquare" :size="13" />
        <span>{{ window.label }}</span>
      </button>
    </nav>
    <button
      v-if="store.projects.length"
      class="dock-fab"
      :class="{ active: ui.mobileDockOpen }"
      type="button"
      aria-label="打开执行工具栏"
      title="执行工具"
      @click="ui.mobileDockOpen = !ui.mobileDockOpen"
    ><Command :size="19" /></button>
    <Teleport to="body">
      <div v-if="toastState.message" class="toast-chip" :data-tone="toastState.tone" role="status">{{ toastState.message }}</div>
    </Teleport>
    <CreateProjectDialog v-model:open="ui.createProjectOpen" :create-project="createProject" hide-trigger />
    <ChooseProject v-if="pending" :title="labels[pending]" :projects="choices" @select="select" @close="pending = null" />
    <IntakeDialog v-if="intakeOpen" :projects="store.projects" :mode="ui.boardMode" @close="intakeOpen = false"
      @created="createdCard" @chat="intakeOpen = false; ui.globalAgentOpen = true" />
    <BaseDialog v-if="filterOpen" title="筛选看板" body-tag="div" @close="filterOpen = false">
      <div class="filter-options">
        <AppSelect v-model="filterProjectId" :options="projectFilterOptions" aria-label="按项目筛选" />
        <AppSelect v-if="!work && moduleOptions.length > 1" v-model="moduleFilter" :options="moduleOptions" aria-label="按仓库或模块筛选" />
        <button class="button button-primary" type="button" @click="filterOpen = false">完成</button>
      </div>
    </BaseDialog>
    <DirectoryPickerDialog
      v-model:open="terminalPickerOpen"
      title="选择终端启动目录"
      eyebrow="TERMINAL DIRECTORY"
      :initial-path="directoryProject?.path"
      confirm-label="在此目录打开终端"
      @confirm="confirmTerminalPath"
    />
    <CreateVersionDialog
      v-model:open="createVersionOpen"
      :projects="store.projects"
      :active-project-id="null"
      :base-version-by-project="versionBaseByProject"
      @confirm="confirmCreateVersion"
    />
    <div
      v-if="queueOpen"
      ref="queuePopoverEl"
      class="queue-popover"
      :style="{ top: `${queueStyle.top}px`, left: `${queueStyle.left}px` }"
      @pointerdown.stop
    >
      <header>
        <strong>执行队列</strong>
        <button type="button" aria-label="关闭执行队列" title="关闭" @click="queueOpen = false"><X :size="15" /></button>
      </header>
      <div class="queue-popover-body">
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
    </div>
    <CardDetailPanel
      v-for="(layer, index) in cardLayers"
      :key="`${layer.card.id}:${index}`"
      :card="layer.card"
      :anchor="layer.anchor"
      :layer-index="index"
      :preview="!!preview"
      @stay-preview="stayPreview"
      @leave-preview="leavePreview"
      @pin-preview="pinPreview"
      v-bind="layer.side === undefined ? {} : { preferredSide: layer.side }"
      :project-name="store.projects.find(project => project.id === layer.card.projectId)?.name ?? '未分配'"
      :projects="store.projects"
      @close="closeCardLayer(index)"
      @project-settings="id => handleProjectAction('settings', id)"
      @open-card="openCardById"
      @open-agent="openCardSession"
      @changed="refreshBoard"
      @open-subtask="(card, anchor, side) => openSubtask(card, anchor, side, index)"
      @open-document="id => openDocumentReview(layer.card.projectId, id)"
      @move="(cardId, target) => { closeAllCardLayers(); requestMove(cardId, target) }"
    >
      <ProjectPeek v-if="layer.card.type === 'project' && layer.card.projectId && store.board"
        :project-id="layer.card.projectId" :cards="store.board.cards" :projects="store.projects"
        :activity="store.board.cardActivity" :mode="ui.boardMode"
        @action="(action, id, column, repoId) => { closeAllCardLayers(); handleProjectAction(action, id, column, repoId) }"
        @open="id => { closeAllCardLayers(); openCardById(id) }" />
    </CardDetailPanel>
    <KnowledgePanel
      v-if="ui.knowledgeOpen && panelProjectId"
      :project-id="panelProjectId"
      :card-id="store.board?.cards.find(card => card.projectId === panelProjectId && card.type === 'project')?.id ?? null"
      @close="closeKnowledgePanel"
    />
    <RenameWindowDialog v-if="renameTarget" :default-name="renameTarget.defaultName" :custom-name="renameTarget.customName || ''"
      @close="renameId = ''" @save="saveWindowName" />
    <TerminalPanel
      v-for="window in terminalWindowViews"
      :key="window.id"
      :projects="store.projects"
      :initial-project-id="window.projectId"
      :session-id="window.sessionId"
      :cwd="window.cwd"
      :window-index="window.index"
      :window-name="window.label"
      @rename="renameId = window.id"
      :layer="window.layer"
      :minimized="window.minimized"
      :tile-right="window.tile?.right ?? null"
      :tile-width="window.tile?.width ?? 0"
      :tile-height="window.tile?.height ?? 0"
      @close="windowsStore.close('terminal', window.id)"
      @minimize="windowsStore.toggle('terminal', window.id)"
      @focus="windowsStore.focus('terminal', window.id)"
      @resize="resizeToolWindow('terminal', window.id, $event)"
      @project-change="windowsStore.setProject('terminal', window.id, $event)"
      @session="windowsStore.setTerminalSession(window.id, $event)"
    />
    <AgentConsolePanel
      v-for="window in agentWindowViews"
      :key="window.id"
      :projects="store.projects"
      :initial-project-id="window.projectId"
      :cards="store.board?.cards ?? []"
      :window-index="window.index"
      :window-name="window.label"
      @rename="renameId = window.id"
      :layer="window.layer"
      :initial-card-id="window.initialCardId"
      @session-title="windowsStore.setAgentTitle(window.id, $event)"
      @open-memo="openMemo"
      :initial-adapter-type="window.initialAdapterType"
      :initial-permission-mode="window.initialPermissionMode"
      :minimized="window.minimized"
      :tile-right="window.tile?.right ?? null"
      :tile-width="window.tile?.width ?? 0"
      :tile-height="window.tile?.height ?? 0"
      @close="windowsStore.close('agent', window.id)"
      @minimize="windowsStore.toggle('agent', window.id)"
      @focus="windowsStore.focus('agent', window.id)"
      @resize="resizeToolWindow('agent', window.id, $event)"
      @project-change="windowsStore.setProject('agent', window.id, $event)"
      @changed="refreshBoard"
    />
    <DocumentReviewPanel
      v-if="ui.documentReviewOpen"
      :projects="store.projects"
      :initial-project-id="panelProjectId"
      :initial-review-id="ui.initialDocumentReviewId"
      @close="closeDocumentReviewPanel"
      @changed="refreshBoard"
    />
    <MemoWorkspace
      v-if="memoOpen"
      :projects="store.projects"
      :project="filterProjectId"
      :mode="ui.boardMode"
      :layout="memoLayout"
      :initial-id="typeof route.query.memo === 'string' ? route.query.memo : ''"
      @close="closeMemo"
      @navigate="navigateMemo"
      @card="openConvertedCard"
      @seen="markMemoSeen"
      @changed="refreshBoard"
    />
    <NotificationPanel
      v-if="ui.notificationView"
      :answers-only="ui.notificationView === 'answer'"
      :key="ui.notificationView"
      :reviews-only="ui.notificationView === 'review'"
      :plans="pendingPlans"
      :answers="pendingAnswers"
      :projects="store.projects"
      :memos="memoNotifications"
      @close="ui.notificationView = null"
      @open="openNotification"
      @open-memo="openMemo"
      @changed="refreshBoard"
    />
    <ArchivedCardsPanel
      v-if="ui.archivedCardsOpen"
      :projects="store.projects"
      :initial-project-id="filterProjectId || null"
      @close="ui.archivedCardsOpen = false"
      @changed="refreshBoard"
    />
    <SystemDialog v-if="settingsTarget" :initial="settingsTarget.project.id" :repos="settingsTarget.repos"
      @launch="(panel: ProjectPanel, project: Project) => { settingsTarget = null; launch(panel, project) }"
      @changed="refreshBoard" @close="settingsTarget = null" />
    <CollaborationDialog v-if="collaboration" :initial="collaboration" @close="collaboration = null"
      @open-card="card => { collaboration = null; openCard(card) }" />
    <ProjectOverview v-if="overview" :initial-project="overviewProject" :show-trees="overviewTrees"
      :suspended="!!(gitPanelProject || launcher.target || ui.settingsOpen || collaboration || cardLayers.length)"
      @close="closeOverview" @git="overviewGit" @card="overviewCard" @terminal="overviewTerminal"
      @settings="ui.settingsOpen = true"
      @filter="id => { ui.boardMode = 'development'; filterProject(id); closeOverview() }" />
    <SettingsDialog
      v-if="ui.settingsOpen"
      :initial-tab="overview ? 'git' : 'general'"
      @close="ui.settingsOpen = false"
      @collaboration-settings="choose('collaborationSettings')"
    />
    <GlobalAgentDrawer
      :open="ui.globalAgentOpen"
      :projects="store.projects"
      :cards="store.board?.cards ?? []"
      :mode="ui.boardMode"
      @close="ui.globalAgentOpen = false"
      @open-card="openChatCard"
      @open-memo="openMemo"
      @memo-saved="refreshBoard"
      @changed="createdCard"
      @toast="showToast"
    />
    <ProjectLauncher v-if="launcher.target" :key="launcher.target.repoId + '/' + (launcher.target.workspace?.id ?? 'primary')"
      :target="launcher.target" @close="launcher.target = null" @terminal="(id, path) => { launcher.target = null; overviewTerminal(id, path) }" />
    <ProjectGitDialog
      v-if="gitPanelProject"
      :project="gitPanelProject"
      :focus="gitFocus"
      @open-card="cardId => { gitPanelProject = null; gitFocus = undefined; overview ? overviewCard(cardId) : openCardById(cardId) }"
      @terminal="(id, cwd) => { gitPanelProject = null; gitFocus = undefined; overviewTerminal(id, cwd) }"
      @close="gitPanelProject = null; gitFocus = undefined"
      @changed="refreshBoard"
    />
    <WorktreePickerDialog
      v-if="attachWorktreeCard?.projectId"
      :card="attachWorktreeCard"
      :project-id="attachWorktreeCard.projectId"
      :project-name="store.projects.find(project => project.id === attachWorktreeCard?.projectId)?.name ?? '当前项目'"
      @close="attachWorktreeCard = null"
      @attached="onWorktreeAttached"
    />
    <ReviewRecheckDialog ref="recheckDialog" />
    <ExecutionLaunchDialog
      v-if="reviewLaunch"
      :key="reviewLaunch.requestId"
      :card="reviewLaunch.anchor"
      :project="reviewLaunch.project"
      :findings="reviewLaunch.members"
      :submitting="reviewBusy"
      :submit-error="reviewError"
      @cancel="reviewLaunch = null"
      @switch-scope="id => reviewLaunch && openReviewFixes(reviewLaunch.members.map(c => c.id), id)"
      @batch="confirmReviewFixes"
    />
    <ExecutionLaunchDialog
      v-if="ui.pendingDevelopmentMove && pendingDevelopmentProject"
      :card="ui.pendingDevelopmentMove.card"
      :project="pendingDevelopmentProject"
      @cancel="ui.pendingDevelopmentMove = null"
      @confirm="confirmDevelopment"
    />
    <ProjectReviewDialog
      v-if="ui.pendingProjectReview"
      :project="ui.pendingProjectReview"
      :start-review="confirmProjectReview"
      @cancel="ui.pendingProjectReview = null"
    />
    <ToolLaunchDialog
      v-if="ui.pendingToolLaunch"
      :kind="ui.pendingToolLaunch"
      :projects="store.projects"
      :initial-project-id="ui.toolProjectId || null"
      @cancel="ui.pendingToolLaunch = null"
      @launch="confirmToolLaunch"
    />
  </div>
</template>

<style scoped>
.view-switch {
  display: inline-flex; flex: none; align-items: center; gap: 6px; height: 32px; padding: 0 9px; white-space: nowrap;
  border: 1px solid var(--line-strong); border-radius: 9px; background: var(--paper); color: var(--ink-muted); font-size: 12px;
}
.view-switch:hover { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-dark); }
@media (max-width: 1310px) {
  .view-switch { padding: 0 7px; }
  .view-switch span { display: none; }
}
@media (max-width: 560px) {
  .topbar :deep(.board-preferences .pref-row + .pref-row) { display: none; }
}
.mobile-filter.active { color: var(--accent-dark); background: var(--accent-soft); }
.mobile-filter { display: none; }
.filter-options { display: grid; gap: 14px; }
.status-chips { flex: none; white-space: nowrap; }
.status-chip.is-answer {
  cursor: pointer;
  border-color: rgba(var(--rgb-req), .2);
  background: rgba(var(--rgb-req), .07);
}
.status-chip.is-answer:hover, .status-chip.is-answer[aria-expanded=true] { background: rgba(var(--rgb-req), .14); }
.status-chip.is-answer .status-chip-value { color: #1d4ed8; }
.answer-icon { display: none; }
@media (max-width: 1650px) {
  .status-chip { padding-inline: 7px; gap: 4px; }
  .topbar { gap: 6px; }
}
/* 同时出现待审批、待回答及排队数时，先让位给可操作的入口。 */
@media (max-width: 1470px) {
  .topbar .topbar-ai-btn kbd { display: none; }
  .topbar .topbar-launch-group button { padding-inline: 8px; }
}
@media (max-width: 1410px) {
  .status-chips > div.status-chip:first-child { display: none; }
}
@media (max-width: 1300px) {
  .status-chip:not(.is-answer, .is-review) { display: none; }
}
@media (max-width: 940px) {
  .status-chip.is-review { display: none; }
}
@media (min-width: 375px) {
  .status-chips:has(.is-answer) { display: flex; }
  .status-chip.is-answer { display: inline-flex; }
}
@media (min-width: 621px) and (max-width: 700px), (min-width: 781px) and (max-width: 860px) {
  .topbar .topbar-terminal-btn span,
  .topbar .topbar-ai-btn span { display: none; }
}
@media (max-width: 465px) {
  .status-chip.is-answer { position: relative; width: 28px; padding: 0; justify-content: center; }
  .status-chip.is-answer .status-chip-label { display: none; }
  .status-chip.is-answer .answer-icon { display: block; color: #1d4ed8; }
  .status-chip.is-answer .status-chip-value {
    position: absolute;
    top: -6px;
    right: -4px;
    background: #1d4ed8;
    color: white;
    font-size: 10px;
    padding: 2px 4px;
    border-radius: 8px;
  }
}
/* 两个筛选器共存时使用同一个筛选面板，不挤出通知和设置。 */
@media (max-width: 1550px) {
  .topbar:has(.topbar-project-filter + .topbar-project-filter) .mobile-filter { display: inline-flex; }
  .topbar:has(.topbar-project-filter + .topbar-project-filter) .topbar-project-filter { display: none; }
}
@media (max-width: 1200px) {
  .topbar .topbar-project-filter { width: 124px; }
  .topbar .topbar-brand strong { display: none; }
}
@media (max-width: 1080px) {
  .mobile-filter { display: inline-flex; }
  .topbar .topbar-project-filter, .topbar .topbar-brand strong, .topbar .topbar-divider { display: none; }
}
@media (min-width: 781px) {
  .topbar-more-menu :is(.mobile-panel-item, .mobile-only-menu-item) { display: none; }
}
.topbar-more-menu { max-height: calc(100dvh - 75px); overflow-y: auto; }
@media (max-width: 780px) {
  .topbar .topbar-tools > .tool-button { display: none; }
}
@media (max-width: 620px) {
  .topbar { gap: 6px; padding-inline: 8px; }
  .topbar .topbar-brand, .topbar .topbar-ai-btn span { display: none; }
  .topbar .tool-button { width: 30px; height: 32px; }
}
@media (max-width: 425px) {
  .topbar { padding-inline: 5px; gap: 3px; }
  .topbar .topbar-ai-btn { padding-inline: 7px; }
  .topbar .topbar-actions :is(.icon-button, .notification-button) { min-width: 30px; width: 30px; }
}
@media (max-width: 350px) {
  .topbar { padding-inline: 4px; gap: 2px; }
}

.status-chip.is-review:hover, .status-chip.is-review[aria-expanded=true] { background: #fff1d6; }
.status-chip.is-review {
  cursor: pointer;
  border-color: rgba(var(--rgb-mem), .22);
  background: rgba(var(--rgb-mem), .09);
}

.status-chip.is-review .status-chip-value {
  color: #b45309;
}

.status-chip.is-queue .status-chip-value em {
  margin-left: 3px;
  color: #8a6a2f;
  font-style: normal;
}

.topbar-project-filter {
  flex: 0 1 auto;
  min-width: 100px;
  width: 152px;
}

.topbar-project-filter :deep(.app-select-trigger) {
  min-height: 32px;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  font-size: 12px;
}

.topbar-launch-group {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
}

.topbar-terminal-btn,
.topbar-ai-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--paper);
  color: var(--ink);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 1px 2px rgb(0 0 0 / 4%);
  transition: border-color .15s ease, background .15s ease, color .15s ease;
}

.topbar-terminal-btn:hover,
.topbar-ai-btn:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-dark);
}

.topbar-ai-btn.active {
  border-color: var(--ink);
  background: var(--ink);
  color: #fff;
}

.topbar-ai-btn kbd {
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--canvas);
  color: var(--ink-ter);
  font: 11px/1.3 var(--font-mono);
}

.topbar-ai-btn.active kbd {
  background: rgb(255 255 255 / 16%);
  color: rgb(255 255 255 / 85%);
}

@media (max-width: 780px) {
  .topbar-project-filter,
  .topbar-terminal-btn {
    display: none;
  }
}
</style>

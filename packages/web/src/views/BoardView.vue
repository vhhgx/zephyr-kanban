<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Activity,
  ArchiveRestore,
  Bell,
  FolderPlus,
  GitBranch,
  Bot,
  BookOpenText,
  Command,
  MoreHorizontal,
  RefreshCw,
  Rocket,
  FileSearch,
  Settings,
  Sparkles,
  TerminalSquare,
  Wind,
  X,
} from '@lucide/vue'
import type { AgentRunOptions, Card, ColumnKey, Project, ProjectReviewScope } from '@zephyr-kanban/core'
import { latestVersion, type VersionCardHint } from '@zephyr-kanban/core/domain/version'
import { useBoardStore } from '../stores/board.ts'
import { MOBILE_COLUMN_KEY, useUiStore } from '../stores/ui.ts'
import {
  TOOL_SHEET_MAX_WIDTH,
  TOOL_TILE_BOTTOM,
  TOOL_TILE_GAP,
  TOOL_TILE_MARGIN,
  clampToolWindowSize,
  useWindowsStore,
  type ToolWindowKind,
} from '../stores/windows.ts'
import { useOverlayStack } from '../use-overlay-stack.ts'
import BoardColumn from '../components/board/BoardColumn.vue'
import CreateVersionDialog from '../components/board/CreateVersionDialog.vue'
import DirectoryPickerDialog from '../components/DirectoryPickerDialog.vue'
import CreateProjectDialog, { type ProjectWizardStage } from '../components/CreateProjectDialog.vue'
import CardDetailPanel from '../components/CardDetailPanel.vue'
import KnowledgePanel from '../components/KnowledgePanel.vue'
import TerminalPanel from '../components/TerminalPanel.vue'
import AgentConsolePanel from '../components/AgentConsolePanel.vue'
import NotificationPanel from '../components/NotificationPanel.vue'
import DocumentReviewPanel from '../components/DocumentReviewPanel.vue'
import ExecutionLaunchDialog from '../components/ExecutionLaunchDialog.vue'
import WorktreePickerDialog from '../components/WorktreePickerDialog.vue'
import ProjectGitDialog from '../components/ProjectGitDialog.vue'
import WorktreeManagerDialog from '../components/WorktreeManagerDialog.vue'
import ProjectReviewDialog from '../components/ProjectReviewDialog.vue'
import ArchivedCardsPanel from '../components/ArchivedCardsPanel.vue'
import { collaboration } from '../collaboration.ts'
const SystemDialog = defineAsyncComponent(() => import('../components/SystemDialog.vue'))
import CollaborationDialog from '../components/CollaborationDialog.vue'
import SettingsDialog from '../components/SettingsDialog.vue'
import GlobalAgentDrawer from '../components/GlobalAgentDrawer.vue'
import ToolLaunchDialog, { type ToolLaunchInput } from '../components/ToolLaunchDialog.vue'
import AppSelect, { type AppSelectOption } from '../components/AppSelect.vue'
import { api } from '../api/client.ts'
import { showToast, toastState } from '../toast.ts'

const store = useBoardStore()
const ui = useUiStore()
const windowsStore = useWindowsStore()
const route = useRoute()
const router = useRouter()
// 浮层栈：详情层 + 知识库 / 文档审阅的「系统返回 = 关浮层」手势。
const overlays = useOverlayStack({
  panels: [
    { isOpen: () => ui.knowledgeOpen, close: () => { ui.knowledgeOpen = false } },
    { isOpen: () => ui.documentReviewOpen, close: () => { ui.documentReviewOpen = false } },
  ],
})
// 模板里的 v-for 需要顶层 ref 绑定才会自动解包（overlays.layers 是嵌套在对象里的 ref）。
const cardLayers = overlays.layers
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
const terminalWindowViews = computed(() => windowsStore.terminalWindows.map((item, index) => ({
  id: item.id,
  projectId: item.projectId,
  sessionId: item.sessionId ?? null,
  cwd: item.cwd,
  minimized: item.minimized,
  layer: item.layer,
  index,
  tile: tileOf('terminal', item.id),
})))
const agentWindowViews = computed(() => windowsStore.agentWindows.map((item, index) => ({
  id: item.id,
  projectId: item.projectId,
  initialCardId: item.initialCardId,
  initialAdapterType: item.initialAdapterType,
  initialPermissionMode: item.initialPermissionMode,
  minimized: item.minimized,
  layer: item.layer,
  index,
  tile: tileOf('agent', item.id),
})))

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
const systemOpen = ref(false)
const moduleFilter = ref('')
const moduleOptions = computed(()=>{
  const values = new Set<string>()
  for(const c of store.board?.cards ?? []) for(const m of c.modules??[]){
    values.add('仓库 · '+m.repo)
    values.add('模块 · '+m.name)
    values.add('角色 · '+m.role)
    for(const owner of m.owners)values.add('负责人 · '+owner)
  }
  return [{value:'',label:'全部模块'},...[...values].sort().map(value=>({label:value,value}))]
})
watch(moduleOptions,options=>{ if(!options.some(o=>o.value===moduleFilter.value)) moduleFilter.value='' })
const projectFilterOptions = computed<readonly AppSelectOption[]>(() => [
  { value: '', label: '全部项目' },
  ...store.projects.map(project => ({ value: project.id, label: project.name })),
])
watch(() => store.projects, projects => {
  if (filterProjectId.value !== '' && !projects.some(project => project.id === filterProjectId.value)) {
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
    if (selectedProject !== '' && card.columnKey !== 'project' && card.projectId !== selectedProject) continue
    if (card.columnKey!=='project' && moduleFilter.value && !card.modules?.some(m=>
      ['仓库 · '+m.repo,'模块 · '+m.name,'角色 · '+m.role,...m.owners.map(o=>'负责人 · '+o)].includes(moduleFilter.value))) continue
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
// 「发布本批」只统计「不属于版本容器、且自身不是容器」的待发布卡：后端
// releaseProject 用同一口径过滤，已归入的与容器卡一律由版本卡的发布按钮处理。
const releaseCount = computed(() => store.board?.cards.filter(card => (
  card.columnKey === 'release' && card.versionCardId === null && card.type !== 'version'
)).length ?? 0)
const pendingDevelopmentProject = computed(() => store.projects.find(project => project.id === ui.pendingDevelopmentMove?.card.projectId) ?? null)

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

watch(() => store.defaultProjectId, projectId => {
  if (projectId !== null) ui.toolProjectId = projectId
})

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
  const columns = store.board?.columns ?? []
  const index = columns.findIndex(column => column.key === ui.mobileColumn)
  const next = columns[deltaX < 0 ? index + 1 : index - 1]
  if (next !== undefined) ui.mobileColumn = next.key
}

function handleGlobalAgentShortcut(event: KeyboardEvent): void {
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
    if (target !== undefined) overlays.openLayer({ card: target, anchor: null })
    void router.replace({ query: {} })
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
  if (card.type === 'memo') markMemoSeen(card.id)
  overlays.openLayer({ card, anchor: null })
  ui.notificationsOpen = false
}

// 统一点击语义：任何卡片（含项目卡）点击都开详情/概览浮窗。
// 多项目并行运行，不存在「正在操作的项目」——切换归属的动作全部从点击路径移除。
function openCard(card: Card, anchor: HTMLElement | null = null, forceOverview = false): void {
  if (card.type === 'memo') markMemoSeen(card.id)
  overlays.openLayer({ card, anchor })
}

function projectNameOf(card: Card): string {
  return store.projects.find(item => item.id === card.projectId)?.name ?? card.title
}

function projectSetActive(projectId: string): void {
  // 并行运行时代理「设为默认项目」：只影响新建卡片/终端的归属兜底，不拦截任何点击。
  if (projectId === '') return
  store.setDefaultProject(projectId)
  showToast(`默认项目:${store.projects.find(item => item.id === projectId)?.name ?? projectId}`)
}

// 供工作树管理等面板按 id 打开卡片（并行运行，无需也不切换项目）。
async function openCardById(cardId: string): Promise<void> {
  const cached = store.board?.cards.find(item => item.id === cardId)
  const card = cached ?? (await api.card(cardId)).card
  openCard(card, null)
}

function openCardSession(card: Card): void {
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
  overlays.closeLayer(index)
}

function closeAllCardLayers(): void {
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

async function releaseWithVersion(): Promise<void> {
  const version = window.prompt('发布版本号（可选，例如 v1.2.0）', '') ?? ''
  await projectAction(() => store.releaseProject(version))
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
function handleProjectAction(action: 'review' | 'toggle-status' | 'archive' | 'set-active' | 'git', projectId: string): void {
  const project = store.projects.find(item => item.id === projectId)
  if (project === undefined) return
  if (action === 'set-active') {
    store.setDefaultProject(projectId)
    showToast(`默认项目:${project.name}`)
    return
  }
  if (action === 'review') {
    ui.pendingProjectReview = project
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

function openTerminal(projectId?: string | null, cwd?: string): void {
  const target = typeof projectId === 'string' ? projectId : store.defaultProjectId
  if (target === null) return
  ui.mobileDockOpen = false
  windowsStore.openTerminal(target, cwd)
}

// 坞里的「新终端」：先让用户自选启动目录（缺省指向默认项目路径），再开窗。
// 右键卡片/项目菜单的「在项目终端中打开」仍直接用项目路径，不走选择器。
function openTerminalWithPicker(): void {
  if (store.defaultProjectId === null) return
  terminalPickerOpen.value = true
}

function confirmTerminalPath(path: string): void {
  terminalPickerOpen.value = false
  openTerminal(store.defaultProjectId, path)
}

function requestToolLaunch(kind: 'terminal' | 'agent', projectId?: string | null): void {
  if (typeof projectId === 'string' && projectId !== '') ui.toolProjectId = projectId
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
  const target = typeof projectId === 'string' ? projectId : store.defaultProjectId
  if (target === null) return
  ui.mobileDockOpen = false
  windowsStore.openAgent(target, initialCardId, options)
}

function openRequirementAgent(): void {
  // 需求入口先进入 Agent GUI；优先选择非归档的活跃项目。
  const preferred = store.projects.find(item => item.id === store.defaultProjectId && item.status !== 'archived')
    ?? store.projects.find(item => item.status !== 'archived')
  if (preferred === undefined) {
    showToast('当前没有活跃项目，请先恢复或添加项目', 'error')
    return
  }
  openAgent(preferred.id)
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

function openDocumentReview(reviewId?: string): void {
  if (ui.knowledgeOpen) ui.knowledgeOpen = false
  ui.openDocumentReview(reviewId)
  overlays.openPanel('review')
}

function closeDocumentReviewPanel(): void {
  ui.closeDocumentReview()
  overlays.closePanel()
}

function openKnowledgePanel(): void {
  if (!store.defaultProjectId) return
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
  if (target === 'dev') {
    ui.pendingDevelopmentMove = { card, ...(beforeCardId === undefined ? {} : { beforeCardId }) }
    return
  }
  await store.moveCard(cardId, target, { ...(beforeCardId === undefined ? {} : { beforeCardId }) })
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
const worktreeManagerOpen = ref(false)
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

      <div v-if="store.board" class="status-chips" role="group" aria-label="看板状态">
        <div class="status-chip" title="待开发卡片">
          <span class="status-chip-label">待开发</span>
          <span class="status-chip-value">{{ readyCount }}</span>
        </div>
        <button ref="queueButton" class="status-chip is-queue" type="button" title="查看执行队列" aria-label="查看执行队列" :aria-expanded="queueOpen" @click="toggleQueue">
          <span class="status-chip-label"><Activity :size="12" /> 执行中</span>
          <span class="status-chip-value">{{ queueRunningCount }}<em v-if="queuePendingCount > 0">+{{ queuePendingCount }}</em></span>
        </button>
        <div v-if="approvalCount > 0" class="status-chip is-review" title="待审阅卡片">
          <span class="status-chip-label">待审阅</span>
          <span class="status-chip-value">{{ approvalCount }}</span>
        </div>
      </div>

      <div class="topbar-flex" />

      <div v-if="moduleOptions.length>1" class="topbar-project-filter">
        <AppSelect v-model="moduleFilter" :options="moduleOptions" aria-label="按仓库、模块、角色或负责人筛选" />
      </div>
      <div v-if="store.projects.length > 1" class="topbar-project-filter">
        <AppSelect
          v-model="filterProjectId"
          :options="projectFilterOptions"
          aria-label="按项目筛选看板卡片"
        />
      </div>

      <span v-if="store.projects.length > 1" class="topbar-divider" aria-hidden="true" />

      <div class="topbar-launch-group">
        <button
          v-if="store.projects.length"
          class="topbar-terminal-btn"
          type="button"
          title="在当前项目新建终端"
          aria-label="新建终端"
          @click="requestToolLaunch('terminal', store.defaultProjectId)"
        >
          <TerminalSquare :size="14" />
          <span>终端</span>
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
        <button class="tool-button" type="button" title="打开知识库" aria-label="知识库" :disabled="!store.defaultProjectId" @click="openKnowledgePanel"><BookOpenText :size="16" /></button>
        <button class="tool-button" type="button" title="文档审阅" aria-label="文档审阅" @click="openDocumentReview()"><FileSearch :size="16" /></button>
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
              <button v-if="store.projects.length" type="button" role="menuitem" class="mobile-only-menu-item" @click="moreMenuOpen = false; openAgent(store.defaultProjectId)">
                <Bot :size="15" />
                <span>新建任务会话</span>
              </button>
              <button v-if="store.projects.length" type="button" role="menuitem" class="mobile-only-menu-item" @click="moreMenuOpen = false; openTerminalWithPicker()">
                <TerminalSquare :size="15" />
                <span>新建终端</span>
              </button>
              <button v-if="store.defaultProjectId" type="button" role="menuitem" @click="moreMenuOpen = false; systemOpen = true">
                <GitBranch :size="15" /><span>多仓库与重构</span>
              </button>
              <button v-if="store.defaultProjectId" type="button" role="menuitem" @click="moreMenuOpen = false; collaboration = {project:store.defaultProjectId}">
                <GitBranch :size="15" /><span>多 Agent 协同</span>
              </button>
              <button type="button" role="menuitem" @click="moreMenuOpen = false; ui.archivedCardsOpen = true">
                <ArchiveRestore :size="15" />
                <span>卡片归档</span>
              </button>
              <button type="button" role="menuitem" @click="moreMenuOpen = false; worktreeManagerOpen = true">
                <GitBranch :size="15" />
                <span>工作树管理</span>
              </button>
              <button
                v-if="releaseCount > 0"
                type="button"
                role="menuitem"
                :disabled="ui.projectActionBusy"
                @click="moreMenuOpen = false; releaseWithVersion()"
              >
                <Rocket :size="15" />
                <span>发布本批 {{ releaseCount }} 张卡片</span>
              </button>
              <button v-if="store.defaultProjectId" type="button" role="menuitem" @click="moreMenuOpen = false; refreshBoard()">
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
          v-if="approvalBadgeCount > 0"
          class="notification-button"
          type="button"
          aria-label="打开通知"
          title="通知"
          @click="ui.notificationsOpen = true"
        >
          <Bell :size="16" />
          <span>{{ approvalBadgeCount }}</span>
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

      <section v-if="store.board && store.projects.length" class="board-stage">
        <div class="board-scroll" :style="{ '--col-width': ui.columnWidthPx }" @wheel="onBoardWheel">
          <nav ref="mobileColumnTabsEl" class="mobile-column-tabs" aria-label="看板列">
            <button
              v-for="column in store.board.columns"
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
              v-for="column in store.board.columns"
              :key="column.id"
              :column="column"
              :cards="cardsByColumn.get(column.key) ?? []"
              :board-cards="store.board?.cards ?? []"
              :moving-cards="store.movingCards"
              :can-move="store.canMove"
              :all-columns="store.board.columns"
              :projects="store.projects"
              :mobile-active="ui.mobileColumn === column.key"
              :card-activity="store.board.cardActivity"
              :active-project-id="store.defaultProjectId"
              :releasing-version-id="versionReleasingId"
              @move="requestMove"
              @open="(card, anchor, force) => openCard(card, anchor, force)"
              @open-session="openCardSession"
              @open-tool="openProjectTool"
              @archive="archiveCard"
              @project-action="handleProjectAction"
              @add-project="ui.createProjectOpen = true"
              @quick-add="quickAddCard"
              @add-requirement="openRequirementAgent"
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

      <section v-else-if="!store.loading" class="empty-workspace">
        <div class="empty-workspace-card">
          <span class="empty-mark"><Wind :size="22" /></span>
          <div class="empty-workspace-head">
            <h1>接入你的第一个项目仓库</h1>
            <p class="empty-desc">以本地代码仓与多 CLI Agent 协同驱动，让需求、实现、验证与发布在同一条流水线上清晰流转。</p>
          </div>
          <ol class="empty-flow-steps" aria-label="工作流阶段">
            <li><i data-stage="ready" />待开发</li>
            <li class="empty-flow-arrow" aria-hidden="true">→</li>
            <li><i data-stage="dev" />开发中</li>
            <li class="empty-flow-arrow" aria-hidden="true">→</li>
            <li><i data-stage="test" />测试中</li>
            <li class="empty-flow-arrow" aria-hidden="true">→</li>
            <li><i data-stage="release" />待发布</li>
          </ol>
          <div class="empty-workspace-actions">
            <button class="button button-primary empty-primary-btn" type="button" @click="ui.createProjectOpen = true">
              <FolderPlus :size="16" /> 接入项目仓库
            </button>
            <button class="button button-secondary" type="button" @click="ui.settingsOpen = true">
              <Settings :size="15" /> 配置默认 CLI 与模型
            </button>
          </div>
        </div>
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
        v-for="window in terminalWindowViews"
        :key="window.id"
        type="button"
        :class="{ minimized: window.minimized, shown: !window.minimized }"
        :title="`${window.minimized ? '恢复' : '聚焦'}终端：${store.projects.find(item => item.id === window.projectId)?.name ?? ''}`"
        @click="windowsStore.focus('terminal', window.id)"
      ><TerminalSquare :size="13" />T{{ window.index + 1 }}</button>
      <button
        v-for="window in agentWindowViews"
        :key="window.id"
        type="button"
        :class="{ minimized: window.minimized, shown: !window.minimized }"
        :title="`${window.minimized ? '恢复' : '聚焦'} Agent GUI：${store.projects.find(item => item.id === window.projectId)?.name ?? ''}`"
        @click="windowsStore.focus('agent', window.id)"
      ><Bot :size="13" />A{{ window.index + 1 }}</button>
    </nav>
    <footer v-if="store.projects.length" class="mobile-tool-sheet" :class="{ 'sheet-open': ui.mobileDockOpen }" aria-label="执行工作区">
      <nav class="sheet-sessions" aria-label="已打开的执行窗口">
        <button
          v-for="window in terminalWindowViews"
          :key="window.id"
          type="button"
          :class="{ minimized: window.minimized, shown: !window.minimized }"
          @click="windowsStore.focus('terminal', window.id)"
        ><TerminalSquare :size="14" /><span>{{ store.projects.find(item => item.id === window.projectId)?.name }} · T{{ window.index + 1 }}</span></button>
        <button
          v-for="window in agentWindowViews"
          :key="window.id"
          type="button"
          :class="{ minimized: window.minimized, shown: !window.minimized }"
          @click="windowsStore.focus('agent', window.id)"
        ><Bot :size="14" /><span>{{ store.projects.find(item => item.id === window.projectId)?.name }} · A{{ window.index + 1 }}</span></button>
        <button type="button" @click="openTerminalWithPicker"><TerminalSquare :size="14" /><span>新终端</span></button>
        <button type="button" @click="openAgent(store.defaultProjectId)"><Bot :size="14" /><span>新任务会话</span></button>
      </nav>
    </footer>
    <nav
      v-if="terminalWindowViews.length + agentWindowViews.length > 0"
      class="mobile-session-bar"
      aria-label="后台运行中的会话"
    >
      <button
        v-for="window in agentWindowViews"
        :key="`mob-a-${window.id}`"
        type="button"
        class="mobile-session-chip"
        :class="{ active: !window.minimized }"
        @click="windowsStore.focus('agent', window.id)"
      >
        <Bot :size="13" />
        <span>{{ store.projects.find(item => item.id === window.projectId)?.name ?? 'Agent' }} · A{{ window.index + 1 }}</span>
      </button>
      <button
        v-for="window in terminalWindowViews"
        :key="`mob-t-${window.id}`"
        type="button"
        class="mobile-session-chip"
        :class="{ active: !window.minimized }"
        @click="windowsStore.focus('terminal', window.id)"
      >
        <TerminalSquare :size="13" />
        <span>{{ store.projects.find(item => item.id === window.projectId)?.name ?? '终端' }} · T{{ window.index + 1 }}</span>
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
    <!-- 项目接入向导的常驻挂载点：入口在项目列「添加项目」卡片与空态页。 -->
    <CreateProjectDialog v-model:open="ui.createProjectOpen" :create-project="createProject" hide-trigger />
    <!-- 版本容器弹窗：入口在待发布列的「创建新版本」触发卡。 -->
    <!-- 版本容器弹窗：入口在待发布列的「创建新版本」触发卡，可选目标项目。 -->
    <!-- 新终端启动目录选择器：坞里「新终端」的必经一步，缺省指向默认项目路径。 -->
    <DirectoryPickerDialog
      v-model:open="terminalPickerOpen"
      title="选择终端启动目录"
      eyebrow="TERMINAL DIRECTORY"
      :initial-path="store.defaultProject?.path"
      confirm-label="在此目录打开终端"
      @confirm="confirmTerminalPath"
    />
    <CreateVersionDialog
      v-model:open="createVersionOpen"
      :projects="store.projects"
      :active-project-id="store.defaultProjectId"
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
      v-bind="layer.side === undefined ? {} : { preferredSide: layer.side }"
      :project-name="store.projects.find(project => project.id === layer.card.projectId)?.name ?? '未知项目'"
      :projects="store.projects"
      :default-project-id="store.defaultProjectId"
      @close="closeCardLayer(index)"
      @set-active="projectSetActive"
      @open-agent="openCardSession"
      @changed="refreshBoard"
      @open-subtask="(card, anchor, side) => openSubtask(card, anchor, side, index)"
      @open-document="openDocumentReview"
      @move="(cardId, target) => { closeAllCardLayers(); requestMove(cardId, target) }"
    />
    <KnowledgePanel
      v-if="ui.knowledgeOpen && store.defaultProjectId"
      :project-id="store.defaultProjectId"
      :card-id="store.board?.cards.find(card => card.projectId === store.defaultProjectId && card.type === 'project')?.id ?? null"
      @close="closeKnowledgePanel"
    />
    <TerminalPanel
      v-for="window in terminalWindowViews"
      :key="window.id"
      :projects="store.projects"
      :initial-project-id="window.projectId"
      :session-id="window.sessionId"
      :cwd="window.cwd"
      :window-index="window.index"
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
      :layer="window.layer"
      :initial-card-id="window.initialCardId"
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
      :default-project-id="store.defaultProjectId"
      :initial-review-id="ui.initialDocumentReviewId"
      @close="closeDocumentReviewPanel"
      @changed="refreshBoard"
    />
    <NotificationPanel
      v-if="ui.notificationsOpen"
      :memos="memoNotifications"
      @close="ui.notificationsOpen = false"
      @open="openNotification"
      @changed="refreshBoard"
    />
    <ArchivedCardsPanel
      v-if="ui.archivedCardsOpen"
      :projects="store.projects"
      :default-project-id="store.defaultProjectId"
      @close="ui.archivedCardsOpen = false"
      @changed="refreshBoard"
    />
    <SystemDialog v-if="systemOpen && store.defaultProjectId" :initial="store.defaultProjectId" @close="systemOpen=false" />
    <CollaborationDialog v-if="collaboration" :initial="collaboration" @close="collaboration = null" />
    <SettingsDialog
      v-if="ui.settingsOpen"
      @close="ui.settingsOpen = false"
    />
    <GlobalAgentDrawer
      :open="ui.globalAgentOpen"
      :projects="store.projects"
      :cards="store.board?.cards ?? []"
      :default-project-id="store.defaultProjectId"
      @close="ui.globalAgentOpen = false"
      @changed="refreshBoard"
      @toast="showToast"
    />
    <WorktreeManagerDialog
      v-if="worktreeManagerOpen"
      @close="worktreeManagerOpen = false"
      @changed="refreshBoard"
      @open-card="cardId => { worktreeManagerOpen = false; openCardById(cardId) }"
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
      :initial-project-id="ui.toolProjectId || store.defaultProjectId"
      @cancel="ui.pendingToolLaunch = null"
      @launch="confirmToolLaunch"
    />
  </div>
</template>

<style scoped>
.status-chip.is-review {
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
  flex: none;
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

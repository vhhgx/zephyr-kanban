<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { DatePicker, parseDate, type DatePickerValueChangeDetails } from '@ark-ui/vue/date-picker'
import {
  Bot,
  Archive,
  Activity,
  AlignLeft,
  ArrowRightLeft,
  Bug,
  Calendar,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  CircleStop,
  FileSearch,
  FileText,
  Flag,
  FolderKanban,
  GitBranch,
  History,
  ImagePlus,
  Link2,
  ListTodo,
  Maximize2,
  Minimize2,
  MessageSquarePlus,
  MoreHorizontal,
  Paperclip,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  Sparkles,
  StickyNote,
  Tag,
  Tags,
  UserRound,
  Trash2,
  X,
} from '@lucide/vue'
import type { AgentEvent, Card, CardPriority, ChecklistItem, ColumnKey, Execution, Project } from '@zephyr-kanban/core'
import { cardCode } from '../card-code.ts'
import RetryWithAdapterDialog from './RetryWithAdapterDialog.vue'
import AppSelect from './AppSelect.vue'
import { api, type CardDetail } from '../api/client.ts'
import { uuid } from '../uuid.ts'

const props = defineProps<{
  card: Card
  projectName?: string
  projects?: readonly Project[]
  currentProjectId?: string | null
  anchor?: HTMLElement | null
  layerIndex?: number
  preferredSide?: 'left' | 'right'
}>()
const emit = defineEmits<{
  close: []
  changed: []
  openSubtask: [card: Card, anchor: HTMLElement, side: 'left' | 'right']
  openDocument: [reviewId: string]
  move: [cardId: string, target: ColumnKey]
  setActive: [projectId: string]
}>()

const projectPath = computed(() => props.projects?.find(project => project.id === props.card.projectId)?.path ?? null)
const isOperatingProject = computed(() => props.currentProjectId === props.card.projectId)

const detail = ref<CardDetail | null>(null)
const title = ref('')
const body = ref('')
const priority = ref<CardPriority>('none')
const tags = ref('')
const dueDate = ref('')
const comment = ref('')
const rejection = ref('')
const newChecklistTitle = ref('')
const newSubtaskTitle = ref('')
const subtaskCreateOpen = ref(false)
const subtaskMenu = ref<{ subtask: Card; x: number; y: number } | null>(null)
const subtaskMenuEl = ref<HTMLElement | null>(null)
const tagPickerQuery = ref('')
const tagPickerSelection = ref<string[]>([])
const tagPool = ref<readonly string[]>([])
const busy = ref(false)
const error = ref<string | null>(null)
const allowedTargets = ref<readonly ColumnKey[]>([])
const columnNames = ref<Record<string, string>>({})
const commentImageInput = ref<HTMLInputElement | null>(null)
const detailScroll = ref<HTMLElement | null>(null)
const titleEditor = ref<HTMLElement | null>(null)
const bodyEditor = ref<HTMLElement | null>(null)
const newChecklistInput = ref<HTMLInputElement | null>(null)
const newSubtaskInput = ref<HTMLInputElement | null>(null)
const tagPickerEl = ref<HTMLElement | null>(null)
const tagPickerInput = ref<HTMLInputElement | null>(null)
const moreButton = ref<HTMLButtonElement | null>(null)
const moreMenu = ref<HTMLElement | null>(null)
const flagButton = ref<HTMLButtonElement | null>(null)
const expanded = ref(false)
const tagPickerOpen = ref(false)
const moreMenuOpen = ref(false)
const flagMenuOpen = ref(false)
const moreMenuPosition = ref({ top: 0, left: 0 })
const tagPickerPosition = ref({ top: 0, left: 0 })
const viewport = ref({ width: window.innerWidth, height: window.innerHeight })
const positionRevision = ref(0)

const canReview = computed(() => detail.value?.card.columnKey === 'review'
  || (detail.value?.card.type === 'acceptance' && detail.value.card.columnKey === 'test'))
const activeExecution = computed(() => detail.value?.executions.some(item => item.status === 'pending' || item.status === 'running') ?? false)

// 动态 = Agent 执行 + 人工变更 + 状态流转，按时间倒序合并；浮窗内只展示前 3 条。
interface ActivityItem {
  readonly key: string
  readonly kind: 'agent' | 'change' | 'transition'
  readonly time: number
  readonly title: string
  readonly detailText: string
  readonly status: string | null
}

const EXECUTION_STATUS_LABELS: Record<string, string> = {
  pending: '排队中',
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}

const ACTOR_LABELS: Record<string, string> = { human: '开发者', agent: 'Agent', system: '系统' }
const TRIGGER_LABELS: Record<string, string> = { manual: '手动', drag: '拖拽', automatic: '自动' }
const CHANGE_ACTION_LABELS: Record<string, string> = {
  'card.created': '创建了卡片',
  'card.updated': '更新了字段',
  'checklist.added': '添加了 Checklist',
  'checklist.updated': '更新了 Checklist',
  'checklist.deleted': '删除了 Checklist',
  'card.reordered': '调整了排序',
  'card.archived': '归档了卡片',
  'card.restored': '恢复了卡片',
  'subtask.followed_parent': '跟随父卡移动',
}

function columnName(key: string): string {
  return columnNames.value[key] ?? key
}

const latestExecution = computed(() => {
  const executions = detail.value?.executions ?? []
  return [...executions].sort((a, b) => b.startedAt - a.startedAt)[0] ?? null
})
const failedExecution = computed(() => (latestExecution.value?.status === 'failed' ? latestExecution.value : null))
// 进程退出码为 0 但内容报告失败（如沙箱拒绝写入）时，状态是 succeeded 而非 failed，
// 所以“重试”不能只绑 failed：dev 列且当前无执行时始终允许重新执行。
const canRetry = computed(() => (detail.value?.card.columnKey ?? props.card.columnKey) === 'dev'
  && !activeExecution.value
  && (detail.value?.executions.length ?? 0) > 0)
// bwrap 沙箱故障的特征文本（内容级，可能出现在 succeeded 的执行里）。
const sandboxIssue = computed(() => (latestExecution.value?.resultSummary ?? '').includes('bwrap'))

// 待审阅卡：正文是 Agent 产出的审阅文档，按 Markdown 只读渲染，不提供 Todo 转换。
const isReviewCard = computed(() => (detail.value?.card.columnKey ?? props.card.columnKey) === 'review')
const canConvertRequirement = computed(() => detail.value?.card.type === 'requirement' && detail.value.card.columnKey === 'backlog' && detail.value.card.body.trim().length > 0)
const renderedBody = ref('')
const selectionQuote = ref<{ quote: string; x: number; y: number } | null>(null)
const selectionComment = ref('')
const selectionCommentInput = ref<HTMLTextAreaElement | null>(null)

watch(body, async value => {
  if (!isReviewCard.value || value.trim() === '') {
    renderedBody.value = ''
    return
  }
  try {
    renderedBody.value = await api.renderMarkdown(value)
  } catch {
    renderedBody.value = ''
  }
}, { immediate: true })

function captureBodySelection(): void {
  const selection = window.getSelection()
  const quote = selection?.toString().trim() ?? ''
  if (selection === null || selection.rangeCount === 0 || quote.length < 2) return
  const rect = selection.getRangeAt(0).getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  selectionQuote.value = {
    quote,
    x: Math.round(Math.max(12, Math.min(rect.left, viewport.value.width - 304))),
    y: Math.round(Math.min(rect.bottom + 8, viewport.value.height - 210)),
  }
  selectionComment.value = ''
  void nextTick(() => selectionCommentInput.value?.focus())
}

async function submitSelectionComment(): Promise<void> {
  const quote = selectionQuote.value?.quote ?? ''
  const note = selectionComment.value.trim()
  selectionQuote.value = null
  window.getSelection()?.removeAllRanges()
  if (quote === '' || note === '') return
  await action(() => api.addComment(props.card.id, `> ${quote}\n\n${note}`).then(() => undefined))
}

// 「换 CLI 重试」：失败执行可用其它 CLI 重新执行（配额打满等场景）
const retryAdapterOpen = ref(false)

async function onRetriedWithAdapter(): Promise<void> {
  retryAdapterOpen.value = false
  await load()
  emit('changed')
}

async function retryExecution(): Promise<void> {
  // 需求池卡片重试只续对话；不带 conversationOnly 会触发 draft_requirement 把卡送进待审阅。
  await action(() => api.continueCard(props.card.id, { conversationOnly: true }).then(() => undefined))
}

const activityItems = computed<readonly ActivityItem[]>(() => {
  const current = detail.value
  if (current === null) return []
  const items: ActivityItem[] = [
    ...current.executions.map(execution => ({
      key: `execution:${execution.id}`,
      kind: 'agent' as const,
      time: execution.startedAt,
      title: `${execution.adapterType} 执行`,
      // 正在执行的条目展示实时流式输出。
      detailText: (execution.status === 'pending' || execution.status === 'running') && liveOutput.value !== ''
        ? liveOutput.value
        : execution.resultSummary || 'Agent 正在执行，等待结果。',
      status: execution.status,
    })),
    ...current.changes.map(change => ({
      key: `change:${change.id}`,
      kind: 'change' as const,
      time: change.createdAt,
      title: `${ACTOR_LABELS[change.actor] ?? change.actor} · ${CHANGE_ACTION_LABELS[change.action] ?? change.action}`,
      detailText: '',
      status: null,
    })),
    ...current.transitions.map(transition => ({
      key: `transition:${transition.id}`,
      kind: 'transition' as const,
      time: transition.createdAt,
      title: `${TRIGGER_LABELS[transition.triggeredBy] ?? transition.triggeredBy}移动卡片`,
      detailText: `${columnName(transition.fromColumnKey)} → ${columnName(transition.toColumnKey)}`,
      status: null,
    })),
  ]
  return items.sort((a, b) => b.time - a.time)
})

const activityPreview = computed(() => activityItems.value.slice(0, 3))
const activityOpen = ref(false)
// 点击动态条目查看完整输出（成功/失败统一，避免长文撑爆面板）。
// 与二级任务浮窗同款：贴在面板左侧或右侧，Markdown 渲染，执行中实时流式更新。
const activityDetail = ref<ActivityItem | null>(null)
const activityDetailHtml = ref('')
let detailRenderTimer: ReturnType<typeof setTimeout> | undefined

function scheduleDetailRender(text: string): void {
  if (detailRenderTimer !== undefined) clearTimeout(detailRenderTimer)
  detailRenderTimer = setTimeout(() => {
    detailRenderTimer = undefined
    void api.renderMarkdown(text)
      .then(html => { activityDetailHtml.value = html })
      .catch(() => { /* 渲染失败保留上一次内容 */ })
  }, 240)
}

function openActivityDetail(item: ActivityItem): void {
  if (item.detailText === '') return
  activityDetail.value = item
  scheduleDetailRender(item.detailText)
}

// 卡片浮窗内订阅该项目的执行事件：正在执行的卡片实时追加 Agent 输出。
const liveOutput = ref('')
let eventSocket: WebSocket | null = null

function connectLiveEvents(): void {
  eventSocket = api.eventSocket(props.card.projectId)
  eventSocket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data)) as {
      type?: string
      cardId?: string
      payload?: AgentEvent | Execution
    }
    if (message.type === 'agent' && message.cardId === props.card.id) {
      const payload = message.payload as AgentEvent
      if (payload.type === 'stdout') {
        liveOutput.value += payload.text
        // 详情浮窗正在展示这条执行时同步刷新渲染。
        if (activityDetail.value?.status === 'running' || activityDetail.value?.status === 'pending') {
          scheduleDetailRender(liveOutput.value)
        }
      }
      return
    }
    // 执行状态落盘（开始/成功/失败/取消）时静默刷新详情。
    if (message.type === 'execution') void load()
  })
}

function disconnectLiveEvents(): void {
  eventSocket?.close()
  eventSocket = null
}

// 动态小浮窗：沿用锚定浮窗的左右侧规则，高度自适应内容、上限 70% 视口。
function computeSidePopoverStyle(width: number): Record<string, string> {
  void positionRevision.value
  const resolvedWidth = Math.min(width, Math.max(0, viewport.value.width - 24))
  const maxHeight = Math.max(1, Math.round(viewport.value.height * 0.7))
  const zIndex = 31 + (props.layerIndex ?? 0) * 3
  const rect = detailPanelElement()?.getBoundingClientRect()
  if (rect === undefined) {
    return { top: '40px', right: '12px', width: `${Math.round(resolvedWidth)}px`, maxHeight: `${maxHeight}px`, zIndex: String(zIndex) }
  }
  const useRight = viewport.value.width - rect.right - 12 >= resolvedWidth
  const left = useRight ? rect.right + 8 : Math.max(12, rect.left - resolvedWidth - 8)
  const top = Math.min(Math.max(12, rect.top), Math.max(12, viewport.value.height - maxHeight - 12))
  return {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    width: `${Math.round(resolvedWidth)}px`,
    maxHeight: `${maxHeight}px`,
    zIndex: String(zIndex),
  }
}

const activityPopoverStyle = computed(() => computeSidePopoverStyle(360))
const activityDetailStyle = computed(() => computeSidePopoverStyle(460))

function toggleActivityPopover(): void {
  activityOpen.value = !activityOpen.value
}
const todoMode = computed(() => (detail.value?.checklist.length ?? 0) > 0)

// 滴答式顶栏：旗帜颜色跟随优先级（无=灰 / 低=蓝 / 中=橙 / 高=红）。
const PRIORITY_COLORS: Record<CardPriority, string> = { none: '#9aa29c', low: '#5b87b8', medium: '#e8a13d', high: '#c14a43' }
const PRIORITY_LABELS: Record<CardPriority, string> = { none: '无优先级', low: '低优先级', medium: '中优先级', high: '高优先级' }
const priorityOptions = (['high', 'medium', 'low', 'none'] as const)
  .map(value => ({ value, label: PRIORITY_LABELS[value], color: PRIORITY_COLORS[value] }))
const flagColor = computed(() => PRIORITY_COLORS[priority.value])
// 顶部工具条的优先级下拉（label 沿用原生 option 的短文案，与 priorityOptions 的长文案区分）。
const PRIORITY_SELECT_OPTIONS: readonly { value: CardPriority; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
]
// AppSelect 的 v-model 是 string，这里用 computed 桥接回窄类型。
const priorityModel = computed<string>({
  get: () => priority.value,
  set: value => { priority.value = value as CardPriority },
})
const columnOptions = computed(() => {
  const current = detail.value?.card.columnKey ?? props.card.columnKey
  return [{ value: current, label: current }, ...allowedTargets.value.map(target => ({ value: target, label: target }))]
})
const dueDateLabel = computed(() => {
  if (dueDate.value === '') return '设置日期'
  const parts = dueDate.value.split('-')
  return `${Number(parts[1])}月${Number(parts[2])}日`
})
// 顶栏左侧只是类型标识，不可交互；图标与看板卡片（CardItem）保持同一映射。
const CARD_TYPE_META: Record<Card['type'], { label: string; icon: typeof FolderKanban }> = {
  project: { label: '项目', icon: FolderKanban },
  requirement: { label: '需求', icon: FileText },
  feature: { label: '功能', icon: Sparkles },
  bug: { label: '缺陷', icon: Bug },
  task: { label: '任务', icon: CircleDot },
  acceptance: { label: '验收', icon: CheckCheck },
  memo: { label: '备忘', icon: StickyNote },
}
const cardTypeMeta = computed(() => CARD_TYPE_META[props.card.type])
const dueDateModel = computed(() => (dueDate.value === '' ? [] : [parseDate(dueDate.value)]))
const tagList = computed(() => tags.value.split(',').map(item => item.trim()).filter(Boolean))
// 标签选择器：搜索过滤全部已用标签；勾选状态以 tagPickerSelection 暂存，确定时一次性保存。
const tagPickerCandidates = computed(() => {
  const query = tagPickerQuery.value.trim().toLowerCase()
  return tagPool.value.filter(tag => query === '' || tag.toLowerCase().includes(query))
})
const tagPickerCanCreate = computed(() => {
  const query = tagPickerQuery.value.trim()
  return query !== '' && !tagPool.value.includes(query)
})
const panelStyle = computed(() => {
  void positionRevision.value
  const level = props.layerIndex ?? 0
  const availableWidth = Math.max(0, viewport.value.width - 24)
  // TickTick-style task popovers stay compact and sit directly beside the card.
  const desiredWidth = Math.min(level === 0 ? 500 : level === 1 ? 460 : 430, availableWidth)
  const zIndex = 30 + level * 3
  const viewportHeight = Math.max(0, viewport.value.height)
  const maxPanelHeight = Math.max(1, Math.round(viewportHeight * 0.7))
  const edgeGap = 12
  const topSafeArea = 40
  const bottomDockHeight = document.querySelector<HTMLElement>('.tools-dock, .mobile-tool-sheet')
    ?.getBoundingClientRect().height ?? 0
  const bottomSafeArea = topSafeArea + bottomDockHeight
  if (expanded.value) return { width: `${Math.min(1120, availableWidth)}px`, zIndex: String(zIndex) }
  const rect = props.anchor?.getBoundingClientRect()
  if (rect === undefined) {
    return {
      top: `${topSafeArea}px`,
      left: `${Math.max(12, viewport.value.width - desiredWidth - 18)}px`,
      width: `${desiredWidth}px`,
      maxHeight: `${maxPanelHeight}px`,
      zIndex: String(zIndex),
    }
  }
  const rightCandidate = rect.right + edgeGap
  const rightSpace = Math.max(0, viewport.value.width - rightCandidate - 12)
  const leftSpace = Math.max(0, rect.left - edgeGap - 12)
  // Never place a desktop popover over its anchor. If neither side can fit
  // the preferred width, use the roomier side and let the panel shrink.
  const useRight = props.preferredSide !== undefined
    ? props.preferredSide === 'right'
    : rightSpace >= desiredWidth || rightSpace >= leftSpace
  const width = Math.max(1, Math.min(desiredWidth, useRight ? rightSpace : leftSpace))
  const left = useRight
    ? rightCandidate
    : Math.max(12, rect.left - edgeGap - width)
  // Keep the panel's top edge aligned with the card whenever possible. When
  // the card is too low for a 70vh panel, lift the panel until its bottom has
  // the same safe margin instead of starting it at the card's bottom edge.
  const latestTop = Math.max(topSafeArea, viewportHeight - maxPanelHeight - bottomSafeArea)
  const top = Math.min(Math.max(topSafeArea, rect.top), latestTop)
  const constrainedHeight = Math.min(maxPanelHeight, Math.max(1, viewportHeight - top - bottomSafeArea))
  return {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    maxHeight: `${Math.round(constrainedHeight)}px`,
    zIndex: String(zIndex),
  }
})

function dateValue(timestamp: number | null): string {
  if (timestamp === null) return ''
  const date = new Date(timestamp)
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 10)
}

// 正文与验收标准共用一个编辑区：以“验收标准：xxx”行声明验收标准。
// 存储时拆回 body / acceptanceCriteria 两个字段；展示时再拼回正文末尾。
const CRITERIA_LINE = /^验收标准[：:]\s*/

function splitBodyCriteria(text: string): { body: string; criteria: string } {
  const lines = text.split('\n')
  const index = lines.findIndex(line => CRITERIA_LINE.test(line.trimStart()))
  if (index < 0) return { body: text.replace(/\n+$/, ''), criteria: '' }
  const line = lines[index]!.trimStart()
  const criteria = line.replace(CRITERIA_LINE, '').trim()
  lines.splice(index, 1)
  return { body: lines.join('\n').replace(/\n+$/, ''), criteria }
}

function composeBodyCriteria(bodyText: string, criteria: string): string {
  if (criteria === '') return bodyText
  const base = bodyText.replace(/\n+$/, '')
  return base === '' ? `验收标准：${criteria}` : `${base}\n\n验收标准：${criteria}`
}

function syncForm(): void {
  if (detail.value === null) return
  const card = detail.value.card
  // 项目卡的标题跟随项目当前名称，不作为可编辑字段。
  title.value = card.type === 'project' ? (props.projectName ?? card.title) : card.title
  body.value = composeBodyCriteria(card.body, card.acceptanceCriteria)
  priority.value = card.priority
  tags.value = card.tags.join(', ')
  dueDate.value = dateValue(card.dueAt)
  void nextTick(syncEditableDom)
}

function syncEditableDom(): void {
  if (titleEditor.value !== null && document.activeElement !== titleEditor.value) {
    titleEditor.value.innerText = title.value
  }
  if (bodyEditor.value !== null && document.activeElement !== bodyEditor.value) {
    bodyEditor.value.innerText = body.value
  }
}

function updateEditable(field: 'title' | 'body', event: Event): void {
  const element = event.currentTarget as HTMLElement
  if (field === 'title') {
    const normalized = element.innerText.replace(/[\r\n]+/g, ' ').slice(0, 240)
    title.value = normalized
    if (element.innerText !== normalized) element.innerText = normalized
    return
  }
  body.value = element.innerText.slice(0, 65_536)
}

function detailPanelElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.detail-panel[data-card-detail-id="${props.card.id}"]`)
}

// 评论里的图片以 ![name](data:...) 形式存储；渲染时拆成文本段 + 图片，不走 markdown 渲染。
interface CommentPart {
  readonly kind: 'text' | 'image'
  readonly text: string
  readonly alt: string
}

function commentParts(body: string): readonly CommentPart[] {
  const parts: CommentPart[] = []
  let cursor = 0
  for (const match of body.matchAll(/!\[([^\]]*)\]\((data:image\/[^)]+)\)/g)) {
    if (match.index > cursor) parts.push({ kind: 'text', text: body.slice(cursor, match.index), alt: '' })
    parts.push({ kind: 'image', text: match[2] ?? '', alt: match[1] ?? '' })
    cursor = match.index + match[0].length
  }
  if (cursor < body.length) parts.push({ kind: 'text', text: body.slice(cursor), alt: '' })
  return parts
}

function finishTitleEdit(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return
  event.preventDefault()
  ;(event.currentTarget as HTMLElement).blur()
}

async function load(): Promise<void> {
  error.value = null
  try {
    const [next, board] = await Promise.all([api.card(props.card.id), api.globalBoard()])
    detail.value = next
    tagPool.value = [...new Set(board.cards.flatMap(item => item.tags))]
    columnNames.value = Object.fromEntries(board.columns.map(column => [column.key, column.name]))
    allowedTargets.value = board.allowedTransitions[next.card.columnKey]
    syncForm()
    // 执行已结束（无 running/pending）时清空实时缓冲；详情浮窗跟随到最新条目。
    if (!next.executions.some(item => item.status === 'pending' || item.status === 'running')) liveOutput.value = ''
    if (activityDetail.value !== null) {
      const fresh = activityItems.value.find(item => item.key === activityDetail.value?.key)
      if (fresh !== undefined) {
        activityDetail.value = fresh
        scheduleDetailRender(fresh.detailText)
      }
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取卡片'
  }
}

async function action(operation: () => Promise<void>): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    await operation()
    await load()
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '操作失败'
  } finally {
    busy.value = false
  }
}

async function saveCard(): Promise<void> {
  const parsed = splitBodyCriteria(body.value)
  await action(async () => {
    await api.updateCard(props.card.id, {
      title: title.value,
      body: parsed.body,
      acceptanceCriteria: parsed.criteria,
      priority: priority.value,
      tags: tags.value.split(',').map(item => item.trim()).filter(Boolean),
      dueAt: dueDate.value === '' ? null : new Date(`${dueDate.value}T12:00:00`).getTime(),
    })
  })
}

async function saveEditableContent(): Promise<void> {
  const current = detail.value?.card
  if (current === undefined || busy.value) return
  if (current.type === 'project') {
    // 项目卡标题跟随项目名，只允许编辑正文。
    const parsed = splitBodyCriteria(body.value)
    if (parsed.body === current.body && parsed.criteria === current.acceptanceCriteria) return
    await action(() => api.updateCard(props.card.id, {
      body: parsed.body,
      acceptanceCriteria: parsed.criteria,
    }).then(() => undefined))
    return
  }
  const nextTitle = title.value.trim()
  if (!nextTitle) {
    title.value = current.title
    error.value = '卡片标题不能为空'
    return
  }
  const parsed = splitBodyCriteria(body.value)
  if (nextTitle === current.title && parsed.body === current.body && parsed.criteria === current.acceptanceCriteria) return
  title.value = nextTitle
  await action(() => api.updateCard(props.card.id, {
    title: nextTitle,
    body: parsed.body,
    acceptanceCriteria: parsed.criteria,
  }).then(() => undefined))
}

async function persistTags(next: readonly string[]): Promise<void> {
  const current = detail.value?.card.tags ?? []
  if (next.join('\n') === current.join('\n')) return
  await action(() => api.updateCard(props.card.id, { tags: next }).then(() => undefined))
}

function closeTagPicker(): void {
  tagPickerOpen.value = false
}

async function openTagPicker(): Promise<void> {
  closeMoreMenu()
  tagPickerSelection.value = [...tagList.value]
  tagPickerQuery.value = ''
  tagPickerOpen.value = true
  await nextTick()
  const buttonRect = moreButton.value?.getBoundingClientRect()
  const pickerRect = tagPickerEl.value?.getBoundingClientRect()
  if (buttonRect !== undefined && pickerRect !== undefined) {
    const above = buttonRect.top - pickerRect.height - 8
    tagPickerPosition.value = {
      top: Math.round(above >= 12 ? above : Math.min(buttonRect.bottom + 8, window.innerHeight - pickerRect.height - 12)),
      left: Math.round(Math.max(12, Math.min(buttonRect.right - pickerRect.width, window.innerWidth - pickerRect.width - 12))),
    }
  }
  tagPickerInput.value?.focus()
}

function toggleTagCandidate(tag: string): void {
  tagPickerSelection.value = tagPickerSelection.value.includes(tag)
    ? tagPickerSelection.value.filter(item => item !== tag)
    : [...tagPickerSelection.value, tag]
}

function createTagFromQuery(): void {
  const value = tagPickerQuery.value.trim()
  if (value === '') return
  if (!tagPickerSelection.value.includes(value)) {
    tagPickerSelection.value = [...tagPickerSelection.value, value]
  }
  tagPickerQuery.value = ''
}

function handleTagPickerEnter(): void {
  if (tagPickerQuery.value.trim() !== '') {
    createTagFromQuery()
    return
  }
  void submitTagPicker()
}

async function submitTagPicker(): Promise<void> {
  closeTagPicker()
  await persistTags(tagPickerSelection.value)
}

async function archiveCard(): Promise<void> {
  if (!window.confirm('归档这张卡片？评论、Checklist、子任务与执行历史都会保留，可从卡片归档中恢复。')) return
  busy.value = true
  error.value = null
  try {
    await api.archiveCard(props.card.id)
    emit('changed')
    emit('close')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '归档卡片失败'
  } finally { busy.value = false }
}

async function moveTo(value: string): Promise<void> {
  const target = value as ColumnKey
  if (!target) return
  if (target === 'dev') {
    emit('move', props.card.id, target)
    return
  }
  await action(() => api.moveCard(props.card.id, target, uuid()).then(() => undefined))
}

async function addComment(): Promise<void> {
  const value = comment.value.trim()
  if (value === '') return
  await action(async () => {
    await api.addComment(props.card.id, value)
    comment.value = ''
    if (commentInput.value !== null) commentInput.value.style.height = ''
  })
}

// TickTick 式评论：输入条默认隐藏，点底部「跳到评论」出现并聚焦。
const commentComposerOpen = ref(false)
const commentInput = ref<HTMLTextAreaElement | null>(null)
function autoGrowComment(event: Event): void {
  const el = event.target as HTMLTextAreaElement
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`
}
async function openComments(): Promise<void> {
  commentComposerOpen.value = true
  scrollToSection('comments')
  await nextTick()
  commentInput.value?.focus()
}

function insertCommentImage(event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (file === undefined) return
  if (!file.type.startsWith('image/')) {
    error.value = '只能插入图片文件'
    return
  }
  if (file.size > 150 * 1024) {
    error.value = '图片不能超过 150KB；较大的图片将在本地附件能力完成后支持'
    return
  }
  const reader = new FileReader()
  reader.addEventListener('load', () => {
    const data = typeof reader.result === 'string' ? reader.result : ''
    if (!data) return
    const nextComment = `${comment.value.trim()}\n\n![${file.name}](${data})`.trim()
    if (nextComment.length > 262_144) {
      error.value = '图片与现有评论合计超过 256KB，请缩小图片或先发送文字'
      return
    }
    comment.value = nextComment
  }, { once: true })
  reader.readAsDataURL(file)
  ;(event.target as HTMLInputElement).value = ''
}

async function reject(): Promise<void> {
  if (rejection.value.trim() === '') {
    error.value = '请填写返工意见'
    return
  }
  await action(async () => {
    await api.reject(props.card.id, rejection.value)
    rejection.value = ''
  })
}

async function addChecklist(): Promise<void> {
  const value = newChecklistTitle.value.trim()
  if (!value) return
  await action(async () => {
    await api.addChecklistItem(props.card.id, value)
    newChecklistTitle.value = ''
  })
  await nextTick(() => newChecklistInput.value?.focus())
}

async function toggleChecklist(item: ChecklistItem): Promise<void> {
  await action(() => api.updateChecklistItem(props.card.id, item.id, { completed: !item.completed }).then(() => undefined))
}

async function renameChecklist(item: ChecklistItem, event: Event): Promise<void> {
  const element = event.target as HTMLElement
  const value = (element.textContent ?? '').trim()
  if (value === item.title) return
  if (value === '') {
    element.textContent = item.title
    return
  }
  await action(() => api.updateChecklistItem(props.card.id, item.id, { title: value }).then(() => undefined))
}

async function addSubtask(): Promise<void> {
  const value = newSubtaskTitle.value.trim()
  if (!value) return
  await action(async () => {
    await api.addSubtask(props.card.id, value)
    newSubtaskTitle.value = ''
  })
  await nextTick(() => newSubtaskInput.value?.focus())
}

function closeSubtaskCreate(): void {
  if (newSubtaskTitle.value.trim() === '') subtaskCreateOpen.value = false
}

function openSubtaskMenu(subtask: Card, event: MouseEvent): void {
  if (subtaskMenu.value?.subtask.id === subtask.id) {
    subtaskMenu.value = null
    return
  }
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  subtaskMenu.value = { subtask, x: rect.right - 214, y: rect.bottom + 6 }
  void nextTick(() => {
    const menuRect = subtaskMenuEl.value?.getBoundingClientRect()
    if (menuRect === undefined || subtaskMenu.value === null) return
    subtaskMenu.value = {
      subtask,
      x: Math.max(8, Math.min(subtaskMenu.value.x, window.innerWidth - menuRect.width - 8)),
      y: Math.max(8, Math.min(subtaskMenu.value.y, window.innerHeight - menuRect.height - 8)),
    }
  })
}

function openSubtaskFromMenu(event: MouseEvent): void {
  const menu = subtaskMenu.value
  subtaskMenu.value = null
  if (menu !== null) openSubtask(menu.subtask, event)
}

async function setSubtaskPriority(value: CardPriority): Promise<void> {
  const menu = subtaskMenu.value
  subtaskMenu.value = null
  if (menu === null || menu.subtask.priority === value) return
  await updateSubtask(menu.subtask, { priority: value })
}

async function archiveSubtaskFromMenu(): Promise<void> {
  const menu = subtaskMenu.value
  subtaskMenu.value = null
  if (menu === null) return
  if (!window.confirm(`归档子任务「${menu.subtask.title}」？评论、Checklist 与执行记录会保留。`)) return
  await action(() => api.archiveCard(menu.subtask.id).then(() => undefined))
}

async function updateSubtask(subtask: Card, patch: { title?: string; priority?: CardPriority }): Promise<void> {
  await action(() => api.updateCard(subtask.id, patch).then(() => undefined))
}

function openSubtask(subtask: Card, event: MouseEvent): void {
  event.stopPropagation()
  const currentPanel = detailPanelElement()
  if (currentPanel === null) return
  const anchorRect = props.anchor?.getBoundingClientRect()
  const panelRect = currentPanel.getBoundingClientRect()
  const side = props.preferredSide
    ?? (anchorRect !== undefined && panelRect.right <= anchorRect.left ? 'left' : 'right')
  emit('openSubtask', subtask, currentPanel, side)
}

function checklistTitle(line: string): { title: string; completed: boolean } | null {
  const normalized = line.trim()
  if (!normalized) return null
  const checkbox = normalized.match(/^(?:[-*]\s*)?\[([ xX])\]\s*(.+)$/)
  if (checkbox !== null) return { title: checkbox[2]!.trim(), completed: checkbox[1]!.toLowerCase() === 'x' }
  return { title: normalized.replace(/^[-*]\s+/, ''), completed: false }
}

async function toggleTodoMode(): Promise<void> {
  if (todoMode.value) {
    const items = detail.value?.checklist ?? []
    const parsed = splitBodyCriteria(body.value)
    const todoText = items.map(item => item.title).join('\n')
    const nextBody = [todoText, parsed.body.trim()].filter(Boolean).join('\n\n')
    await action(async () => {
      await api.updateCard(props.card.id, { body: nextBody })
      await Promise.all(items.map(item => api.deleteChecklistItem(props.card.id, item.id)))
    })
    if (bodyEditor.value !== null) bodyEditor.value.innerText = body.value
    return
  }

  const parsed = splitBodyCriteria(body.value)
  const items = parsed.body.split(/\r?\n/).map(checklistTitle).filter((item): item is NonNullable<typeof item> => item !== null)
  if (items.length === 0) {
    error.value = '正文至少需要一行内容才能转换为 Todo'
    return
  }
  await action(async () => {
    await api.updateCard(props.card.id, { body: '' })
    for (const entry of items) {
      const item = await api.addChecklistItem(props.card.id, entry.title)
      if (entry.completed) await api.updateChecklistItem(props.card.id, item.id, { completed: true })
    }
  })
  if (bodyEditor.value !== null) bodyEditor.value.innerText = body.value
  await nextTick(() => newChecklistInput.value?.focus())
}

function closeMoreMenu(): void {
  moreMenuOpen.value = false
}

function toggleFlagMenu(): void {
  flagMenuOpen.value = !flagMenuOpen.value
}

async function setPriority(value: CardPriority): Promise<void> {
  flagMenuOpen.value = false
  if (value === priority.value) return
  priority.value = value
  await action(() => api.updateCard(props.card.id, { priority: value }).then(() => undefined))
}

function handleDueDateChange(details: DatePickerValueChangeDetails): void {
  const value = details.value[0]?.toString() ?? ''
  if (value === dueDate.value) return
  dueDate.value = value
  void action(() => api.updateCard(props.card.id, {
    dueAt: value === '' ? null : new Date(`${value}T12:00:00`).getTime(),
  }).then(() => undefined))
}

async function toggleMoreMenu(): Promise<void> {
  if (moreMenuOpen.value) {
    closeMoreMenu()
    return
  }
  moreMenuOpen.value = true
  await nextTick()
  const buttonRect = moreButton.value?.getBoundingClientRect()
  const menuRect = moreMenu.value?.getBoundingClientRect()
  if (buttonRect === undefined || menuRect === undefined) return
  // 菜单锚定在浮窗底部工具条上,默认向上弹出;上方放不下时才落到下方。
  const aboveTop = buttonRect.top - menuRect.height - 8
  const top = aboveTop >= 12
    ? aboveTop
    : Math.min(buttonRect.bottom + 8, window.innerHeight - menuRect.height - 12)
  moreMenuPosition.value = {
    top: Math.round(top),
    left: Math.round(Math.max(12, Math.min(buttonRect.right - menuRect.width, window.innerWidth - menuRect.width - 12))),
  }
}

async function goToSubtasks(): Promise<void> {
  closeMoreMenu()
  subtaskCreateOpen.value = true
  scrollToSection('tasks')
  await nextTick(() => newSubtaskInput.value?.focus())
}

function attachToComment(): void {
  closeMoreMenu()
  scrollToSection('comments')
  commentImageInput.value?.click()
}

// 复制卡片链接：BoardView onMounted 会读取 ?card=<id> 并打开对应浮窗。
async function copyCardLink(): Promise<void> {
  const url = new URL(window.location.href)
  url.searchParams.set('card', props.card.id)
  await navigator.clipboard.writeText(url.toString())
  closeMoreMenu()
}

async function duplicateCard(): Promise<void> {
  if (detail.value === null) return
  const source = detail.value.card
  if (source.type === 'project') return
  const type: Exclude<Card['type'], 'project'> = source.type
  closeMoreMenu()
  await action(() => api.createCard({
    projectId: source.projectId,
    type,
    title: `${source.title} 副本`,
    body: source.body,
    acceptanceCriteria: source.acceptanceCriteria,
    priority: source.priority,
    tags: source.tags,
    dueAt: source.dueAt,
  }).then(() => undefined))
}

function goToActivity(): void {
  closeMoreMenu()
  scrollToSection('activity')
}

function updatePosition(): void {
  closeMoreMenu()
  subtaskMenu.value = null
  selectionQuote.value = null
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
  positionRevision.value += 1
}

function handleOutsidePointerDown(event: PointerEvent): void {
  if (expanded.value) return
  const target = event.target
  if (target === null) return
  const element = target as Element
  if (typeof element.closest === 'function' && element.closest('.detail-more-menu') !== null) return
  if (moreMenuOpen.value) closeMoreMenu()
  // 日期选择器与各类小菜单都 teleport 到 body，点击它们不算面板外点击。
  if (typeof element.closest === 'function' && element.closest('.ticktick-date-positioner') !== null) return
  if (typeof element.closest === 'function' && element.closest('.ticktick-flag-wrap') !== null) return
  if (flagMenuOpen.value) flagMenuOpen.value = false
  if (typeof element.closest === 'function' && element.closest('.subtask-menu, .subtask-more') !== null) return
  if (subtaskMenu.value !== null) subtaskMenu.value = null
  if (typeof element.closest === 'function' && element.closest('.activity-popover, .activity-all') !== null) return
  if (activityOpen.value) activityOpen.value = false
  // 输出浮窗不是模态：点击面板内其他位置只收起浮窗。
  if (typeof element.closest === 'function' && element.closest('.activity-detail-popover') !== null) return
  if (activityDetail.value !== null) activityDetail.value = null
  if (typeof element.closest === 'function' && element.closest('.tag-picker') !== null) return
  if (tagPickerOpen.value) closeTagPicker()
  if (typeof element.closest === 'function' && element.closest('.comment-selection-popover') !== null) return
  if (selectionQuote.value !== null) selectionQuote.value = null
  // 卡片右键菜单 teleport 到 body，属于看板 UI，不应关掉详情面板。
  if (typeof element.closest === 'function' && element.closest('.card-context-menu') !== null) return
  if (typeof element.closest === 'function' && element.closest('.detail-panel') !== null) return
  emit('close')
}

function scrollToSection(section: 'tasks' | 'comments' | 'activity'): void {
  detailScroll.value?.querySelector<HTMLElement>(`[data-detail-section="${section}"]`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

onMounted(() => {
  void load()
  connectLiveEvents()
  window.addEventListener('resize', updatePosition)
  window.addEventListener('scroll', updatePosition, true)
  document.addEventListener('pointerdown', handleOutsidePointerDown)
})
onBeforeUnmount(() => {
  disconnectLiveEvents()
  if (detailRenderTimer !== undefined) clearTimeout(detailRenderTimer)
  window.removeEventListener('resize', updatePosition)
  window.removeEventListener('scroll', updatePosition, true)
  document.removeEventListener('pointerdown', handleOutsidePointerDown)
})
</script>

<template>
  <Dialog.Root open :modal="expanded" @open-change="event => { if (!event.open) emit('close') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Backdrop v-if="expanded" class="dialog-backdrop detail-backdrop" />
      <Dialog.Positioner class="detail-positioner" :class="{ expanded }" @click.self="!expanded && emit('close')">
        <div
          v-if="!expanded && (layerIndex ?? 0) === 0"
          class="detail-dismiss-layer"
          :style="{ zIndex: String(29 + (layerIndex ?? 0) * 3) }"
          aria-hidden="true"
          @click.stop="emit('close')"
        />
        <Dialog.Content class="detail-panel task-detail-panel" :class="{ expanded }" :style="panelStyle" :data-layer="layerIndex ?? 0" :data-card-detail-id="card.id" @keydown.esc="!expanded && emit('close')">
          <header class="detail-header">
            <div class="ticktick-topbar">
              <span class="ticktick-top-icon" role="img" :aria-label="`卡片类型：${cardTypeMeta.label}`" :title="`卡片类型：${cardTypeMeta.label}`"><component :is="cardTypeMeta.icon" :size="16" /></span>
              <span class="detail-card-code">{{ cardCode(card) }}</span>
              <DatePicker.Root :model-value="dueDateModel" locale="zh-CN" @value-change="handleDueDateChange">
                <DatePicker.Control class="ticktick-date-control">
                  <DatePicker.Trigger class="ticktick-date-button" type="button" title="设置日期">
                    <Calendar :size="15" /> {{ dueDateLabel }}
                  </DatePicker.Trigger>
                </DatePicker.Control>
                <Teleport to="body">
                  <DatePicker.Positioner class="ticktick-date-positioner">
                    <DatePicker.Content class="ticktick-date-content">
                      <DatePicker.View view="day">
                        <DatePicker.Context v-slot="api">
                          <DatePicker.ViewControl class="date-view-control">
                            <DatePicker.PrevTrigger class="date-nav" type="button" aria-label="上个月"><ChevronLeft :size="15" /></DatePicker.PrevTrigger>
                            <DatePicker.RangeText class="date-range-text" />
                            <DatePicker.NextTrigger class="date-nav" type="button" aria-label="下个月"><ChevronRight :size="15" /></DatePicker.NextTrigger>
                          </DatePicker.ViewControl>
                          <DatePicker.Table class="date-table">
                            <DatePicker.TableHead>
                              <DatePicker.TableRow>
                                <DatePicker.TableHeader v-for="day in api.weekDays" :key="day.narrow">{{ day.narrow }}</DatePicker.TableHeader>
                              </DatePicker.TableRow>
                            </DatePicker.TableHead>
                            <DatePicker.TableBody>
                              <DatePicker.TableRow v-for="(week, weekIndex) in api.weeks" :key="weekIndex">
                                <DatePicker.TableCell v-for="day in week" :key="day.toString()" :value="day">
                                  <DatePicker.TableCellTrigger class="date-cell" type="button">{{ day.day }}</DatePicker.TableCellTrigger>
                                </DatePicker.TableCell>
                              </DatePicker.TableRow>
                            </DatePicker.TableBody>
                          </DatePicker.Table>
                          <DatePicker.ClearTrigger v-if="dueDate !== ''" class="date-clear" type="button">清除日期</DatePicker.ClearTrigger>
                        </DatePicker.Context>
                      </DatePicker.View>
                    </DatePicker.Content>
                  </DatePicker.Positioner>
                </Teleport>
              </DatePicker.Root>
            </div>
            <p v-if="projectPath" class="detail-project-path" :title="`项目路径：${projectPath}`">
              <FolderKanban :size="12" /> {{ projectPath }}
            </p>
            <div class="detail-header-actions">
              <div class="ticktick-flag-wrap">
                <button ref="flagButton" class="ticktick-flag-button" type="button" title="优先级" aria-label="优先级" :style="{ color: flagColor }" @click="toggleFlagMenu"><Flag :size="18" /></button>
                <menu v-if="flagMenuOpen" class="ticktick-flag-menu" @pointerdown.stop>
                  <button
                    v-for="option in priorityOptions"
                    :key="option.value"
                    type="button"
                    :class="{ active: priority === option.value }"
                    @click="setPriority(option.value)"
                  ><Flag :size="14" :style="{ color: option.color }" /> {{ option.label }}</button>
                </menu>
              </div>
              <button class="icon-button" type="button" :aria-label="expanded ? '还原悬浮卡片' : '放大卡片详情'" :title="expanded ? '还原' : '放大'" @click="expanded = !expanded">
                <Minimize2 v-if="expanded" :size="17" />
                <Maximize2 v-else :size="17" />
              </button>
              <button v-if="card.type !== 'project'" class="icon-button" type="button" :disabled="busy" aria-label="归档卡片" title="归档卡片" @click="archiveCard"><Archive :size="17" /></button>
              <Dialog.CloseTrigger class="icon-button" aria-label="关闭卡片详情" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
            </div>
          </header>

          <div v-if="expanded" class="task-meta-toolbar">
            <label title="优先级">
              <span>优先级</span>
              <AppSelect v-model="priorityModel" :options="PRIORITY_SELECT_OPTIONS" aria-label="优先级" />
            </label>
            <label title="截止日期">
              <Calendar :size="14" /><input v-model="dueDate" type="date" />
            </label>
            <label title="状态">
              <span>状态</span>
              <AppSelect :model-value="detail?.card.columnKey ?? card.columnKey" :options="columnOptions" aria-label="状态" @change="moveTo" />
            </label>
            <button class="button button-secondary" type="button" :disabled="busy" @click="saveCard"><Save :size="15" /> 保存全部</button>
          </div>

          <div v-if="expanded && (detail?.card.gitBranch ?? card.gitBranch)" class="card-git-info">
            <GitBranch :size="14" />
            <code>{{ detail?.card.gitBranch ?? card.gitBranch }}</code>
            <small v-if="detail?.card.worktreePath ?? card.worktreePath">{{ detail?.card.worktreePath ?? card.worktreePath }}</small>
          </div>

          <p v-if="error" class="inline-error detail-error" role="alert">{{ error }}</p>

          <div v-if="detail" ref="detailScroll" class="detail-scroll task-detail-scroll">
            <section class="task-content-tab ticktick-content">
              <div class="ticktick-title-row">
                <Dialog.Title>
                  <div
                    ref="titleEditor"
                    class="editable-title"
                    :contenteditable="card.type === 'project' ? false : 'plaintext-only'"
                    role="textbox"
                    :aria-label="card.type === 'project' ? '项目卡标题跟随项目名，不可编辑' : '卡片标题'"
                    data-placeholder="卡片标题"
                    @input="updateEditable('title', $event)"
                    @keydown="finishTitleEdit"
                    @blur="saveEditableContent"
                  />
                </Dialog.Title>
                <button v-if="!isReviewCard" class="todo-toggle" type="button" :aria-label="todoMode ? '转换为正文' : '转换为 Todo'" :title="todoMode ? '转换为正文' : '转换为 Todo'" @pointerdown.prevent @click="toggleTodoMode">
                  <ListTodo :size="17" />
                </button>
              </div>
              <div class="ticktick-body">
                <div class="ticktick-body-toolbar">
                  <span>{{ todoMode ? '详情' : '主题正文' }}</span>
                </div>
                <article
                  v-if="isReviewCard"
                  class="vp-doc review-body-doc"
                  @mouseup="captureBodySelection"
                  v-html="renderedBody"
                />
                <div
                  v-else
                  ref="bodyEditor"
                  class="inline-body-editor"
                  contenteditable="plaintext-only"
                  role="textbox"
                  aria-label="卡片正文"
                  aria-multiline="true"
                  :data-placeholder="todoMode ? '添加详情；以「验收标准：」开头的行会作为验收标准' : '添加描述；以「验收标准：」开头的行会作为验收标准'"
                  @input="updateEditable('body', $event)"
                  @blur="saveEditableContent"
                />
              </div>
              <ol v-if="todoMode" class="ticktick-checklist">
                <li v-for="item in detail.checklist" :key="item.id" :class="{ completed: item.completed }">
                  <button type="button" :aria-label="item.completed ? '恢复 Checklist' : '完成 Checklist'" @click="toggleChecklist(item)"><Check v-if="item.completed" :size="13" /><span v-else /></button>
                  <div
                    class="checklist-title"
                    contenteditable="plaintext-only"
                    role="textbox"
                    aria-label="Todo 内容"
                    @keydown.enter.prevent="($event.target as HTMLElement).blur()"
                    @blur="renameChecklist(item, $event)"
                  >{{ item.title }}</div>
                  <button class="todo-delete" type="button" title="删除 Todo" aria-label="删除 Todo" @click="action(() => api.deleteChecklistItem(card.id, item.id))"><Trash2 :size="14" /></button>
                </li>
              </ol>
              <form v-if="todoMode" class="checklist-create todo-create" @submit.prevent="addChecklist()">
                <input ref="newChecklistInput" v-model="newChecklistTitle" maxlength="500" placeholder="添加 Todo，按回车继续" aria-label="添加 Todo" />
              </form>
              <div v-if="tagList.length" class="ticktick-tags">
                <span v-for="tag in tagList" :key="tag">{{ tag }}</span>
              </div>
              <button
                v-if="detail.documentReview"
                class="document-review-launch button button-secondary"
                type="button"
                @click="emit('openDocument', detail.documentReview.id)"
              ><FileSearch :size="16" /> 打开选区批注文档审阅</button>
            </section>

            <section v-if="card.type === 'memo'" class="memo-analysis-section">
              <h3><Sparkles :size="14" /> AI 分析</h3>
              <p v-if="detail?.card.memoAnalysis" class="memo-analysis-text">{{ detail.card.memoAnalysis }}</p>
              <p v-else class="muted-copy">{{ failedExecution !== null ? '上次分析失败' : '尚未分析' }}——你的原始输入已保存，可随时分析。</p>
              <button class="button button-secondary" type="button" :disabled="busy" @click="action(() => api.digestMemo(card.id))">
                <Sparkles :size="14" /> {{ detail?.card.memoAnalysis ? '重新分析' : '立即分析' }}
              </button>
            </section>
            <section class="task-structure-tab" data-detail-section="tasks">
              <ol v-if="detail.subtasks.length" class="subtask-list">
                <li v-for="subtask in detail.subtasks" :key="subtask.id">
                  <button type="button" class="subtask-open" :title="`打开子任务「${subtask.title}」`" @click="openSubtask(subtask, $event)">
                    <span class="subtask-name">{{ subtask.title }}</span>
                    <Flag v-if="subtask.priority !== 'none'" class="subtask-priority-flag" :size="13" :style="{ color: PRIORITY_COLORS[subtask.priority] }" />
                  </button>
                  <button type="button" class="subtask-more" title="子任务操作" aria-label="子任务操作" @click="openSubtaskMenu(subtask, $event)"><MoreHorizontal :size="15" /></button>
                </li>
              </ol>
              <form v-if="subtaskCreateOpen" class="checklist-create subtask-create" @submit.prevent="addSubtask">
                <input
                  ref="newSubtaskInput"
                  v-model="newSubtaskTitle"
                  maxlength="240"
                  placeholder="添加子任务，按回车继续"
                  aria-label="添加子任务"
                  @blur="closeSubtaskCreate"
                />
              </form>
            </section>

            <section class="comments-section" data-detail-section="comments">
              <ol v-if="detail.comments.length" class="comment-list">
                <li v-for="item in detail.comments" :key="item.id" :data-author="item.body.startsWith('[Agent') || item.body.startsWith('[文档选区批注]') ? 'agent' : 'human'">
                  <header><span><Bot v-if="item.body.startsWith('[Agent')" :size="13" /> <UserRound v-else :size="13" /> {{ item.body.startsWith('[Agent') ? 'Agent 回执' : (ACTOR_LABELS[item.author] ?? item.author) }}</span><time>{{ new Date(item.createdAt).toLocaleString() }}</time></header>
                  <p><template v-for="(part, partIndex) in commentParts(item.body)" :key="partIndex"><img v-if="part.kind === 'image'" class="comment-image" :src="part.text" :alt="part.alt" /><span v-else>{{ part.text }}</span></template></p>
                </li>
              </ol>
              <p v-else class="muted-copy">尚无评论或备注</p>
              <form v-if="commentComposerOpen" class="comment-composer" @submit.prevent="addComment">
                <textarea
                  ref="commentInput"
                  v-model="comment"
                  rows="1"
                  maxlength="262144"
                  placeholder="添加评论，⌘/Ctrl + Enter 发送"
                  @input="autoGrowComment"
                  @keydown.meta.enter.prevent="addComment"
                  @keydown.ctrl.enter.prevent="addComment"
                />
                <div class="composer-tools">
                  <input ref="commentImageInput" type="file" accept="image/*" hidden @change="insertCommentImage" />
                  <button class="composer-tool" type="button" aria-label="插入图片" title="插入图片" @click="commentImageInput?.click()"><ImagePlus :size="15" /></button>
                  <button class="composer-tool is-send" type="submit" :disabled="busy || !comment.trim()" aria-label="保存评论" title="保存评论（⌘/Ctrl + Enter）"><Send :size="14" /></button>
                </div>
              </form>
            </section>

            <section class="activity-tab" data-detail-section="activity">
              <div class="activity-head">
                <h3><History :size="14" /> 动态</h3>
                <button v-if="activityItems.length > 3" class="activity-all" type="button" @click="toggleActivityPopover">
                  全部 {{ activityItems.length }} 条
                  <ChevronRight :size="13" />
                </button>
              </div>
              <div v-if="failedExecution" class="execution-failure" role="alert">
                <div class="execution-failure-text">
                  <strong>最近一次执行失败</strong>
                  <p>{{ failedExecution.resultSummary || 'Agent 进程异常退出，未产出结果。' }}</p>
                </div>
                <div class="execution-failure-actions">
                  <button class="button button-secondary" type="button" :disabled="busy" @click="retryExecution"><RotateCcw :size="14" /> 原样重试</button>
                  <button class="button button-primary" type="button" :disabled="busy" @click="retryAdapterOpen = true"><ArrowRightLeft :size="14" /> 换 CLI 重试</button>
                </div>
              </div>
              <div v-if="sandboxIssue" class="execution-hint" role="note">
                检测到沙箱（bwrap）故障：当前环境不支持 codex 的 workspace-write 沙箱，所有写入都会被拒绝。解决：在「设置 → Codex 执行沙箱」改为 danger-full-access 后重启服务；或在支持用户命名空间的环境中运行。
              </div>
              <div v-if="canRetry && !failedExecution" class="retry-actions">
                <button class="button button-secondary retry-action" type="button" :disabled="busy" @click="retryExecution"><RotateCcw :size="14" /> 重新执行</button>
                <button class="button button-secondary" type="button" :disabled="busy" @click="retryAdapterOpen = true"><ArrowRightLeft :size="14" /> 换 CLI 重试</button>
              </div>
              <button v-if="activeExecution" class="button button-danger stop-action" type="button" :disabled="busy" @click="action(() => api.stopCard(card.id))"><CircleStop :size="16" /> 停止当前执行</button>
              <ol v-if="activityPreview.length" class="activity-feed">
                <li v-for="item in activityPreview" :key="item.key" :data-kind="item.kind" :class="{ clickable: item.detailText !== '' }" @click="openActivityDetail(item)">
                  <span class="activity-icon">
                    <Bot v-if="item.kind === 'agent'" :size="13" />
                    <ArrowRightLeft v-else-if="item.kind === 'transition'" :size="13" />
                    <UserRound v-else :size="13" />
                  </span>
                  <div class="activity-text">
                    <p>
                      <strong>{{ item.title }}</strong>
                      <span v-if="item.detailText">{{ item.detailText }}</span>
                    </p>
                    <time>{{ new Date(item.time).toLocaleString() }}</time>
                  </div>
                  <span v-if="item.status" class="activity-status" :data-status="item.status">{{ EXECUTION_STATUS_LABELS[item.status] ?? item.status }}</span>
                </li>
              </ol>
              <p v-else class="muted-copy">尚无人工或 Agent 操作记录</p>
            </section>

            <section v-if="card.type === 'project' && props.projects !== undefined" class="approval-section project-active-section">
              <h3><CircleDot :size="14" /> 操作项目</h3>
              <p class="muted-copy">终端、Agent 与新建卡片都作用于操作项目;项目概览即本浮窗。</p>
              <button class="button button-primary" type="button" :disabled="isOperatingProject" @click="emit('setActive', card.projectId)">
                <CircleDot :size="16" /> {{ isOperatingProject ? '当前操作项目' : '设为操作项目' }}
              </button>
            </section>
            <section v-if="canReview" class="approval-section">
              <h3>{{ detail.card.type === 'acceptance' ? '人工验收' : '文档审阅' }}</h3>
              <textarea v-model="rejection" rows="3" placeholder="驳回时填写返工意见" />
              <div class="approval-actions">
                <button class="button button-danger" type="button" :disabled="busy" @click="reject"><RotateCcw :size="17" /> 驳回返工</button>
                <button class="button button-success" type="button" :disabled="busy" @click="action(() => api.approve(card.id))"><Check :size="18" /> {{ detail.card.type === 'acceptance' ? '验收通过' : '审阅通过' }}</button>
              </div>
            </section>
            <section v-if="canConvertRequirement" class="approval-section requirement-convert-section">
              <h3>需求文档</h3>
              <p class="muted-copy">确认整理内容后，将需求卡固化并创建文档审阅卡。</p>
              <button class="button button-primary" type="button" :disabled="busy" @click="action(() => api.convertRequirementToDocument(card.id))"><FileText :size="16" /> 转换为需求文档</button>
            </section>
          </div>
          <footer v-if="detail" class="ticktick-footer">
            <span class="ticktick-project">✦ {{ projectName ?? 'workspace' }}</span>
            <button type="button" title="跳到评论" aria-label="跳到评论" @click="openComments"><MessageSquarePlus :size="18" /></button>
            <button ref="moreButton" type="button" title="更多操作" aria-label="更多操作" @click="toggleMoreMenu"><MoreHorizontal :size="18" /></button>
          </footer>
          <div v-else class="detail-loading">正在读取卡片上下文</div>
        </Dialog.Content>
        <menu
          v-if="moreMenuOpen"
          ref="moreMenu"
          class="detail-more-menu"
          :style="{ top: `${moreMenuPosition.top}px`, left: `${moreMenuPosition.left}px` }"
          @pointerdown.stop
        >
          <button type="button" @click="goToSubtasks"><Plus :size="17" /> 添加子任务</button>
          <button v-if="!isReviewCard" type="button" @click="toggleTodoMode">
            <AlignLeft v-if="todoMode" :size="17" />
            <ListTodo v-else :size="17" />
            {{ todoMode ? '转换为正文' : '转换为 Todo' }}
          </button>
          <button type="button" @click="openTagPicker"><Tags :size="17" /> 标签</button>
          <button type="button" @click="attachToComment"><Paperclip :size="17" /> 上传附件</button>
          <span class="detail-menu-separator" />
          <button type="button" @click="goToActivity"><Activity :size="17" /> 任务动态</button>
          <button v-if="card.type !== 'project'" type="button" @click="duplicateCard"><CheckCircle2 :size="17" /> 创建副本</button>
          <button type="button" @click="copyCardLink"><Link2 :size="17" /> 复制链接</button>
          <span v-if="card.type !== 'project'" class="detail-menu-separator" />
          <button v-if="card.type !== 'project'" class="detail-menu-danger" type="button" @click="archiveCard"><Archive :size="17" /> 归档</button>
        </menu>
        <menu
          v-if="subtaskMenu"
          ref="subtaskMenuEl"
          class="detail-more-menu subtask-menu"
          :style="{ top: `${subtaskMenu.y}px`, left: `${subtaskMenu.x}px` }"
          @pointerdown.stop
        >
          <button type="button" @click="openSubtaskFromMenu"><Maximize2 :size="16" /> 打开卡片详情</button>
          <span class="detail-menu-separator" />
          <button
            v-for="option in priorityOptions"
            :key="option.value"
            type="button"
            @click="setSubtaskPriority(option.value)"
          ><Flag :size="15" :style="{ color: option.color }" /> {{ option.label }}</button>
          <span class="detail-menu-separator" />
          <button class="detail-menu-danger" type="button" @click="archiveSubtaskFromMenu"><Archive :size="16" /> 归档子任务</button>
        </menu>
        <aside
          v-if="activityOpen"
          class="activity-popover"
          :style="activityPopoverStyle"
          @pointerdown.stop
        >
          <header>
            <strong>全部动态 · {{ activityItems.length }}</strong>
            <button type="button" aria-label="关闭动态" title="关闭" @click="activityOpen = false"><X :size="15" /></button>
          </header>
          <ol class="activity-feed">
            <li v-for="item in activityItems" :key="item.key" :data-kind="item.kind" :class="{ clickable: item.detailText !== '' }" @click="openActivityDetail(item)">
              <span class="activity-icon">
                <Bot v-if="item.kind === 'agent'" :size="13" />
                <ArrowRightLeft v-else-if="item.kind === 'transition'" :size="13" />
                <UserRound v-else :size="13" />
              </span>
              <div class="activity-text">
                <p>
                  <strong>{{ item.title }}</strong>
                  <span v-if="item.detailText">{{ item.detailText }}</span>
                </p>
                <time>{{ new Date(item.time).toLocaleString() }}</time>
              </div>
              <span v-if="item.status" class="activity-status" :data-status="item.status">{{ EXECUTION_STATUS_LABELS[item.status] ?? item.status }}</span>
            </li>
          </ol>
        </aside>
        <div
          v-if="tagPickerOpen"
          ref="tagPickerEl"
          class="tag-picker"
          :style="{ top: `${tagPickerPosition.top}px`, left: `${tagPickerPosition.left}px` }"
          @pointerdown.stop
        >
          <label class="tag-picker-search">
            <Search :size="14" />
            <input
              ref="tagPickerInput"
              v-model="tagPickerQuery"
              maxlength="80"
              placeholder="输入标签"
              aria-label="搜索或创建标签"
              @keydown.enter.prevent="handleTagPickerEnter"
              @keydown.esc.stop="closeTagPicker"
            />
          </label>
          <ol v-if="tagPickerCandidates.length" class="tag-picker-list">
            <li v-for="tag in tagPickerCandidates" :key="tag">
              <button
                type="button"
                :class="{ selected: tagPickerSelection.includes(tag) }"
                @click="toggleTagCandidate(tag)"
              >
                <Tag :size="13" />
                <span>{{ tag }}</span>
                <Check v-if="tagPickerSelection.includes(tag)" :size="14" class="tag-picker-check" />
              </button>
            </li>
          </ol>
          <p v-else-if="!tagPickerCanCreate" class="tag-picker-empty">暂无可用标签</p>
          <button
            v-if="tagPickerCanCreate"
            class="tag-picker-create"
            type="button"
            @click="createTagFromQuery"
          ><Plus :size="14" /> 创建标签“{{ tagPickerQuery.trim() }}”</button>
          <footer class="tag-picker-footer">
            <button type="button" class="tag-picker-cancel" @click="closeTagPicker">取消</button>
            <button type="button" class="tag-picker-confirm" @click="submitTagPicker">确定</button>
          </footer>
        </div>
        <div
          v-if="selectionQuote"
          class="comment-selection-popover"
          :style="{ left: `${selectionQuote.x}px`, top: `${selectionQuote.y}px` }"
          @pointerdown.stop
        >
          <blockquote>{{ selectionQuote.quote }}</blockquote>
          <textarea
            ref="selectionCommentInput"
            v-model="selectionComment"
            rows="3"
            maxlength="4000"
            placeholder="针对所选内容写评论"
            aria-label="选区评论"
            @keydown.esc.stop="selectionQuote = null"
            @keydown.meta.enter.prevent="submitSelectionComment"
            @keydown.ctrl.enter.prevent="submitSelectionComment"
          />
          <footer>
            <button type="button" class="popover-cancel" @click="selectionQuote = null">取消</button>
            <button type="button" class="popover-confirm" :disabled="!selectionComment.trim()" @click="submitSelectionComment">保存评论</button>
          </footer>
        </div>
      </Dialog.Positioner>
      <aside
        v-if="activityDetail"
        class="activity-popover activity-detail-popover"
        :style="activityDetailStyle"
        @pointerdown.stop
      >
        <header>
          <strong>{{ activityDetail.title }}</strong>
          <span v-if="activityDetail.status" class="activity-status" :data-status="activityDetail.status">{{ EXECUTION_STATUS_LABELS[activityDetail.status] ?? activityDetail.status }}</span>
          <button type="button" aria-label="关闭输出" title="关闭" @click="activityDetail = null"><X :size="15" /></button>
        </header>
        <div class="activity-detail-scroll vp-doc" v-html="activityDetailHtml" />
      </aside>
    </Teleport>
    <RetryWithAdapterDialog
      v-if="retryAdapterOpen"
      :card="card"
      :failed-adapter-type="failedExecution?.adapterType ?? latestExecution?.adapterType ?? null"
      @close="retryAdapterOpen = false"
      @retried="onRetriedWithAdapter"
    />
  </Dialog.Root>
</template>

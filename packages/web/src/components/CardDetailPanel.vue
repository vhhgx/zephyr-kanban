<script setup lang="ts">
import { phaseNames } from '../collaboration.ts'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import type { DatePickerValueChangeDetails } from '@ark-ui/vue/date-picker'
import {
  Activity,
  AlignLeft,
  Archive,
  Bot,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  CircleStop,
  Flag,
  GitBranch,
  FileDiff,
  Link2,
  ListTodo,
  Maximize2,
  MessageSquarePlus,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Tag,
  Tags,
  TriangleAlert,
  Workflow,
  X,
} from '@lucide/vue'
import type { Card, CardPriority, ChecklistItem, ColumnKey, Project } from '@zephyr-kanban/core'
import RetryWithAdapterDialog from './RetryWithAdapterDialog.vue'
import AppSelect from './AppSelect.vue'
import DetailActivity from './detail/DetailActivity.vue'
import DetailActivityFeed from './detail/DetailActivityFeed.vue'
import DetailApproval from './detail/DetailApproval.vue'
import DetailBody from './detail/DetailBody.vue'
import DetailComments from './detail/DetailComments.vue'
import DetailHeader from './detail/DetailHeader.vue'
import DetailSidebar from './detail/DetailSidebar.vue'
import DetailSubtasks from './detail/DetailSubtasks.vue'
import { api } from '../api/client.ts'
import { showToast } from '../toast.ts'
import { uuid } from '../uuid.ts'
import { detailDismissZ, detailPanelZ, detailPopoverZ } from '../overlay-layers.ts'
import { composeBodyCriteria, splitBodyCriteria } from './detail/body-criteria.ts'
import {
  activityPreview as sliceActivityPreview,
  buildActivityItems,
  EXECUTION_STATUS_LABELS,
  priorityOptions,
  type ActivityItem,
} from './detail/activity.ts'
import { useCardDetail } from './detail/useCardDetail.ts'
import { useCardLiveEvents } from './detail/useCardLiveEvents.ts'
import RunGroupDialog from './RunGroupDialog.vue'
import DiffViewerDialog from './DiffViewerDialog.vue'

const props = defineProps<{
  card: Card
  projectName?: string
  projects?: readonly Project[]
  defaultProjectId?: string | null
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
  /** 打开该卡绑定的 Agent GUI 窗口（再次执行 / 查看会话输出的统一入口）。 */
  openAgent: [card: Card]
}>()

const projectPath = computed(() => props.projects?.find(project => project.id === props.card.projectId)?.path ?? null)
const isDefaultProject = computed(() => props.defaultProjectId === props.card.projectId)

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
const detailScroll = ref<HTMLElement | null>(null)
const bodyView = ref<InstanceType<typeof DetailBody> | null>(null)
const subtasksView = ref<InstanceType<typeof DetailSubtasks> | null>(null)
const commentsView = ref<InstanceType<typeof DetailComments> | null>(null)
const tagPickerEl = ref<HTMLElement | null>(null)
const tagPickerInput = ref<HTMLInputElement | null>(null)
const moreButton = ref<HTMLButtonElement | null>(null)
const moreMenu = ref<HTMLElement | null>(null)
const expanded = ref(false)
const tagPickerOpen = ref(false)
const moreMenuOpen = ref(false)
const flagMenuOpen = ref(false)
const moreMenuPosition = ref({ top: 0, left: 0 })
const tagPickerPosition = ref({ top: 0, left: 0 })
const viewport = ref({ width: window.innerWidth, height: window.innerHeight })
const positionRevision = ref(0)

// 数据层：详情读取、忙碌/错误状态，以及「执行操作 → 重载详情 → 通知外层」的 action 包装。
const { detail, busy, error, tagPool, columnNames, allowedTargets, alreadyConverted, load, action } = useCardDetail({
  cardId: () => props.card.id,
  onLoaded: next => {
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
  },
  onChanged: () => emit('changed'),
})

watch(error, value => {
  if (value !== null && value !== '') {
    showToast(value, 'error')
    error.value = null
  }
})

// 本卡片的执行事件订阅：实时输出进 liveOutput，执行落盘事件触发静默重载。
const { liveOutput } = useCardLiveEvents({
  projectId: () => props.card.projectId,
  cardId: () => props.card.id,
  reload: load,
  // 打开详情时若已有活跃执行，先把已落盘的输出拉回来再接着收增量。
  activeExecutionId: () => {
    const running = (detail.value?.executions ?? []).find(
      item => item.status === 'running' || item.status === 'pending',
    )
    return running?.id ?? null
  },
  onStdout: () => {
    // 详情浮窗正在展示这条执行时同步刷新渲染。
    if (activityDetail.value?.status === 'running' || activityDetail.value?.status === 'pending') {
      scheduleDetailRender(liveOutput.value)
    }
  },
})

// 审批按钮只对后端 `approve` 真正接受的卡型显示：requirement 审阅卡、文档审阅卡、
// 知识提案卡，以及待在「待测试」列的验收卡。其它卡型被拖进待审阅列时后端会直接
// 抛「Only requirement review cards can be approved」，按钮不该先给出去。
const canReview = computed(() => {
  const card = detail.value?.card ?? props.card
  if (card.type === 'acceptance') return card.columnKey === 'test'
  if (card.columnKey !== 'review') return false
  return card.reviewKind !== null || card.type === 'requirement'
})
const activeExecution = computed(() => detail.value?.executions.some(item => item.status === 'pending' || item.status === 'running') ?? false)

function columnName(key: string): string {
  return columnNames.value[key] ?? key
}

const latestExecution = computed(() => {
  const executions = detail.value?.executions ?? []
  return [...executions].sort((a, b) => b.startedAt - a.startedAt)[0] ?? null
})
const failedExecution = computed(() => (latestExecution.value?.status === 'failed' ? latestExecution.value : null))
const interruptedExecution = computed(() => (latestExecution.value?.status === 'interrupted' ? latestExecution.value : null))
const retryableExecution = computed(() => failedExecution.value ?? interruptedExecution.value)

// ---- 编排进度（文档 §8：看板卡片显示 2/4 进度）----
// 编排由拖卡/评论自动触发，前端不提供启动入口，只做展示。
const runGroupId = ref<string | null>(null)
const runGroupOpen = ref(false)
/** 当前卡片所属执行组里最新一条记录的组 id（刷新后仍能打开历史组）。 */
const latestRunGroupId = computed(() => {
  const executions = detail.value?.executions ?? []
  const withGroup = executions.filter(item => item.runGroupId !== null)
  if (withGroup.length === 0) return null
  return [...withGroup].sort((a, b) => b.startedAt - a.startedAt)[0]?.runGroupId ?? null
})
/** 组内进度：已完成 / 总数（文档要求卡片显示 2/4 这类进度）。 */
const runGroupProgress = computed(() => {
  const groupId = latestRunGroupId.value
  if (groupId === null) return null
  const members = (detail.value?.executions ?? []).filter(item => item.runGroupId === groupId)
  const completed = members.filter(item => item.status !== 'pending' && item.status !== 'running').length
  return { completed, total: members.length }
})

/** 当前正在跑的角色（master / worker / synth），用于告诉用户「谁在干活」。 */
const activeRoleLabel = computed(() => {
  const running = (detail.value?.executions ?? []).find(item => item.status === 'running')
  if (running === undefined) return null
  const role = running.runRole
  if (role === 'master') return '主 Agent（拆解任务）'
  if (role === 'synth') return '汇总 Agent'
  if (role === 'worker') return '子 Agent'
  return 'Agent'
})

/**
 * 正在执行的角色已耗时（秒）。
 *
 * 必要性：部分 CLI（实测 command-code）在思考阶段长时间不吐字，
 * 界面上若什么都不变，用户会以为卡死了。这里用秒数证明它还在跑。
 */
const activeElapsed = ref(0)
let elapsedTimer: ReturnType<typeof setInterval> | null = null
const runningStartedAt = computed(() => {
  const running = (detail.value?.executions ?? []).find(item => item.status === 'running')
  return running?.startedAt ?? null
})

watch(runningStartedAt, startedAt => {
  if (elapsedTimer !== null) { clearInterval(elapsedTimer); elapsedTimer = null }
  if (startedAt === null) { activeElapsed.value = 0; return }
  const tick = (): void => {
    activeElapsed.value = Math.max(0, Math.round((Date.now() - startedAt) / 1000))
  }
  tick()
  elapsedTimer = setInterval(tick, 1_000)
}, { immediate: true })

onBeforeUnmount(() => {
  if (elapsedTimer !== null) clearInterval(elapsedTimer)
})

/** 已耗时的可读形式。 */
const activeElapsedLabel = computed(() => {
  const seconds = activeElapsed.value
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
})

/**
 * 实时输出的尾部摘录：只保留最后 ~600 字。
 * 用户不需要在卡片上读完整日志（那属于运行组面板），但需要看出「在干什么」。
 */
const liveOutputTail = computed(() => {
  const text = liveOutput.value.trim()
  if (text === '') return ''
  return text.length <= 600 ? text : `…${text.slice(-600)}`
})

function openRunGroup(): void {
  const groupId = latestRunGroupId.value ?? runGroupId.value
  if (groupId === null) return
  runGroupId.value = groupId
  runGroupOpen.value = true
}
// 进程退出码为 0 但内容报告失败（如沙箱拒绝写入）时，状态是 succeeded 而非 failed，
// 所以“重试”不能只绑 failed：dev 列且当前无执行时始终允许重新执行；有失败执行时
// 不限列（项目审查等动作的卡不在 dev 列，失败后同样要能重试）。
const canRetry = computed(() => (detail.value?.executions.length ?? 0) > 0
  && !activeExecution.value
  && (failedExecution.value !== null || interruptedExecution.value !== null || (detail.value?.card.columnKey ?? props.card.columnKey) === 'dev'))
// bwrap 沙箱故障的特征文本（内容级，可能出现在 succeeded 的执行里）。
const sandboxIssue = computed(() => (latestExecution.value?.resultSummary ?? '').includes('bwrap'))

// 待审阅卡：正文是 Agent 产出的审阅文档，按 Markdown 只读渲染，不提供 Todo 转换。
const isReviewCard = computed(() => (detail.value?.card.columnKey ?? props.card.columnKey) === 'review')
// 「转换为需求文档」的后端前置条件：backlog 需求卡 + 正文非空 + **尚未转换过**
// （看板上没有指向它的卡）。少了最后一条按钮会给出必然失败的入口。
const canConvertRequirement = computed(() => detail.value?.card.type === 'requirement'
  && detail.value.card.columnKey === 'backlog'
  && detail.value.card.body.trim().length > 0
  && !alreadyConverted.value)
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
    y: Math.round(Math.max(12, Math.min(rect.bottom + 8, viewport.value.height - 210))),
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
const diffOpen = ref(false)

async function onRetriedWithAdapter(): Promise<void> {
  retryAdapterOpen.value = false
  await load()
  emit('changed')
}

async function retryExecution(): Promise<void> {
  // 需求池卡片重试只续对话；不带 conversationOnly 会触发 draft_requirement 把卡送进待审阅。
  await action(() => api.continueCard(props.card.id, { conversationOnly: true }).then(() => undefined))
}

const activityItems = computed<readonly ActivityItem[]>(() => buildActivityItems({
  executions: detail.value?.executions ?? [],
  changes: detail.value?.changes ?? [],
  transitions: detail.value?.transitions ?? [],
}, { liveOutput: liveOutput.value, columnName }))

const activityPreview = computed(() => sliceActivityPreview(activityItems.value))
const activityOpen = ref(false)
// 点击动态条目查看完整输出（成功/失败统一，避免长文撑爆面板）。
// 与二级任务浮窗同款：贴在面板左侧或右侧，Markdown 渲染，执行中实时流式更新。
const activityDetail = ref<ActivityItem | null>(null)
const activityDetailHtml = ref('')
const activityDetailLoading = ref(false)
let detailRenderTimer: ReturnType<typeof setTimeout> | undefined
let detailRenderSeq = 0

/** 剥离给后端程序解析用的内部协议块（含可选的围栏代码块包装），避免执行输出浮窗裸露原始 JSON 或把提示关进代码块里。 */
function sanitizeActivityDetail(text: string): string {
  const cleaned = text
    .replace(/<<<THOUGHT>>>[\s\S]*?(?:<<<END_THOUGHT>>>|$)/g, '')
    .replace(/(?:```[a-zA-Z0-9_-]*[ \t]*\r?\n)?[ \t]*<<<PROJECT_REVIEW>>>[\s\S]*?<<<END_PROJECT_REVIEW>>>(?:[ \t]*\r?\n```)?/gi, '\n\n**已生成结构化项目审查报告**，详情已写入项目卡与缺陷卡。\n\n')
    .replace(/(?:```[a-zA-Z0-9_-]*[ \t]*\r?\n)?[ \t]*<<<RUN_PLAN>>>[\s\S]*?<<<END_RUN_PLAN>>>(?:[ \t]*\r?\n```)?/gi, '\n\n**已生成结构化编排计划**，可在「查看运行组」弹窗中查看详情。\n\n')
    .replace(/(?:```[a-zA-Z0-9_-]*[ \t]*\r?\n)?[ \t]*<<<VERDICT>>>[\s\S]*?<<<END_VERDICT>>>(?:[ \t]*\r?\n```)?/gi, '')
    .replace(/(?:```[a-zA-Z0-9_-]*[ \t]*\r?\n)?[ \t]*<<<MEMORY_WRITE>>>[\s\S]*?(?:<<<END_MEMORY_WRITE>>>|(?=\r?\n\r?\n|$))(?:[ \t]*\r?\n```)?/gi, '\n\n*已同步写入项目长期记忆。*\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return cleaned === '' ? '正在思考与排查中，暂无正文结论（可在「查看运行组」中展开思考过程）。' : cleaned
}

function scheduleDetailRender(text: string): void {
  if (detailRenderTimer !== undefined) clearTimeout(detailRenderTimer)
  const seq = ++detailRenderSeq
  activityDetailLoading.value = true
  const readable = sanitizeActivityDetail(text)
  detailRenderTimer = setTimeout(() => {
    detailRenderTimer = undefined
    void api.renderMarkdown(readable)
      .then(html => {
        if (seq !== detailRenderSeq) return
        activityDetailHtml.value = html
      })
      .catch(() => { /* 渲染失败保留上一次内容 */ })
      .finally(() => {
        if (seq === detailRenderSeq) activityDetailLoading.value = false
      })
  }, 120)
}

function openActivityDetail(item: ActivityItem): void {
  if (item.detailText === '') return
  activityDetail.value = item
  // 切换动态时保留旧内容直至新内容渲染完成，避免清空闪烁。
  scheduleDetailRender(item.detailText)
}

// 动态小浮窗：沿用锚定浮窗的左右侧规则，高度自适应内容、上限 70% 视口。
function computeSidePopoverStyle(width: number, zOffset = 0, expandedZ?: number): Record<string, string> {
  void positionRevision.value
  const resolvedWidth = Math.min(width, Math.max(0, viewport.value.width - 24))
  const maxHeight = Math.max(1, Math.round(viewport.value.height * 0.7))
  const zIndex = expanded.value && expandedZ !== undefined
    ? expandedZ
    : detailPopoverZ(props.layerIndex ?? 0) + zOffset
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
const activityDetailStyle = computed(() => computeSidePopoverStyle(460, 1, 1005))

function toggleActivityPopover(): void {
  activityOpen.value = !activityOpen.value
}
const todoMode = computed(() => (detail.value?.checklist.length ?? 0) > 0)

const columnOptions = computed(() => {
  const current = detail.value?.card.columnKey ?? props.card.columnKey
  return [
    { value: current, label: columnName(current) },
    ...allowedTargets.value.map(target => ({ value: target, label: columnName(target) })),
  ]
})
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
  // TickTick-style task popovers stay compact and sit directly beside the card。
  // 宽度 = 主内容约 428px + 右侧属性栏 210px（人工要求：侧栏加到 210 后主栏同步收窄）。
  const desiredWidth = Math.min(level === 0 ? 640 : level === 1 ? 580 : 520, availableWidth)
  const zIndex = detailPanelZ(level)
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
  // 即使指定了 preferredSide，若该侧剩余空间 < 360px 且另一侧空间更大，自动翻转避免被压成极窄竖条。
  const useRight = props.preferredSide !== undefined
    ? (props.preferredSide === 'right'
        ? !(rightSpace < 360 && leftSpace > rightSpace)
        : (leftSpace < 360 && rightSpace > leftSpace))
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

// 正文与验收标准共用一个编辑区（拆分/回填见 detail/body-criteria.ts）。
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
  const editors = bodyView.value
  if (editors === null) return
  if (editors.titleEditor !== null && document.activeElement !== editors.titleEditor) {
    editors.titleEditor.innerText = title.value
  }
  if (editors.bodyEditor !== null && document.activeElement !== editors.bodyEditor) {
    editors.bodyEditor.innerText = body.value
  }
}

function updateEditable(field: 'title' | 'body', event: Event): void {
  const element = event.currentTarget as HTMLElement
  if (field === 'title') {
    const raw = element.innerText
    const normalized = raw.replace(/[\r\n]+/g, ' ').slice(0, 240)
    title.value = normalized
    // 仅当归一化后的值确实与当前内容不同（且不是浏览器附加的末尾单个换行）时才写回，避免每次输入重置光标。
    if (raw !== normalized && raw.replace(/\r?\n$/, '') !== normalized) {
      element.innerText = normalized
    }
    return
  }
  const raw = element.innerText
  const normalized = raw.slice(0, 65_536)
  body.value = normalized
  if (raw !== normalized) element.innerText = normalized
}

function detailPanelElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.detail-panel[data-card-detail-id="${props.card.id}"]`)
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

async function openTagPicker(event?: MouseEvent): Promise<void> {
  const triggerRect = event?.currentTarget instanceof HTMLElement
    ? event.currentTarget.getBoundingClientRect()
    : undefined
  closeMoreMenu()
  tagPickerSelection.value = [...tagList.value]
  tagPickerQuery.value = ''
  tagPickerOpen.value = true
  await nextTick()
  const buttonRect = (triggerRect !== undefined && (triggerRect.width > 0 || triggerRect.height > 0))
    ? triggerRect
    : moreButton.value?.getBoundingClientRect()
  const pickerRect = tagPickerEl.value?.getBoundingClientRect()
  if (buttonRect !== undefined && pickerRect !== undefined) {
    const above = buttonRect.top - pickerRect.height - 8
    tagPickerPosition.value = {
      top: Math.round(above >= 12 ? above : Math.max(12, Math.min(buttonRect.bottom + 8, window.innerHeight - pickerRect.height - 12))),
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
  // 详情面板改状态是显式人工动作，不是拖拽：写 'manual' 才能让活动流与
  // transitions.triggered_by 如实反映来源。
  await action(() => api.moveCard(props.card.id, target, uuid(), { triggeredBy: 'manual' }).then(() => undefined))
}

async function addComment(): Promise<void> {
  const value = comment.value.trim()
  if (value === '') return
  await action(async () => {
    await api.addComment(props.card.id, value)
    comment.value = ''
    const input = commentsView.value?.commentInput ?? null
    if (input !== null) input.style.height = ''
  })
}

// 评论输入条常驻在讨论流末尾（原型如此）：底部「跳到评论」只负责滚到该节并聚焦。
async function openComments(): Promise<void> {
  scrollToSection('comments')
  await nextTick()
  commentsView.value?.commentInput?.focus()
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
  await nextTick(() => bodyView.value?.newChecklistInput?.focus())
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
  await nextTick(() => subtasksView.value?.newSubtaskInput?.focus())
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
    syncBodyEditorDom()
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
  syncBodyEditorDom()
  await nextTick(() => bodyView.value?.newChecklistInput?.focus())
}

// 正文编辑区在子组件里：Todo 互转后把新的正文推回 DOM（与 syncEditableDom 同口径）。
function syncBodyEditorDom(): void {
  const editor = bodyView.value?.bodyEditor ?? null
  if (editor !== null) editor.innerText = body.value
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
    : Math.max(12, Math.min(buttonRect.bottom + 8, window.innerHeight - menuRect.height - 12))
  moreMenuPosition.value = {
    top: Math.round(top),
    left: Math.round(Math.max(12, Math.min(buttonRect.right - menuRect.width, window.innerWidth - menuRect.width - 12))),
  }
}

async function goToSubtasks(): Promise<void>{
  closeMoreMenu()
  subtaskCreateOpen.value = true
  scrollToSection('tasks')
  await nextTick(() => subtasksView.value?.newSubtaskInput?.focus())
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
  const widthChanged = window.innerWidth !== viewport.value.width
  // 移动端软键盘弹出/收起只改变高度不改变宽度，不应关闭标签输入浮窗。
  if (widthChanged) {
    closeMoreMenu()
    closeTagPicker()
    subtaskMenu.value = null
    selectionQuote.value = null
  }
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
  positionRevision.value += 1
}

function handleScroll(event: Event): void {
  const target = event.target
  const panelElement = detailPanelElement()
  if (panelElement !== null && target instanceof Node && panelElement.contains(target)) {
    return
  }
  if (target instanceof Element && target.closest('.activity-popover, .activity-detail-popover, .tag-picker') !== null) {
    return
  }
  updatePosition()
}

function isTopDetailPanel(): boolean {
  const panels = [...document.querySelectorAll<HTMLElement>('.detail-panel[data-layer]')]
  if (panels.length === 0) return true
  const maxLayer = Math.max(...panels.map(el => Number(el.dataset.layer ?? 0)))
  return (props.layerIndex ?? 0) === maxLayer
}

function handleEscapeKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  if (retryAdapterOpen.value || runGroupOpen.value) return
  if (!isTopDetailPanel()) return
  // 子弹窗或下拉菜单打开时，交由它们自己消费 Esc。
  if (document.querySelector('.dialog-positioner, .app-select-list') !== null) return
  if (activityDetail.value !== null) {
    event.preventDefault()
    activityDetail.value = null
    return
  }
  if (selectionQuote.value !== null) {
    event.preventDefault()
    selectionQuote.value = null
    return
  }
  if (tagPickerOpen.value) {
    event.preventDefault()
    closeTagPicker()
    return
  }
  if (subtaskMenu.value !== null) {
    event.preventDefault()
    subtaskMenu.value = null
    return
  }
  if (moreMenuOpen.value) {
    event.preventDefault()
    closeMoreMenu()
    return
  }
  if (flagMenuOpen.value) {
    event.preventDefault()
    flagMenuOpen.value = false
    return
  }
  if (activityOpen.value) {
    event.preventDefault()
    activityOpen.value = false
    return
  }
  event.preventDefault()
  emit('close')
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
  // 底部工具坞、工具窗、子弹窗、下拉选项、卡片右键菜单、以及移动端全屏遮罩均不触发 pointerdown 穿透关闭。
  if (typeof element.closest === 'function' && element.closest('.detail-dismiss-layer, .tool-window, .tool-sheet-backdrop, .tools-dock, .dialog-positioner, .document-positioner, .knowledge-positioner, .notification-positioner, .global-agent-root, .app-select-list, .tag-picker, .card-context-menu') !== null) return
  if (typeof element.closest === 'function' && element.closest('.detail-panel') !== null) return
  emit('close')
}

function scrollToSection(section: 'tasks' | 'comments' | 'activity'): void {
  // 动态区在右侧栏（自身也是滚动容器），所以从面板根节点找，不能只查主滚动区。
  detailPanelElement()?.querySelector<HTMLElement>(`[data-detail-section="${section}"]`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

onMounted(() => {
  void load()
  window.addEventListener('resize', updatePosition)
  window.addEventListener('scroll', handleScroll, true)
  window.addEventListener('keydown', handleEscapeKey)
  document.addEventListener('pointerdown', handleOutsidePointerDown)
})
onBeforeUnmount(() => {
  if (detailRenderTimer !== undefined) clearTimeout(detailRenderTimer)
  window.removeEventListener('resize', updatePosition)
  window.removeEventListener('scroll', handleScroll, true)
  window.removeEventListener('keydown', handleEscapeKey)
  document.removeEventListener('pointerdown', handleOutsidePointerDown)
})
</script>

<template>
  <Dialog.Root open :modal="expanded" :close-on-escape="false" @open-change="event => { if (!event.open) emit('close') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Backdrop v-if="expanded" class="dialog-backdrop detail-backdrop" />
      <Dialog.Positioner class="detail-positioner" :class="{ expanded }" @click.self="!expanded && emit('close')">
        <div
          v-if="!expanded && (layerIndex ?? 0) === 0"
          class="detail-dismiss-layer"
          :style="{ zIndex: String(detailDismissZ(layerIndex ?? 0)) }"
          aria-hidden="true"
          @pointerdown.stop.prevent
          @click.stop.prevent="emit('close')"
        />
        <Dialog.Content class="detail-panel task-detail-panel" :class="{ expanded }" :style="panelStyle" :data-layer="layerIndex ?? 0" :data-card-detail-id="card.id">
          <DetailHeader
            :card="card"
            :project-path="projectPath"
            :due-date="dueDate"
            :priority="priority"
            :flag-menu-open="flagMenuOpen"
            :expanded="expanded"
            :busy="busy"
            @due-date-change="handleDueDateChange"
            @toggle-flag-menu="toggleFlagMenu"
            @set-priority="setPriority"
            @toggle-expand="expanded = !expanded"
            @archive="archiveCard"
          >
            <template #actions>
              <button v-if="card.type !== 'project'" class="icon-button" type="button" title="查看代码 Diff" aria-label="查看代码 Diff" @click="diffOpen = true"><FileDiff :size="17" /></button>
              <button class="icon-button" type="button" title="打开任务会话" aria-label="打开任务会话" @click="emit('openAgent', card)"><Bot :size="18" /></button>
              <button ref="moreButton" class="icon-button" type="button" title="更多操作" aria-label="更多操作" @click="toggleMoreMenu"><MoreHorizontal :size="18" /></button>
            </template>
          </DetailHeader>

          <!-- 失败/中断/执行横幅：原型把它放在头部正下方、横跨整个面板（原先在动态区里）。 -->
          <section
            v-if="retryableExecution !== null || activeExecution"
            class="detail-banner"
            :class="{ 'is-interrupted': interruptedExecution !== null && failedExecution === null && !activeExecution }"
            role="alert"
          >
            <div class="detail-banner-text">
              <TriangleAlert :size="16" />
              <span v-if="failedExecution !== null"><strong>最近一次执行失败</strong>：{{ failedExecution.resultSummary || 'Agent 进程异常退出，未产出结果。' }}</span>
              <span v-else-if="interruptedExecution !== null"><strong>最近一次执行因服务重启中断</strong>：{{ interruptedExecution.resultSummary || '可点击右侧按钮一键重试（已成功阶段不会重复计费）。' }}</span>
              <span v-else><strong>Agent 正在执行</strong>：结果会在执行结束后写入动态。</span>
            </div>
            <div class="detail-banner-actions">
              <button v-if="retryableExecution !== null" class="button button-secondary" type="button" :disabled="busy" @click="retryExecution"><RotateCcw :size="14" /> 原样重试</button>
              <button v-if="retryableExecution !== null" class="button button-secondary" type="button" :disabled="busy" @click="retryAdapterOpen = true"><ArrowRightLeft :size="14" /> 换 CLI 重试</button>
              <button v-if="activeExecution" class="detail-banner-stop" type="button" :disabled="busy" @click="action(() => api.stopCard(card.id))"><CircleStop :size="15" /> 停止</button>
            </div>
          </section>

          <!--
            编排进度：编排由拖卡/评论自动触发，这里只做展示，不提供「启动编排」按钮。
            有运行组时显示进度与入口；同时把**当前正在跑的角色与输出**露出来，
            否则用户只看到一个标题，不知道 agent 到底在干什么。
          -->
          <section v-if="latestRunGroupId !== null" class="detail-orchestrate">
            <div class="detail-orchestrate-main">
              <Workflow :size="14" class="detail-orchestrate-icon" />
              <span class="detail-orchestrate-label">
                {{ activeExecution ? '主 Agent 编排中' : '查看编排记录' }}
                <small>
                  <template v-if="activeRoleLabel !== null">
                    {{ activeRoleLabel }} 正在执行
                    <span class="detail-orchestrate-elapsed">已 {{ activeElapsedLabel }}</span>
                  </template>
                  <template v-else-if="activeExecution">由主 Agent 调遣子 agent 执行，它自己不读写</template>
                  <template v-else>最近一次编排运行组已结束，可查看各阶段执行记录</template>
                </small>
              </span>
              <button class="detail-run-group-link" type="button" @click="openRunGroup">
                <span v-if="runGroupProgress !== null" class="detail-run-progress">
                  {{ runGroupProgress.completed === 0 && runGroupProgress.total <= 1 && activeExecution ? '拆解中' : `${runGroupProgress.completed}/${runGroupProgress.total}` }}
                </span>
                查看运行组
              </button>
            </div>
            <!-- 实时输出摘录：让用户至少能看出 agent 在做什么，而不是干等 -->
            <pre v-if="liveOutputTail !== ''" class="detail-orchestrate-live">{{ liveOutputTail }}</pre>
          </section>

          <div v-if="expanded" class="task-meta-toolbar">
            <button class="button button-secondary" type="button" :disabled="busy" @click="saveCard"><Save :size="14" /> 保存全部</button>
          </div>

          <div v-if="expanded && (detail?.card.gitBranch ?? card.gitBranch)" class="card-git-info">
            <GitBranch :size="14" />
            <code>{{ detail?.card.gitBranch ?? card.gitBranch }}</code>
            <small v-if="detail?.card.worktreePath ?? card.worktreePath">{{ detail?.card.worktreePath ?? card.worktreePath }}</small>
          </div>

          <!-- 原型的两栏：左侧主内容（唯一滚动区），右侧 140px 属性栏（自带滚动）。 -->
          <div class="detail-layout">
            <div v-if="detail" ref="detailScroll" class="detail-scroll task-detail-scroll">
              <DetailBody
                ref="bodyView"
                v-model:checklist-draft="newChecklistTitle"
                :card-type="card.type"
                :is-review-card="isReviewCard"
                :todo-mode="todoMode"
                :body-text="body"
                :rendered-body="renderedBody"
                :checklist="detail.checklist"
                :tag-list="tagList"
                :document-review-id="detail.documentReview?.id ?? null"
                @update-editable="updateEditable"
                @save-editable="saveEditableContent"
                @toggle-todo="toggleTodoMode"
                @capture-selection="captureBodySelection"
                @toggle-checklist="toggleChecklist"
                @rename-checklist="renameChecklist"
                @delete-checklist="item => action(() => api.deleteChecklistItem(card.id, item.id))"
                @submit-checklist="addChecklist()"
                @open-document="emit('openDocument', $event)"
              />

              <details v-if="detail.moduleProgress?.length" class="module-progress" open>
                <summary>模块进度与发布顺序</summary>
                <div v-for="m in detail.moduleProgress" :key="m.id + m.module">
                  <strong>{{m.order ? m.order+' · ' : ''}}{{m.repo}} / {{m.module}}</strong>
                  <span> #{{m.number}} · {{m.role}} {{m.owners.join('、')}}</span>
                  <p v-if="m.branch"><code>{{m.branch}} {{m.head?.slice(0,8)}}</code></p>
                  <p>{{[m.phase ? phaseNames[m.phase] : '',m.execution,m.verification,m.note].filter(Boolean).join(' · ')}}</p>
                </div>
              </details>

              <DetailSubtasks
                ref="subtasksView"
                v-model:draft="newSubtaskTitle"
                :subtasks="detail.subtasks"
                :create-open="subtaskCreateOpen"
                @open="openSubtask"
                @menu="openSubtaskMenu"
                @submit="addSubtask"
                @close-create="closeSubtaskCreate"
              />

              <DetailComments
                ref="commentsView"
                v-model:draft="comment"
                :comments="detail.comments"
                :busy="busy"
                @submit="addComment"
              />
            </div>
            <div v-else class="detail-loading" style="min-height: 260px; display: flex; align-items: center; justify-content: center; width: 100%;">正在读取卡片上下文…</div>

            <DetailSidebar
              v-if="detail"
              :card="card"
              :due-date="dueDate"
              :priority="priority"
              :flag-menu-open="flagMenuOpen"
              :tags="tagList"
              :column-key="detail.card.columnKey"
              :column-options="columnOptions"
              @due-date-change="handleDueDateChange"
              @toggle-flag-menu="toggleFlagMenu"
              @set-priority="setPriority"
              @add-tag="openTagPicker"
              @move="moveTo"
            >
              <section v-if="card.type === 'memo'" class="memo-analysis-section">
                <h3><Sparkles :size="14" /> AI 分析</h3>
                <p v-if="detail?.card.memoAnalysis" class="memo-analysis-text">{{ detail.card.memoAnalysis }}</p>
                <p v-else class="muted-copy">{{ failedExecution !== null ? '上次分析失败' : '尚未分析' }}——你的原始输入已保存，可随时分析。</p>
                <button class="button button-secondary" type="button" :disabled="busy" @click="action(() => api.digestMemo(card.id))">
                  <Sparkles :size="14" /> {{ detail?.card.memoAnalysis ? '重新分析' : '立即分析' }}
                </button>
              </section>

              <DetailApproval
                v-model:rejection="rejection"
                :show-project-active="card.type === 'project' && props.projects !== undefined"
                :is-default-project="isDefaultProject"
                :can-review="canReview"
                :is-acceptance="detail.card.type === 'acceptance'"
                :can-convert-requirement="canConvertRequirement"
                :busy="busy"
                @set-active="emit('setActive', card.projectId)"
                @reject="reject"
                @approve="action(() => api.approve(card.id))"
                @convert-document="action(() => api.convertRequirementToDocument(card.id))"
              />

              <DetailActivity
                :items="activityItems"
                :preview="activityPreview"
                :failed-execution="failedExecution"
                :sandbox-issue="sandboxIssue"
                :can-retry="canRetry"
                :active-execution="activeExecution"
                :busy="busy"
                @toggle-all="toggleActivityPopover"
                @retry="retryExecution"
                @retry-adapter="retryAdapterOpen = true"
                @stop="action(() => api.stopCard(card.id))"
                @open-detail="openActivityDetail"
              />
            </DetailSidebar>
          </div>

          <footer v-if="detail" class="ticktick-footer">
            <span class="ticktick-project">✦ {{ projectName ?? 'workspace' }}</span>
            <button type="button" title="跳到评论" aria-label="跳到评论" @click="openComments"><MessageSquarePlus :size="18" /></button>
          </footer>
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
          <button type="button" @click="openTagPicker()"><Tags :size="17" /> 标签</button>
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
          <DetailActivityFeed :items="activityItems" @open="openActivityDetail" />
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
          <strong>{{ activityDetail.actor }} · {{ activityDetail.action }}</strong>
          <span v-if="activityDetail.status" class="activity-status" :data-status="activityDetail.status">{{ EXECUTION_STATUS_LABELS[activityDetail.status] ?? activityDetail.status }}</span>
          <button type="button" aria-label="关闭输出" title="关闭" @click="activityDetail = null"><X :size="15" /></button>
        </header>
        <div class="activity-detail-scroll vp-doc">
          <p v-if="activityDetailHtml === '' && activityDetailLoading" class="muted-copy">正在渲染输出…</p>
          <div v-else v-html="activityDetailHtml" />
        </div>
      </aside>
    </Teleport>
    <RetryWithAdapterDialog
      v-if="retryAdapterOpen"
      :card="card"
      :failed-adapter-type="failedExecution?.adapterType ?? latestExecution?.adapterType ?? null"
      @close="retryAdapterOpen = false"
      @retried="onRetriedWithAdapter"
    />

    <RunGroupDialog
      v-if="runGroupOpen && runGroupId !== null"
      :group-id="runGroupId"
      :card-id="card.id"
      @close="runGroupOpen = false; runGroupId = null"
    />

    <DiffViewerDialog
      v-if="diffOpen"
      :card-id="card.id"
      :title="`代码变更 · ${card.title}`"
      @close="diffOpen = false"
    />
  </Dialog.Root>
</template>
<style scoped>
.module-progress { margin: 12px 0; font-size: 13px; overflow-wrap:anywhere }
.module-progress summary { cursor:pointer; color:var(--accent) }
.module-progress div { padding: 8px 0; border-bottom: 1px solid var(--line-strong) }
.module-progress p { margin:3px 0; color:var(--ink-muted) }
</style>

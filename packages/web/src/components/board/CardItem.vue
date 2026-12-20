<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { combine } from '@atlaskit/pragmatic-drag-and-drop/utils/combine'
import {
  Bot,
  CheckCheck,
  ChartNoAxesCombined,
  Eye,
  Filter,
  Settings,
  Network,
  Users,
  Flag,
  GitBranch,
  Maximize2,
  Archive,
  PackageX,
  Pause,
  Play,
  RefreshCw,
  ScanSearch,
  TerminalSquare,
} from '@lucide/vue'
import { type ProjectAction, workTypeName } from './presentation.ts'
import type { BoardAction, Card, CardActivity, ColumnKey, Project, ProjectStatus } from '@zephyr-kanban/core'
import { needsCardAction, openCollaboration, phaseLabel } from '../../collaboration.ts'
import ReviewFixProgress from './ReviewFixProgress.vue'
import { cardCode } from '../../card-code.ts'
import { canAcceptCardDrop } from './drop-rules.ts'

const props = defineProps<{
  card: Card
  acceptance?: Card | undefined
  pending: boolean
  compact?: boolean
  moveTargets: readonly { key: ColumnKey; name: string }[]
  /** 状态机判据：某张卡能否进入某列。用于判定跨列拖拽落到本卡之前是否合法。 */
  canMove?: ((cardId: string, target: ColumnKey) => boolean) | undefined
  projectName: string
  reviewRow?: boolean
  projectPath?: string
  projectInfo?: Project | undefined
  canRecheck?: boolean
  analyzing?: BoardAction | undefined
  projectStatus?: ProjectStatus | undefined
  activity?: CardActivity | undefined
  /** 已归入版本容器时，所属版本的版本号（待发布列卡面上的归属徽标）。 */
  versionTitle?: string | null
  /** 单项目看板时隐藏每张卡上重复的项目名称徽标。 */
  singleProject?: boolean
}>()

const emit = defineEmits<{
  open: [card: Card, anchor: HTMLElement, forceOverview?: boolean]
  openSession: [card: Card]
  move: [cardId: string, target: ColumnKey, beforeCardId?: string]
  openTool: [kind: 'terminal' | 'agent', projectId: string]
  archive: [cardId: string]
  projectAction: [action: ProjectAction, projectId: string]
  attachWorktree: [card: Card]
  recheck: [card: Card]
  preview: [el: HTMLElement, pin: boolean]
  leavePreview: []
  dismissPreview: []
  /** 把本卡从版本容器中取出（清 versionCardId，卡仍留在待发布列）。 */
  unassignVersion: [cardId: string]
}>()

const root = ref<HTMLElement | null>(null)
const menu = ref<HTMLElement | null>(null)
const dragging = ref(false)
const contextMenu = ref<{ x: number; y: number } | null>(null)
let cleanup: (() => void) | undefined
let mediaQuery: MediaQueryList | undefined

function listenToViewportChanges(): void {
  const query = mediaQuery as (MediaQueryList & {
    addListener?: (listener: (event: MediaQueryListEvent) => void) => void
  }) | undefined
  if (query === undefined) return
  if (typeof query.addEventListener === 'function') query.addEventListener('change', handleViewportChange)
  else query.addListener?.(handleViewportChange)
}

function stopListeningToViewportChanges(): void {
  const query = mediaQuery as (MediaQueryList & {
    removeListener?: (listener: (event: MediaQueryListEvent) => void) => void
  }) | undefined
  if (query === undefined) return
  if (typeof query.removeEventListener === 'function') query.removeEventListener('change', handleViewportChange)
  else query.removeListener?.(handleViewportChange)
}

function closeContextMenu(): void {
  contextMenu.value = null
}

function openContextMenuAt(x: number, y: number): void {
  emit('dismissPreview')
  contextMenu.value = { x, y }
  void nextTick(() => {
    const rect = menu.value?.getBoundingClientRect()
    if (rect === undefined || contextMenu.value === null) return
    contextMenu.value = {
      x: Math.max(8, Math.min(contextMenu.value.x, window.innerWidth - rect.width - 8)),
      y: Math.max(8, Math.min(contextMenu.value.y, window.innerHeight - rect.height - 8)),
    }
  })
}

function openContextMenu(event: MouseEvent): void {
  event.preventDefault()
  // 系统长按也会触发 contextmenu（Android）；标记以避免随后的 click 误打开详情。
  longPressFired = true
  cancelLongPress()
  openContextMenuAt(event.clientX, event.clientY)
}

// 移动端长按卡片唤出菜单；短按仍是打开详情，长按后的 click 会被吞掉。
let longPressTimer: ReturnType<typeof setTimeout> | undefined
let longPressFired = false
let pressStart: { x: number; y: number } | null = null

function cancelLongPress(): void {
  if (longPressTimer !== undefined) clearTimeout(longPressTimer)
  longPressTimer = undefined
  pressStart = null
}

function handlePointerDown(event: PointerEvent): void {
  if (event.button === 2) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  longPressFired = false
  if (event.pointerType !== 'touch') return
  pressStart = { x: event.clientX, y: event.clientY }
  const { x, y } = pressStart
  longPressTimer = setTimeout(() => {
    longPressFired = true
    openContextMenuAt(x, y)
  }, 500)
}

function handlePressMove(event: PointerEvent): void {
  if (pressStart === null) return
  if (Math.abs(event.clientX - pressStart.x) > 10 || Math.abs(event.clientY - pressStart.y) > 10) cancelLongPress()
}

function openTrial() {
  if (root.value && props.acceptance?.projectId === props.card.projectId && props.acceptance)
    emit('open', props.acceptance, root.value)
}

function openFromTap(): void {
  if (longPressFired) {
    longPressFired = false
    return
  }
  if (root.value === null) return
  if (props.card.type === 'project') return preview(true)
  emit('open', props.card, root.value, false)
}

function teardownDragAndDrop(): void {
  cleanup?.()
  cleanup = undefined
}

function setupDragAndDrop(): void {
  teardownDragAndDrop()
  if (root.value === null || props.card.type === 'project' || mediaQuery?.matches === true) return
  cleanup = combine(
    draggable({
      element: root.value,
      getInitialData: () => ({
        kind: 'zephyr-card',
        cardId: props.card.id,
        sourceColumnKey: props.card.columnKey,
        // 版本容器卡的投放规则要排除「版本卡 / 项目卡」当来源，类型随拖拽数据带上。
        sourceCardType: props.card.type,
        // 版本按项目走：容器只收同项目的卡，项目号随拖拽数据带上。
        sourceProjectId: props.card.projectId,
      }),
      onDragStart: () => { dragging.value = true },
      onDrop: () => { dragging.value = false },
    }),
    dropTargetForElements({
      element: root.value,
      getData: () => ({ kind: 'zephyr-card-target', cardId: props.card.id, columnKey: props.card.columnKey }),
      canDrop: ({ source }) => canAcceptCardDrop({
        sourceKind: source.data.kind,
        sourceCardId: source.data.cardId,
        sourceColumnKey: source.data.sourceColumnKey,
        targetCardId: props.card.id,
        targetColumnKey: props.card.columnKey,
        isTransitionAllowed: props.canMove ?? (() => false),
      }),
      onDrop: ({ source }) => {
        if (typeof source.data.cardId === 'string') emit('move', source.data.cardId, props.card.columnKey, props.card.id)
      },
    }),
  )
}

function handleViewportChange(): void {
  setupDragAndDrop()
}

function openFromMenu(): void {
  // 菜单「打开卡片详情」= 概览浮窗,单项目模式下也不被「点击即切换」劫持。
  if (root.value !== null) emit('open', props.card, root.value, true)
  closeContextMenu()
}

function moveFromMenu(target: ColumnKey): void {
  emit('move', props.card.id, target)
  closeContextMenu()
}

function archiveFromMenu(): void {
  emit('archive', props.card.id)
  closeContextMenu()
}

function unassignFromMenu(): void {
  emit('unassignVersion', props.card.id)
  closeContextMenu()
}

function attachWorktreeFromMenu(): void {
  emit('attachWorktree', props.card)
  closeContextMenu()
}

function launchProjectAction(action: ProjectAction): void {
  if (props.card.projectId) emit('projectAction', action, props.card.projectId)
  closeContextMenu()
}

function launch(kind: 'terminal' | 'agent'): void {
  if (props.card.projectId) emit('openTool', kind, props.card.projectId)
  closeContextMenu()
}

const development = computed(() => !!props.card.projectId && props.card.mode !== 'work')
function preview(pin: boolean, event?: PointerEvent) {
  if (props.card.type !== 'project' || !root.value || contextMenu.value || event?.pointerType === 'touch') return
  emit('preview', root.value, pin)
}

const typeLabel = computed(() => props.card.mode === 'work' ? workTypeName(props.card) : ({
  refactor:'重构',contract:'契约',integration:'联调',decision:'决策',
  project: '项目',
  requirement: '需求',
  feature: '功能',
  bug: '缺陷',
  task: '任务',
  acceptance: props.card.inactiveAcceptance ? '验收已失效' : '验收',
  memo: '备忘',
  version: '版本',
})[props.card.type])

const priorityLabel = computed(() => ({
  high: '高',
  medium: '中',
  low: '低',
  none: '',
})[props.card.priority])

const displayTitle = computed(() => {
  if (props.card.type === 'project') return props.projectName
  // 文档审阅卡在卡面上剥离冗余的「文档审阅 | 路径 | 」前缀（兼容半角 | 与全角 ｜/│），只显示清晰文件名。
  if (props.card.reviewKind === 'document' && /[|｜│]/.test(props.card.title)) {
    const last = props.card.title.split(/[|｜│]/).pop()?.trim()
    if (last) return last
  }
  return props.card.title
})

/** 卡面摘要：清洗原始 Markdown 符号与知识修改机读头，避免把 `Target:` / `#` 直接裸露在看板卡面上。 */
const displaySummary = computed(() => {
  const raw = props.card.body.trim()
  if (raw === '') return ''
  if (props.card.type === 'project' && props.projectPath && raw === props.projectPath.trim()) return ''
  if (props.card.reviewKind === 'knowledge_change' || /^Target:\s+\S+/i.test(raw)) {
    const target = /Target:\s*([^\s\n]+)/i.exec(raw)?.[1]
    const memType = /Memory type:\s*([^\s\n]+)/i.exec(raw)?.[1]
    const typeText = memType === 'decision' ? '决策记录'
      : memType === 'convention' ? '工程约定'
      : memType === 'finding' ? '项目发现'
      : memType ?? ''
    if (target) return `更新 ${target}${typeText ? ` · ${typeText}` : ''}，点击查看变更详情`
  }
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^>\s*/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
})

/** 模板化的审阅默认验收文案在待审阅列每张卡重复出现，卡面隐藏以减少噪音（详情浮窗内仍完整可见）。 */
const showCardFooter = computed(() => {
  const criteria = props.card.acceptanceCriteria.trim()
  if (criteria === '') return false
  if (props.card.reviewKind === 'document' || props.card.reviewKind === 'knowledge_change') return false
  return true
})

const showProjectChip = computed(() => props.card.type !== 'project' && !props.singleProject)
const visibleTags = computed(() => props.card.tags.filter(tag => tag !== props.projectName && !(props.card.type === 'project' && tag === '项目卡') && !tag.startsWith('rs:')).slice(0, 3))
const hasLabels = computed(() => (
  showProjectChip.value
  || (props.card.columnKey === 'release' && Boolean(props.versionTitle))
  || visibleTags.value.length > 0
))

// 进度条只显示「已完成/总数」；待测试数量与百分比保留在 aria-label / title 里，信息不丢。
const progressLabel = computed(() => {
  const progress = props.card.taskProgress
  if (props.card.mode === 'work') return '工作进度 · 完成 ' + progress?.completed + '/' + progress?.total
  if (progress === undefined) return '开发进度'
  const base = `开发进度：已完成 ${progress.completed}/${progress.total} 项，整体进度 ${progress.percent}%`
  // 待测试子任务计数只对功能卡有意义（汇总口径），任务卡恒为 0 不展示。
  return progress.testing > 0 ? `${base}，其中 ${progress.testing} 个子任务待测试` : base
})

onMounted(() => {
  document.addEventListener('pointerdown', closeContextMenu)
  window.addEventListener('scroll', closeContextMenu, true)
  window.addEventListener('resize', closeContextMenu)
  mediaQuery = window.matchMedia('(max-width: 620px)')
  listenToViewportChanges()
  setupDragAndDrop()
})

onBeforeUnmount(() => {
  cancelLongPress()
  teardownDragAndDrop()
  stopListeningToViewportChanges()
  mediaQuery = undefined
  document.removeEventListener('pointerdown', closeContextMenu)
  window.removeEventListener('scroll', closeContextMenu, true)
  window.removeEventListener('resize', closeContextMenu)
})
</script>

<template>
  <article
    ref="root"
    class="board-card"
    :class="{ 'is-dragging': dragging, 'is-pending': pending, 'review-row': reviewRow }"
    :data-type="card.type"
    :data-project-status="card.type === 'project' ? projectStatus : undefined"
    @pointerdown="handlePointerDown"
    @pointerenter="preview(false, $event)"
    @pointerleave="card.type === 'project' && emit('leavePreview')"
    @pointermove="handlePressMove"
    @pointerup="cancelLongPress"
    @pointercancel="cancelLongPress"
    @contextmenu="openContextMenu"
  >
    <button v-if="reviewRow" class="card-open" type="button" :title="displayTitle" @click="openFromTap">
      <span class="member-code">{{ cardCode(card) }}</span>
      <span class="member-title">{{ displayTitle }}</span>
      <span v-if="analyzing || activity?.running || activity?.queued" class="row-status">
        {{ analyzing ? '复查中' : activity?.running ? '执行中' : '排队中' }}
      </span>
      <span v-else-if="card.phase" class="row-status flow-phase" :data-phase="card.manualChecks ? 'manual' : card.phase">{{ phaseLabel(card) }}</span>
      <span v-else class="row-status priority-chip" :data-priority="card.priority">{{ card.priority === 'none' ? '未分级' : priorityLabel }}</span>
    </button>
    <button v-else class="card-open" type="button" @click="openFromTap">
      <header class="card-meta">
        <span class="type-chip">
          <span class="type-dot" aria-hidden="true" />
          {{ card.reviewFix ? '审查修复' : typeLabel }}
        </span>
        <span v-if="card.type === 'project' && projectInfo?.lastReviewedAt" class="reviewed-mark"
          :title="'最近一次 AI 审查 · ' + new Date(projectInfo.lastReviewedAt).toLocaleString()">
          <CheckCheck :size="13" />AI 已审查
        </span>
        <span
          v-if="card.priority !== 'none'"
          class="priority-chip card-meta-priority"
          :data-priority="card.priority"
          :title="`优先级：${priorityLabel}`"
        >
          <Flag :size="10" aria-hidden="true" />
          {{ priorityLabel }}
        </span>
        <span v-if="card.type === 'project' && projectStatus === 'archived'" class="project-status-badge is-archived">已归档</span>
        <span v-else-if="card.type === 'project' && projectStatus === 'paused'" class="project-status-badge is-paused">已暂停</span>
        <span v-if="analyzing" class="activity-chip activity-running"><RefreshCw :size="11" class="spin" /> {{ analyzing === 'recheck' ? '复查中' : analyzing === 'draft' ? '分析中' : '拆解中' }}</span>
        <span v-for="m in compact ? [] : card.modules?.slice(0,2)" :key="m.id" class="activity-chip" :title="[m.repo,m.role,...m.owners].join(' · ')">{{ m.name }} · {{ m.role }}</span>
        <span v-if="acceptance" class="activity-chip flow-phase" data-phase="in_acceptance"
          :title="'打开 ' + cardCode(acceptance) + ' 试运行与验收'" @click.stop="openTrial"><Play :size="12" />去验收</span>
        <span v-else-if="!analyzing && card.phase" class="activity-chip flow-phase" :data-phase="card.manualChecks ? 'manual' : card.phase" :title="card.phaseNote" @click.stop="needsCardAction(card.phase) || card.phase === 'awaiting_merge' || card.phase === 'in_acceptance' ? openFromTap() : openCollaboration(card)">{{ phaseLabel(card) }}</span>
        <span v-else-if="!analyzing && activity?.running" class="activity-chip activity-running" title="Agent 正在执行"><RefreshCw :size="11" class="spin" aria-hidden="true" /> 执行中</span>
        <span v-else-if="activity?.queued" class="activity-chip activity-queued" title="队列等待中">排队</span>
        <span v-if="!analyzing && activity !== undefined && activity.failed && !activity.running && !activity.queued" class="activity-chip activity-failed" title="最近一次执行失败，可在卡片详情中查看原因并重试">失败</span>
        <span v-else-if="!analyzing && activity !== undefined && activity.interrupted && !activity.running && !activity.queued" class="activity-chip activity-interrupted" title="服务重启导致执行中断，请打开卡片重新执行或重试">已中断</span>
        <span v-if="compact && card.taskProgress?.total && card.columnKey === 'dev'" class="compact-progress"
          :aria-label="progressLabel" :title="progressLabel">{{ card.taskProgress.completed }}/{{ card.taskProgress.total }}</span>
        <span v-if="compact && showProjectChip" class="compact-project" :title="projectName">{{ projectName }}</span>
        <span v-if="card.type !== 'project'" class="card-id">{{ cardCode(card) }}</span>
      </header>
      <h3 :title="displayTitle">{{ displayTitle }}</h3>
      <template v-if="!compact">
        <span v-if="card.dependencyNumbers?.length" class="activity-chip" @click.stop="openCollaboration(card)">依赖 #{{card.dependencyNumbers.join('、#')}}</span>
        <p v-if="card.type === 'project' && projectPath" class="project-path-line" :title="projectPath">{{ projectPath }}</p>
        <div v-if="projectInfo?.repoCount" class="card-labels"><span>{{ projectInfo.repoCount }} 个仓库 · {{ projectInfo.moduleCount }} 个模块</span></div>
        <div v-if="hasLabels"  class="card-labels">
          <span v-if="showProjectChip" class="project-chip" :title="projectName">{{ projectName }}</span>
          <span v-if="card.columnKey === 'release' && versionTitle" class="version-chip" :title="`版本 ${versionTitle}`">版本 {{ versionTitle }}</span>
          <span v-for="tag in visibleTags" :key="tag" :title="tag">{{ tag }}</span>
        </div>
        <div
          v-if="(card.type === 'feature' || card.type === 'task' || (card.mode === 'work' && card.type === 'requirement')) && card.columnKey === 'dev' && card.taskProgress && card.taskProgress.total > 0"
          class="feature-progress"
          :aria-label="progressLabel"
          :title="progressLabel"
        >
          <div class="p-track"><div class="p-fill" :style="{ width: `${card.taskProgress.percent}%` }" /></div>
          <span>{{ card.taskProgress.completed }}/{{ card.taskProgress.total }} 项</span>
        </div>
        <p v-if="!card.reviewFix && displaySummary" class="card-summary">{{ displaySummary }}</p>
        <footer v-if="!card.reviewFix && showCardFooter" class="card-footer" :title="card.acceptanceCriteria">
          <CheckCheck :size="14" aria-hidden="true" />
          <span>{{ card.acceptanceCriteria }}</span>
        </footer>
      </template>
    </button>
    <ReviewFixProgress v-if="card.reviewFix" :batch="card.reviewFix" @open="(member, anchor) => emit('open', member, anchor)" />
    <button v-if="card.type === 'project'" type="button" class="preview-trigger" :aria-label="'预览项目 ' + projectName" title="预览项目" @pointerdown.stop @click.stop="preview(true)">
      <Eye :size="15" />
    </button>
    <Teleport to="body">
      <div
        v-if="contextMenu"
        class="context-menu-backdrop"
        aria-hidden="true"
        @pointerdown.stop.prevent
        @click.stop.prevent="closeContextMenu"
      />
      <menu
        v-if="contextMenu"
        ref="menu"
        class="card-context-menu"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
        @pointerdown.stop
      >
        <button type="button" @click="openFromMenu"><Maximize2 :size="15" /> {{ card.type === 'project' ? '打开项目详情' : '打开卡片详情' }}</button>
        <template v-if="card.type === 'project'">
          <button type="button" @click="launchProjectAction('filter')"><Filter :size="15" /> 只看此项目</button>
          <button type="button" @click="launchProjectAction('overview')"><ChartNoAxesCombined :size="15" /> 查看项目总览</button>
          <span class="context-menu-separator" />
          <button type="button" @click="launchProjectAction('settings')"><Settings :size="15" /> 项目设置</button>
          <button type="button" @click="launchProjectAction('repos')"><Network :size="15" /> 仓库与模块</button>
          <button type="button" @click="launchProjectAction('git')"><GitBranch :size="15" /> Git 管理</button>
          <button type="button" @click="launchProjectAction('launcher')"><Play :size="15" /> 项目启动器</button>
          <button type="button" @click="launchProjectAction('collaboration')"><Users :size="15" /> 多 Agent 协同</button>
          <span class="context-menu-separator" />
          <button type="button" @click="launchProjectAction('review')"><ScanSearch :size="15" /> AI 审查项目</button>
        </template>
        <template v-if="development">
          <button type="button" @click="launch('agent')"><Bot :size="15" /> 用 Agent 打开</button>
          <button type="button" @click="launch('terminal')"><TerminalSquare :size="15" /> 在项目终端中打开</button>
        </template>
        <template v-if="card.type === 'project'">
          <span class="context-menu-separator" />
          <button type="button" @click="launchProjectAction('toggle-status')">
            <Play v-if="projectStatus === 'paused'" :size="15" />
            <Pause v-else :size="15" />
            {{ projectStatus === 'paused' ? '恢复项目' : '暂停项目' }}
          </button>
          <button class="context-menu-danger" type="button" @click="launchProjectAction('archive')"><Archive :size="15" /> 归档项目</button>
        </template>
        <template v-else>
          <button v-if="canRecheck" type="button" :disabled="!!analyzing || activity?.running || activity?.queued" @click="closeContextMenu(); emit('recheck', card)"><ScanSearch :size="15" /> 再次审查此问题</button>
          <button v-if="development && ['task','feature','bug'].includes(card.type)" type="button" @click="closeContextMenu(); openCollaboration(card)"><GitBranch :size="15" /> 协同、拆分与依赖</button>
          <span v-if="moveTargets.length" class="context-menu-label">移动到</span>
          <button v-for="target in moveTargets" :key="target.key" type="button" @click="moveFromMenu(target.key)">{{ target.name }}</button>
          <template v-if="props.versionTitle !== null && props.versionTitle !== undefined">
            <span class="context-menu-separator" />
            <button type="button" @click="unassignFromMenu"><PackageX :size="15" /> 从版本 {{ props.versionTitle }} 取出</button>
          </template>
          <span v-if="development" class="context-menu-separator" />
          <button v-if="development && card.gitBranch === null" type="button" @click="attachWorktreeFromMenu"><GitBranch :size="15" /> 使用现有工作树</button>
          <button v-else-if="development" type="button" disabled><GitBranch :size="15" /> 已关联 {{ card.gitBranch }}</button>
          <span class="context-menu-separator" />
          <button class="context-menu-danger" type="button" @click="archiveFromMenu"><Archive :size="15" /> 归档卡片</button>
        </template>
      </menu>
    </Teleport>
  </article>
</template>

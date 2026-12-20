<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { FileText, FolderPlus, PackagePlus, Plus } from '@lucide/vue'
import { canRecheck, type ProjectAction } from './presentation.ts'
import ModulePicker from './ModulePicker.vue'
import type { BoardAction, BoardMode, Card, CardActivity, Column, ColumnKey, Project, ProjectStatus } from '@zephyr-kanban/core'
import CardItem from './CardItem.vue'
import ReviewGroupCard from './ReviewGroupCard.vue'
import VersionCard from './VersionCard.vue'

const props = defineProps<{
  column: Column
  cards: readonly Card[]
  /** 看板全量卡片：版本容器的成员清单要从这里找（成员已从列内列表隐藏）。 */
  boardCards: readonly Card[]
  movingCards: ReadonlySet<string>
  canMove: (cardId: string, target: ColumnKey) => boolean
  allColumns: readonly Column[]
  mobileActive: boolean
  projects: readonly Project[]
  cardActivity: Readonly<Record<string, CardActivity>>
  mode?: BoardMode
  compact?: boolean
  analyzing?: ReadonlyMap<string, BoardAction>
  /** 正在发布中的版本卡 id（禁用该卡的发布按钮，防重复点击）。 */
  releasingVersionId?: string | null
}>()

const emit = defineEmits<{
  move: [cardId: string, columnKey: ColumnKey, beforeCardId?: string]
  open: [card: Card, anchor: HTMLElement, forceOverview?: boolean]
  previewProject: [card: Card, anchor: HTMLElement, pin: boolean]
  leavePreview: []
  dismissPreview: []
  openSession: [card: Card]
  openTool: [kind: 'terminal' | 'agent', projectId: string]
  archive: [cardId: string]
  projectAction: [action: ProjectAction, projectId: string, column?: ColumnKey, repoId?: string]
  openCard: [id: string]
  recheck: [card: Card]
  recheckGroup: [members: readonly Card[]]
  reviewFix: [ids: string[]]
  addProject: []
  quickAdd: [columnKey: ColumnKey, title: string, projectId: string | null, beforeCardId?: string, moduleId?: string]
  addRequirement: []
  attachWorktree: [card: Card]
  createVersion: []
  releaseVersion: [versionCardId: string]
  assignVersion: [cardId: string, versionCardId: string]
  moveAndAssignVersion: [cardId: string, versionCardId: string]
  unassignVersion: [cardId: string]
  versionAction: [action: 'release' | 'rename', card: Card]
}>()

const root = ref<HTMLElement | null>(null)
const acceptanceCards = computed(() => new Map(props.boardCards
  .filter(c => c.type === 'acceptance' && c.sourceCardId && c.columnKey === 'test' && !c.archivedAt && !c.inactiveAcceptance)
  .map(c => [c.sourceCardId, c])))
const active = ref(false)
const quickProject = ref('')
const quickModule = ref('')
watch(quickProject, () => { quickModule.value = '' })
const quickAddOpen = ref(false)
const quickAddTitle = ref('')
const quickAddInput = ref<HTMLInputElement | null>(null)
let cleanup: (() => void) | undefined

const expanded = ref(new Set<string>())
function canRecheckMember(card: Card) {
  const activity = props.cardActivity[card.id]
  return !props.analyzing?.has(card.id) && !props.movingCards.has(card.id) &&
    !activity?.running && !activity?.queued && canRecheck(card, props.boardCards)
}

function toggleGroup(id: string) {
  if (expanded.value.has(id)) expanded.value.delete(id)
  else expanded.value.add(id)
}

// 只收纳当前筛选范围内、来自项目审查的缺陷。保留第一张卡的排序位置。
const reviewGroups = computed(() => {
  const groups = new Map<string, Card[]>()
  if (props.column.key !== 'ready' || props.mode === 'work') return groups
  const sources = new Map(props.boardCards.filter(c => c.type === 'project').map(c => [c.id, c.projectId]))
  for (const card of props.cards) {
    if (card.type !== 'bug' || card.parentCardId || !card.projectId || !card.sourceCardId ||
        sources.get(card.sourceCardId) !== card.projectId) continue
    const group = groups.get(card.projectId) ?? []
    group.push(card)
    groups.set(card.projectId, group)
  }
  return groups
})
// 待审阅列按审阅种类分组：文档审阅 / 知识修改 / 其它。
const sections = computed<readonly { label: string | null; cards: readonly Card[] }[]>(() => {
  if (props.column.key !== 'review' || props.mode === 'work') return [{ label: null, cards: props.cards }]
  const documents = props.cards.filter(card => card.reviewKind === 'document')
  const knowledge = props.cards.filter(card => card.reviewKind === 'knowledge_change')
  const others = props.cards.filter(card => card.reviewKind === null)
  return [
    ...(documents.length > 0 ? [{ label: '文档审阅', cards: documents } as const] : []),
    ...(knowledge.length > 0 ? [{ label: '知识修改', cards: knowledge } as const] : []),
    ...(others.length > 0 ? [{ label: '其它', cards: others } as const] : []),
  ]
})

// 每个项目只在第一张审查缺陷的位置渲染一次。组头与子卡分别处理拖拽。
interface ColumnEntry {
  key: string
  card: Card
  review?: { projectId: string; name: string; members: readonly Card[]; expanded: boolean }
  items: readonly Card[]
}
const cardGroups = computed(() => {
  const grouped = new Map<string, Card[]>()
  for (const members of reviewGroups.value.values()) {
    for (const member of members) grouped.set(member.id, members)
  }
  return sections.value.map(({ label, cards }) => {
    const entries: ColumnEntry[] = []
    for (const card of cards) {
      const members = grouped.get(card.id)
      if (!members || !card.projectId) {
        entries.push({ key: card.id, card, items: [card] })
        continue
      }
      if (members[0]?.id !== card.id) continue
      const projectId = card.projectId
      const name = props.projects.find(p => p.id === projectId)?.name ?? '当前项目'
      const isOpen = expanded.value.has(projectId)
      entries.push({
        key: 'review-' + projectId, card,
        review: { projectId, name, members, expanded: isOpen },
        items: isOpen ? members : [],
      })
    }
    return { label, entries }
  })
})

// 需求池与待开发列支持快速建卡；其他列由工作流流转产生卡片。
const supportsQuickAdd = computed(() => props.column.key === 'backlog' || props.column.key === 'ready')

// 版本容器（release 列）：归入某张版本卡的普通卡、以及卡面上显示的所属版本号。
function versionMembersOf(versionCardId: string): readonly Card[] {
  // 成员跟随容器所在列：待发布列的容器收待发布成员，已上线列的容器收已上线成员。
  // 上游列上预先挂了归属（planned）的卡不算进容器，也不在这里展示。
  const container = props.boardCards.find(card => card.id === versionCardId)
  if (container === undefined) return []
  return props.boardCards.filter(card => card.versionCardId === versionCardId && card.columnKey === container.columnKey)
}

function versionTitleOf(card: Card): string | null {
  if (card.versionCardId === null) return null
  return props.cards.find(item => item.id === card.versionCardId)?.title ?? null
}

async function openQuickAdd(): Promise<void> {
  quickProject.value = ''
  quickAddOpen.value = true
  await nextTick(() => quickAddInput.value?.focus())
}

watch(() => props.mode, () => { quickAddOpen.value = false; quickAddTitle.value = '' })

function closeQuickAdd(event: FocusEvent): void {
  if (event.relatedTarget instanceof Node && (event.currentTarget as Element).contains(event.relatedTarget)) return
  if (quickAddTitle.value.trim() === '') quickAddOpen.value = false
}

function submitQuickAdd(): void {
  const title = quickAddTitle.value.trim()
  if (title === '') return
  // 新卡排在列内第一位。
  emit('quickAdd', props.column.key, title, quickProject.value || null, props.cards[0]?.id, props.mode === 'work' ? undefined : quickModule.value || undefined)
  quickAddTitle.value = ''
  void nextTick(() => quickAddInput.value?.focus())
}

function projectStatusOf(projectId: string | null): ProjectStatus | undefined {
  return props.projects.find(project => project.id === projectId)?.status
}

onMounted(() => {
  if (root.value === null) return
  cleanup = dropTargetForElements({
    element: root.value,
    getData: () => ({ kind: 'zephyr-column', columnKey: props.column.key }),
    canDrop: ({ source }) => (
      (source.data.kind === 'zephyr-review-group' && props.column.key === 'dev' && props.mode !== 'work') ||
      source.data.kind === 'zephyr-card'
      && typeof source.data.cardId === 'string'
      && (source.data.sourceColumnKey === props.column.key || props.canMove(source.data.cardId, props.column.key))
    ),
    onDragEnter: () => { active.value = true },
    onDragLeave: () => { active.value = false },
    onDrop: ({ source, location }) => {
      active.value = false
      if (source.data.kind === 'zephyr-review-group' && Array.isArray(source.data.ids)) {
        emit('reviewFix', source.data.ids)
        return
      }
      if (location.current.dropTargets[0]?.data.kind === 'zephyr-card-target') return
      if (typeof source.data.cardId === 'string') emit('move', source.data.cardId, props.column.key)
    },
  })
})

onBeforeUnmount(() => cleanup?.())
</script>

<template>
  <section ref="root" class="board-column" :class="{ 'is-drop-target': active, 'mobile-active': mobileActive }" :data-column="column.key">
    <header class="column-header">
      <h2>{{ column.name }}</h2>
      <span class="column-count">{{ cards.length }}</span>
      <button
        v-if="supportsQuickAdd"
        class="column-add"
        type="button"
        :aria-label="`在${column.name}新建卡片`"
        :title="`在${column.name}新建卡片`"
        @click="column.key === 'backlog' ? emit('addRequirement') : openQuickAdd()"
      ><Plus :size="14" /></button>
    </header>
    <div class="card-list">
      <form v-if="quickAddOpen" class="quick-add" @focusout="closeQuickAdd" @submit.prevent="submitQuickAdd">
        <input
          ref="quickAddInput"
          v-model="quickAddTitle"
          maxlength="240"
          :placeholder="mode === 'work' ? '添加 Todo，回车创建' : '添加卡片，回车创建'"
          :aria-label="`在${column.name}新建卡片`"
          @keydown.esc="quickAddOpen = false"
        />
        <div class="quick-target">
          <select v-model="quickProject" aria-label="卡片所属项目">
            <option value="">未分配</option>
            <option v-for="p in projects.filter(item => item.status === 'active')" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
          <button class="button" type="submit" :disabled="!quickAddTitle.trim()">添加</button>
        </div>
        <ModulePicker v-if="mode !== 'work' && quickProject" v-model="quickModule"
          :project="projects.find(p => p.id === quickProject)" />
      </form>
      <template v-for="group in cardGroups" :key="group.label ?? 'all'">
        <p v-if="group.label !== null" class="review-group-title">{{ group.label }} · {{ group.entries.length }}</p>
        <template v-for="{ key, card: entry, review, items } in group.entries" :key="key">
          <VersionCard
            v-if="entry.type === 'version'"
            :card="entry"
            :members="versionMembersOf(entry.id)"
            :compact="compact"
            :project-name="projects.find(project => project.id === entry.projectId)?.name ?? '未分配'"
            :releasing="releasingVersionId === entry.id"
            :can-move="canMove"
            @open="(card, anchor) => emit('open', card, anchor)"
            @release="versionCardId => emit('releaseVersion', versionCardId)"
            @assign="(cardId, versionCardId) => emit('assignVersion', cardId, versionCardId)"
            @move-and-assign="(cardId, versionCardId) => emit('moveAndAssignVersion', cardId, versionCardId)"
            @unassign="cardId => emit('unassignVersion', cardId)"
            @version-action="(action, card) => emit('versionAction', action, card)"
          />
          <div v-else class="card-entry"
            :class="{ 'review-tree': review?.expanded, 'is-compact': compact }"
            :role="review ? 'group' : undefined"
            :aria-label="review ? review.name + ' 审查问题' : undefined">
            <ReviewGroupCard
              v-if="review"
              :members="review.members"
              :project-name="review.name"
              :compact="compact"
              :expanded="review.expanded"
              :can-recheck="canRecheckMember"
              :analyzing="analyzing"
              @recheck="member => emit('recheck', member)"
              @recheck-group="emit('recheckGroup', review.members)"
              @toggle="toggleGroup(review.projectId)"
              @start="emit('reviewFix', review.members.map(member => member.id))"
              @open="(member, anchor) => emit('open', member, anchor)"
            />
            <div v-for="card in items" :key="card.id" class="card-node">
              <CardItem
                :card="card"
                :acceptance="card.columnKey === 'test' ? acceptanceCards.get(card.id) : undefined"
                :review-row="!!review"
                :pending="movingCards.has(card.id)"
                :compact="compact"
                :activity="cardActivity[card.id]"
                :project-name="projects.find(project => project.id === card.projectId)?.name ?? '未分配'"
                :project-path="projects.find(project => project.id === card.projectId)?.path ?? ''"
                :project-info="card.type === 'project' ? projects.find(p => p.id === card.projectId) : undefined"
                :can-recheck="canRecheck(card, boardCards)"
                :analyzing="analyzing?.get(card.id)"
                @recheck="emit('recheck', card)"
                @preview="(el, pin) => emit('previewProject', card, el, pin)"
                @leave-preview="emit('leavePreview')"
                @dismiss-preview="emit('dismissPreview')"
                :project-status="projectStatusOf(card.projectId)"
                :move-targets="allColumns.filter(target => canMove(card.id, target.key)).map(target => ({ key: target.key, name: target.name }))"
                :can-move="canMove"
                :version-title="column.key === 'release' ? versionTitleOf(card) : null"
                :single-project="!!review || (projects.length <= 1 && !!card.projectId)"
                @open="(card, anchor, forceOverview) => emit('open', card, anchor, forceOverview)"
                @open-session="card => emit('openSession', card)"
                @open-tool="(kind, projectId) => emit('openTool', kind, projectId)"
                @move="(cardId, target, beforeCardId) => emit('move', cardId, target, beforeCardId)"
                @archive="cardId => emit('archive', cardId)"
                @project-action="(action, projectId) => emit('projectAction', action, projectId)"
                @attach-worktree="card => emit('attachWorktree', card)"
                @unassign-version="cardId => emit('unassignVersion', cardId)"
              />
            </div>
          </div>
        </template>
      </template>
      <button
        v-if="mode !== 'work' && projects.length && column.key === 'release'"
        class="add-project-card create-version-card"
        type="button"
        aria-label="创建新版本"
        title="创建新版本"
        @click="emit('createVersion')"
      ><PackagePlus :size="15" /> 创建新版本</button>
      <button
        v-if="column.key === 'project'"
        class="add-project-card"
        type="button"
        @click="emit('addProject')"
      ><FolderPlus :size="15" /> 添加项目</button>
      <div v-if="mode === 'work' && column.key === 'backlog'" class="work-start" :class="{ 'has-goals': cards.length }">
        <div v-if="!cards.length" class="work-intro">
          <FileText :size="18" aria-hidden="true" />
          <strong>从一个工作目标开始</strong>
          <p>输入目标或导入工作文档。审阅方案后，可让 AI 拆成 Todo，逐项跟进与交付。</p>
        </div>
        <button type="button" class="button" @click="emit('addRequirement')">
          <Plus :size="15" aria-hidden="true" /> 新建工作目标
        </button>
      </div>
      <div v-else-if="cards.length === 0 && column.key !== 'project' && (column.key !== 'release' || !projects.length || mode === 'work')" class="column-empty">
        <span />
        空
      </div>
    </div>
  </section>
</template>

<style scoped>
.card-entry, .card-node { display: contents; }
.review-tree {
  display: block;
  flex: none;
  min-width: 0;
  padding: 0 10px 9px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--paper);
  box-shadow: 0 1px 3px rgb(15 23 42 / 5%);
}
.review-tree .review-group-card {
  position: sticky;
  top: var(--mobile-tabs-height, -6px);
  z-index: 3;
  background: var(--paper);
  border: 0;
  border-radius: 10px 10px 0 0;
  border-bottom: 1px solid var(--line);
  box-shadow: none;
  transform: none;
  gap: 7px;
  padding: 12px 4px 10px;
  margin-bottom: 4px;
}
.review-tree .review-group-card::before { display: none; }
.review-tree .card-node { display: block; }
.review-tree.is-compact { padding-inline: 6px; }
.review-tree.is-compact .review-group-card { padding-block: 7px; }
.work-start { display: grid; padding: 14px; gap: 14px; border: 1px dashed var(--line-strong); border-radius: 12px; background: var(--glass-hover); }
.work-intro { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 9px 7px; font-size: 14px; }
.work-intro svg { color: var(--accent-dark); }
.work-intro p { margin: 0; grid-column: 1 / -1; color: var(--ink-muted); font-size: 13px; line-height: 1.65; }
.work-start .button { justify-content: center; font-size: 13px; color: var(--accent-dark); background: var(--accent-soft); }
.work-start.has-goals { padding: 0; background: transparent; }
.work-start.has-goals .button { background: transparent; border: none; color: var(--ink-muted); }
.work-start .button:hover { color: var(--ink); background: var(--wash); }
.quick-add .module-picker { margin-top: 7px; }
.quick-target { display: flex; padding-top: 6px; gap: 8px; align-items: center; }
.quick-target select { appearance: auto; cursor: pointer; flex: 1; min-width: 0; font-size: 13px; background: white; border: 1px solid var(--line-strong); border-radius: 6px; padding: 6px; }
</style>

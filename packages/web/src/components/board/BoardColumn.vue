<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { FolderPlus, PackagePlus, Plus } from '@lucide/vue'
import type { Card, CardActivity, Column, ColumnKey, Project, ProjectStatus } from '@zephyr-kanban/core'
import CardItem from './CardItem.vue'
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
  activeProjectId?: string | null
  /** 正在发布中的版本卡 id（禁用该卡的发布按钮，防重复点击）。 */
  releasingVersionId?: string | null
}>()

const emit = defineEmits<{
  move: [cardId: string, columnKey: ColumnKey, beforeCardId?: string]
  open: [card: Card, anchor: HTMLElement, forceOverview?: boolean]
  openSession: [card: Card]
  openTool: [kind: 'terminal' | 'agent', projectId: string]
  archive: [cardId: string]
  projectAction: [action: 'review' | 'toggle-status' | 'archive' | 'set-active' | 'git', projectId: string]
  addProject: []
  quickAdd: [columnKey: ColumnKey, title: string, beforeCardId?: string]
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
const active = ref(false)
const quickAddOpen = ref(false)
const quickAddTitle = ref('')
const quickAddInput = ref<HTMLInputElement | null>(null)
let cleanup: (() => void) | undefined

// 待审阅列按审阅种类分组：文档审阅 / 知识修改 / 其它。
const cardGroups = computed<readonly { label: string | null; cards: readonly Card[] }[]>(() => {
  if (props.column.key !== 'review') return [{ label: null, cards: props.cards }]
  const documents = props.cards.filter(card => card.reviewKind === 'document')
  const knowledge = props.cards.filter(card => card.reviewKind === 'knowledge_change')
  const others = props.cards.filter(card => card.reviewKind === null)
  return [
    ...(documents.length > 0 ? [{ label: '文档审阅', cards: documents } as const] : []),
    ...(knowledge.length > 0 ? [{ label: '知识修改', cards: knowledge } as const] : []),
    ...(others.length > 0 ? [{ label: '其它', cards: others } as const] : []),
  ]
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
  quickAddOpen.value = true
  await nextTick(() => quickAddInput.value?.focus())
}

function closeQuickAdd(): void {
  if (quickAddTitle.value.trim() === '') quickAddOpen.value = false
}

function submitQuickAdd(): void {
  const title = quickAddTitle.value.trim()
  if (title === '') return
  // 新卡排在列内第一位。
  emit('quickAdd', props.column.key, title, props.cards[0]?.id)
  quickAddTitle.value = ''
  void nextTick(() => quickAddInput.value?.focus())
}

function projectStatusOf(projectId: string): ProjectStatus | undefined {
  return props.projects.find(project => project.id === projectId)?.status
}

onMounted(() => {
  if (root.value === null) return
  cleanup = dropTargetForElements({
    element: root.value,
    getData: () => ({ kind: 'zephyr-column', columnKey: props.column.key }),
    canDrop: ({ source }) => (
      source.data.kind === 'zephyr-card'
      && typeof source.data.cardId === 'string'
      && (source.data.sourceColumnKey === props.column.key || props.canMove(source.data.cardId, props.column.key))
    ),
    onDragEnter: () => { active.value = true },
    onDragLeave: () => { active.value = false },
    onDrop: ({ source, location }) => {
      active.value = false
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
      <form v-if="quickAddOpen" class="quick-add" @submit.prevent="submitQuickAdd">
        <input
          ref="quickAddInput"
          v-model="quickAddTitle"
          maxlength="240"
          :placeholder="column.key === 'backlog' ? '添加需求，回车创建' : '添加卡片，回车创建'"
          :aria-label="`在${column.name}新建卡片`"
          @keydown.esc="quickAddOpen = false"
          @blur="closeQuickAdd"
        />
      </form>
      <template v-for="group in cardGroups" :key="group.label ?? 'all'">
        <p v-if="group.label !== null" class="review-group-title">{{ group.label }} · {{ group.cards.length }}</p>
      <template v-for="card in group.cards" :key="card.id">
      <VersionCard
        v-if="card.type === 'version'"
        :card="card"
        :members="versionMembersOf(card.id)"
        :project-name="projects.find(project => project.id === card.projectId)?.name ?? '未知项目'"
        :releasing="releasingVersionId === card.id"
        :can-move="canMove"
        @open="(card, anchor) => emit('open', card, anchor)"
        @release="versionCardId => emit('releaseVersion', versionCardId)"
        @assign="(cardId, versionCardId) => emit('assignVersion', cardId, versionCardId)"
        @move-and-assign="(cardId, versionCardId) => emit('moveAndAssignVersion', cardId, versionCardId)"
        @unassign="cardId => emit('unassignVersion', cardId)"
        @version-action="(action, card) => emit('versionAction', action, card)"
      />
      <CardItem
        v-else
        :card="card"
        :pending="movingCards.has(card.id)"
        :activity="cardActivity[card.id]"
        :project-name="projects.find(project => project.id === card.projectId)?.name ?? '未知项目'"
        :project-path="projects.find(project => project.id === card.projectId)?.path ?? ''"
        :active-project-id="activeProjectId ?? null"
        :project-status="projectStatusOf(card.projectId)"
        :move-targets="allColumns.filter(target => canMove(card.id, target.key)).map(target => ({ key: target.key, name: target.name }))"
        :can-move="canMove"
        :version-title="column.key === 'release' ? versionTitleOf(card) : null"
        :single-project="projects.length <= 1"
        @open="(card, anchor, forceOverview) => emit('open', card, anchor, forceOverview)"
        @open-session="card => emit('openSession', card)"
        @open-tool="(kind, projectId) => emit('openTool', kind, projectId)"
        @move="(cardId, target, beforeCardId) => emit('move', cardId, target, beforeCardId)"
        @archive="cardId => emit('archive', cardId)"
        @project-action="(action, projectId) => emit('projectAction', action, projectId)"
        @attach-worktree="card => emit('attachWorktree', card)"
        @unassign-version="cardId => emit('unassignVersion', cardId)"
      />
      </template>
      </template>
      <button
        v-if="column.key === 'release'"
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
      <div v-if="cards.length === 0 && column.key !== 'project' && column.key !== 'release'" class="column-empty">
        <span />
        空
      </div>
    </div>
  </section>
</template>

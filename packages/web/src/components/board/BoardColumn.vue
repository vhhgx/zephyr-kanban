<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { FolderPlus, Plus } from '@lucide/vue'
import type { Card, CardActivity, Column, ColumnKey, Project, ProjectStatus } from '@zephyr-kanban/core'
import CardItem from './CardItem.vue'

const props = defineProps<{
  column: Column
  cards: readonly Card[]
  movingCards: ReadonlySet<string>
  canMove: (cardId: string, target: ColumnKey) => boolean
  allColumns: readonly Column[]
  mobileActive: boolean
  projects: readonly Project[]
  cardActivity: Readonly<Record<string, CardActivity>>
  activeProjectId?: string | null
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
      <span class="column-index">{{ String(column.position).padStart(2, '0') }}</span>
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
    <div class="column-rule" />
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
      <CardItem
        v-for="card in group.cards"
        :key="card.id"
        :card="card"
        :pending="movingCards.has(card.id)"
        :activity="cardActivity[card.id]"
        :project-name="projects.find(project => project.id === card.projectId)?.name ?? '未知项目'"
        :project-path="projects.find(project => project.id === card.projectId)?.path ?? ''"
        :active-project-id="activeProjectId ?? null"
        :project-status="projectStatusOf(card.projectId)"
        :move-targets="allColumns.filter(target => canMove(card.id, target.key)).map(target => ({ key: target.key, name: target.name }))"
        :can-move="canMove"
        @open="(card, anchor, forceOverview) => emit('open', card, anchor, forceOverview)"
        @open-session="card => emit('openSession', card)"
        @open-tool="(kind, projectId) => emit('openTool', kind, projectId)"
        @move="(cardId, target, beforeCardId) => emit('move', cardId, target, beforeCardId)"
        @archive="cardId => emit('archive', cardId)"
        @project-action="(action, projectId) => emit('projectAction', action, projectId)"
        @attach-worktree="card => emit('attachWorktree', card)"
      />
      </template>
      <button
        v-if="column.key === 'project'"
        class="add-project-card"
        type="button"
        @click="emit('addProject')"
      ><FolderPlus :size="15" /> 添加项目</button>
      <div v-if="cards.length === 0 && column.key !== 'project'" class="column-empty">
        <span />
        空
      </div>
    </div>
  </section>
</template>

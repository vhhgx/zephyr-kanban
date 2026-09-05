<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { draggable } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import {
  Bug,
  CheckCheck,
  CircleDot,
  FileText,
  FolderKanban,
  MessageSquareText,
} from '@lucide/vue'
import type { Card, ColumnKey } from '@zephyr-kanban/core'

const props = defineProps<{
  card: Card
  pending: boolean
  moveTargets: readonly { key: ColumnKey; name: string }[]
}>()

const emit = defineEmits<{ open: [card: Card]; move: [cardId: string, target: ColumnKey] }>()

const root = ref<HTMLElement | null>(null)
const dragging = ref(false)
let cleanup: (() => void) | undefined

const typeLabel = computed(() => ({
  project: '项目',
  requirement: '需求',
  bug: '缺陷',
  task: '任务',
  acceptance: '验收',
})[props.card.type])

const icon = computed(() => ({
  project: FolderKanban,
  requirement: FileText,
  bug: Bug,
  task: CircleDot,
  acceptance: CheckCheck,
})[props.card.type])

onMounted(() => {
  if (root.value === null || props.card.type === 'project' || window.matchMedia('(max-width: 620px)').matches) return
  cleanup = draggable({
    element: root.value,
    getInitialData: () => ({
      kind: 'zephyr-card',
      cardId: props.card.id,
      sourceColumnKey: props.card.columnKey,
    }),
    onDragStart: () => { dragging.value = true },
    onDrop: () => { dragging.value = false },
  })
})

onBeforeUnmount(() => cleanup?.())
</script>

<template>
  <article
    ref="root"
    class="board-card"
    :class="{ 'is-dragging': dragging, 'is-pending': pending }"
    :data-type="card.type"
  >
    <button class="card-open" type="button" @click="emit('open', card)">
      <header class="card-meta">
        <span class="type-chip">
          <component :is="icon" :size="13" aria-hidden="true" />
          {{ typeLabel }}
        </span>
        <span class="card-id">{{ card.id.slice(0, 6).toUpperCase() }}</span>
      </header>
      <h3>{{ card.title }}</h3>
      <p v-if="card.body" class="card-summary">{{ card.body }}</p>
      <footer v-if="card.acceptanceCriteria" class="card-footer">
        <CheckCheck :size="14" aria-hidden="true" />
        <span>{{ card.acceptanceCriteria }}</span>
      </footer>
      <footer v-else-if="card.type !== 'project'" class="card-footer card-footer-muted">
        <MessageSquareText :size="13" aria-hidden="true" />
        <span>暂无补充指令</span>
      </footer>
    </button>
    <select
      v-if="card.type !== 'project' && moveTargets.length"
      class="mobile-move"
      aria-label="移动卡片到其他列"
      :value="''"
      @change="event => emit('move', card.id, (event.target as HTMLSelectElement).value as ColumnKey)"
    >
      <option value="" disabled>移动到…</option>
      <option v-for="target in moveTargets" :key="target.key" :value="target.key">{{ target.name }}</option>
    </select>
  </article>
</template>

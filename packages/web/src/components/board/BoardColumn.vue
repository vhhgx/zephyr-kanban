<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import type { Card, Column, ColumnKey } from '@zephyr-kanban/core'
import CardItem from './CardItem.vue'

const props = defineProps<{
  column: Column
  cards: readonly Card[]
  movingCards: ReadonlySet<string>
  canMove: (cardId: string, target: ColumnKey) => boolean
  allColumns: readonly Column[]
  mobileActive: boolean
}>()

const emit = defineEmits<{
  move: [cardId: string, columnKey: ColumnKey]
  open: [card: Card]
}>()

const root = ref<HTMLElement | null>(null)
const active = ref(false)
let cleanup: (() => void) | undefined

onMounted(() => {
  if (root.value === null) return
  cleanup = dropTargetForElements({
    element: root.value,
    getData: () => ({ kind: 'zephyr-column', columnKey: props.column.key }),
    canDrop: ({ source }) => (
      source.data.kind === 'zephyr-card'
      && typeof source.data.cardId === 'string'
      && props.canMove(source.data.cardId, props.column.key)
    ),
    onDragEnter: () => { active.value = true },
    onDragLeave: () => { active.value = false },
    onDrop: ({ source }) => {
      active.value = false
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
    </header>
    <div class="column-rule" />
    <div class="card-list">
      <CardItem
        v-for="card in cards"
        :key="card.id"
        :card="card"
        :pending="movingCards.has(card.id)"
        :move-targets="allColumns.filter(target => canMove(card.id, target.key)).map(target => ({ key: target.key, name: target.name }))"
        @open="emit('open', $event)"
        @move="(cardId, target) => emit('move', cardId, target)"
      />
      <div v-if="cards.length === 0" class="column-empty">
        <span />
        空
      </div>
    </div>
  </section>
</template>

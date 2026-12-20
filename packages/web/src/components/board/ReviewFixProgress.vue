<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, ChevronUp } from '@lucide/vue'
import type { Card } from '@zephyr-kanban/core'
import { cardCode } from '../../card-code.ts'
import { needsCardAction, openCollaboration, phaseLabel } from '../../collaboration.ts'

const props = defineProps<{ batch: NonNullable<Card['reviewFix']> }>()
const emit = defineEmits<{ open: [card: Card, element: HTMLElement] }>()
const expanded = ref(false)
const attention = computed(() => props.batch.members.filter(member =>
  ['awaiting_answer', 'awaiting_approval', 'blocked', 'interrupted', 'cancelled'].includes(member.phase ?? '')))
const active = computed(() => props.batch.members.filter(member => ['running','analyzing','merging'].includes(member.phase ?? '')))
const waiting = computed(() => props.batch.members.filter(member => !member.phase || member.phase === 'waiting'))
const visible = computed(() => {
  if (expanded.value) return props.batch.members
  const important = [...active.value, ...attention.value]
  return important.length ? important.slice(0, 3) : waiting.value.slice(0, 1)
})
const modeLabel = computed(() => ({
  direct: '当前目录 · 串行', shared: '整批隔离 · 串行', independent: '独立隔离',
})[props.batch.mode])
</script>

<template>
  <section class="batch-progress" @pointerdown.stop @contextmenu.stop>
    <button class="toggle" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
      <span>{{ modeLabel }}</span>
      <b v-if="attention.length">{{ attention.length }} 项需处理</b>
      {{ expanded ? '收起' : '查看全部' }}<ChevronUp v-if="expanded" :size="13" /><ChevronDown v-else :size="13" />
    </button>
    <ul v-if="visible.length" class="version-card-members">
      <li v-for="member in visible" :key="member.id">
        <button type="button" :title="member.title" @click="emit('open', member, $event.currentTarget as HTMLElement)">
          <span class="member-code">{{ cardCode(member) }}</span><span class="member-title">{{ member.title }}</span>
        </button>
        <button type="button" class="phase flow-phase" :data-phase="member.manualChecks ? 'manual' : member.phase ?? 'queued'" :title="member.phaseNote"
          @click="member.phase && !needsCardAction(member.phase) && member.phase !== 'awaiting_merge' ? openCollaboration(member) : emit('open', member, $event.currentTarget as HTMLElement)">
          {{ phaseLabel(member) }}
        </button>
        <small v-if="member.phaseNote && (member.phase === 'blocked' || member.phase === 'awaiting_approval' || member === waiting[0])"
          :title="member.phaseNote">{{ member.phaseNote }}</small>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.batch-progress { margin-top: 8px; cursor: default; }
.toggle { display: flex; gap: 4px; align-items: center; width: 100%; border: none; background: transparent; color: var(--accent-dark); padding: 3px 0; font-size: 11px; cursor: pointer; }
.toggle span { margin-right: auto; color: var(--ink-muted); }
.toggle b { color: #9a5109; }
.version-card-members { grid-template-columns: minmax(0, 1fr); margin-top: 5px; padding-top: 4px; }
li { display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; }
li small { grid-column: 1 / -1; color: var(--ink-muted); font-size: 11px; margin: 0 8px 4px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.version-card-members .phase { align-items: center; padding: 3px 6px; font-size: 11px; }
.version-card-members .phase:hover { box-shadow: inset 0 0 0 1px currentColor; }
</style>

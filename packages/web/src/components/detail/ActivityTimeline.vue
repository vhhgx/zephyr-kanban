<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, Bot, ChevronDown, PencilLine } from '@lucide/vue'
import { activityGroups, EXECUTION_STATUS_LABELS, type ActivityItem } from './activity.ts'
import { agentOutput } from '../../run-output.ts'

const props = defineProps<{ items: readonly ActivityItem[] }>()
const emit = defineEmits<{ open: [item: ActivityItem] }>()
const expanded = ref(new Set<string>())
const groups = computed(() => activityGroups(props.items))
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const icons = { transition: ArrowRight, change: PencilLine, agent: Bot }
function toggle(key: string) {
  if (expanded.value.has(key)) expanded.value.delete(key)
  else expanded.value.add(key)
}
</script>

<template>
  <ol class="timeline">
    <li v-for="{ item, day, entries } in groups" :key="item.key">
      <h4 v-if="day">{{ day }}</h4>
      <component :is="entries.length > 1 || item.detailText ? 'button' : 'div'"
        class="event" :aria-expanded="entries.length > 1 ? expanded.has(item.key) : undefined"
        @click="entries.length > 1 ? toggle(item.key) : item.detailText && emit('open', item)">
        <span class="event-icon" :data-kind="item.kind"><component :is="icons[item.kind]" :size="13" /></span>
        <div class="event-copy">
          <div class="event-head">
            <strong>{{ item.actor }}</strong>{{ item.action.replace('Checklist', '清单项') }}
            <span v-if="item.status" class="activity-status" :data-status="item.status">{{ EXECUTION_STATUS_LABELS[item.status] ?? item.status }}</span>
            <span v-if="entries.length > 1" class="repeats">× {{ entries.length }} <ChevronDown :size="12" /></span>
          </div>
          <p v-if="item.detailText && !['running','pending'].includes(item.status || '')">{{ agentOutput(item.detailText).body }}</p>
        </div>
        <time>{{ time.format(item.time) }}</time>
      </component>
      <ol v-if="entries.length > 1 && expanded.has(item.key)" class="repeated-events">
        <li v-for="entry in entries" :key="entry.key">{{ entry.actor }} · {{ entry.action.replace('Checklist', '清单项') }}<time>{{ time.format(entry.time) }}.{{ String(entry.time % 1000).padStart(3,'0') }}</time></li>
      </ol>
    </li>
  </ol>
</template>

<style scoped>
.timeline, .repeated-events { list-style: none; margin: 0; padding: 0; }
.timeline { min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: 0 10px 12px; }
h4 { margin: 0; padding: 12px 6px 5px; font-size: 11px; font-weight: 500; color: var(--ink-muted); }
li + li h4 { margin-top: 5px; border-top: 1px solid var(--line); }
.event { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; gap: 8px; width: 100%; align-items: start; padding: 8px 6px; border: 0; border-radius: 7px; background: none; font: 12px/1.6 var(--font-sans); text-align: left; color: var(--ink-muted); }
button.event { cursor: pointer; }
button.event:hover { background: var(--wash); }
.event-icon { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 7px; background: var(--canvas); }
.event-icon[data-kind="agent"] { color: var(--info); background: #edf3ff; }
.event-icon[data-kind="transition"] { color: var(--accent-dark); background: var(--accent-soft); }
.event-head, .repeats { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; min-height: 24px; overflow-wrap: anywhere; }
.event-head strong { color: var(--ink); font-weight: 600; }
.repeats { gap: 2px; color: var(--accent-dark); }
[aria-expanded="true"] .repeats svg { transform: rotate(180deg); }
time { font: 11px/24px var(--font-mono); color: var(--ink-muted); }
.event-copy p { margin: 2px 0 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.repeated-events { margin: 0 8px 4px 17px; border-left: 1px solid var(--line); padding-left: 20px; }
.repeated-events li { display: flex; flex-wrap: wrap; justify-content: space-between; color: var(--ink-muted); font: 11px/24px var(--font-sans); }
</style>

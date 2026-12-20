<script setup lang="ts">
import { agentOutput } from '../../run-output.ts'
import { EXECUTION_STATUS_LABELS, type ActivityItem } from './activity.ts'

defineProps<{ items: readonly ActivityItem[] }>()
const emit = defineEmits<{ open: [item: ActivityItem] }>()
</script>

<template>
              <ol class="activity-feed">
                <li v-for="item in items" :key="item.key" :data-kind="item.kind" :class="{ clickable: item.detailText !== '' }" @click="emit('open', item)">
                  <span class="activity-icon" aria-hidden="true" />
                  <div class="activity-text">
                    <p class="activity-actor"><strong>{{ item.actor }}</strong></p>
                    <p class="activity-action">{{ item.action }}<span v-if="item.detailText && item.status !== 'running' && item.status !== 'pending'" class="activity-detail"> · {{ agentOutput(item.detailText).body }}</span></p>
                    <time>{{ new Date(item.time).toLocaleString() }}</time>
                  </div>
                  <span v-if="item.status" class="activity-status" :data-status="item.status">{{ EXECUTION_STATUS_LABELS[item.status] ?? item.status }}</span>
                </li>
              </ol>
</template>

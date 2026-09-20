<script setup lang="ts">
import { ArrowRightLeft, Bot, UserRound } from '@lucide/vue'
import { EXECUTION_STATUS_LABELS, type ActivityItem } from './activity.ts'

defineProps<{ items: readonly ActivityItem[] }>()
const emit = defineEmits<{ open: [item: ActivityItem] }>()
</script>

<template>
              <ol class="activity-feed">
                <li v-for="item in items" :key="item.key" :data-kind="item.kind" :class="{ clickable: item.detailText !== '' }" @click="emit('open', item)">
                  <span class="activity-icon">
                    <Bot v-if="item.kind === 'agent'" :size="13" />
                    <ArrowRightLeft v-else-if="item.kind === 'transition'" :size="13" />
                    <UserRound v-else :size="13" />
                  </span>
                  <div class="activity-text">
                    <p>
                      <strong>{{ item.title }}</strong>
                      <span v-if="item.detailText">{{ item.detailText }}</span>
                    </p>
                    <time>{{ new Date(item.time).toLocaleString() }}</time>
                  </div>
                  <span v-if="item.status" class="activity-status" :data-status="item.status">{{ EXECUTION_STATUS_LABELS[item.status] ?? item.status }}</span>
                </li>
              </ol>
</template>

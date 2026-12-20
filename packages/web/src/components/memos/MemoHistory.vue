<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { ChevronDown, History } from '@lucide/vue'
import { api, type CardDetail } from '../../api/client.ts'
import { agentOutput } from '../../run-output.ts'
import { buildActivityItems, type ActivityItem } from '../detail/activity.ts'
import ActivityTimeline from '../detail/ActivityTimeline.vue'

const props = defineProps<{ id: string }>()
const detail = shallowRef<CardDetail>()
const opened = shallowRef<ActivityItem>()
const error = ref('')
const busy = ref(false)
const items = computed(() => detail.value
  ? buildActivityItems(detail.value, { liveOutput: '', columnName: key => key })
  : [])

async function read() {
  if (busy.value || detail.value) return
  busy.value = true
  error.value = ''
  try { detail.value = await api.card(props.id) }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '读取原记录失败' }
  finally { busy.value = false }
}
</script>

<template>
  <details class="memo-history" @toggle="($event.target as HTMLDetailsElement).open && read()">
    <summary><History :size="14" />迁移前的记录<ChevronDown :size="14" /></summary>
    <p v-if="busy">正在读取…</p>
    <p v-else-if="error" role="alert">{{ error }} <button type="button" @click="read">重试</button></p>
    <template v-else-if="detail">
      <div v-if="detail.card.memoAnalysis" class="memo-original">
        <strong>原摘要</strong><p>{{ detail.card.memoAnalysis }}</p>
      </div>
      <div v-for="comment in detail.comments" :key="comment.id" class="memo-original">
        <strong>{{ comment.author }}</strong> · {{ new Date(comment.createdAt).toLocaleString() }}
        <p>{{ comment.body }}</p>
      </div>
      <div v-if="opened" class="memo-original">
        <button class="memo-btn" type="button" @click="opened = undefined">返回记录</button>
        <p>{{ agentOutput(opened.detailText).body }}</p>
      </div>
      <ActivityTimeline v-else-if="items.length" :items="items" @open="opened = $event" />
      <p v-else>暂无动态</p>
    </template>
  </details>
</template>

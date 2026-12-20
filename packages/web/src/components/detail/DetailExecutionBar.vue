<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronDown, Clock3, LoaderCircle, Square, Workflow } from '@lucide/vue'
import type { BoardAction, Execution } from '@zephyr-kanban/core'
import { adapterName } from '../../agent-options.ts'

const props = defineProps<{
  execution: Execution | null
  analysis: BoardAction | undefined
  output: string
  progress: { completed: number; total: number } | null
  stopping: boolean
}>()
defineEmits<{ stop: []; openGroup: [] }>()
const roles = { master: '主 Agent', worker: '子 Agent', synth: '汇总', audit: '审查', arbiter: '仲裁' }
const analyses = { recheck: '只读复查中', draft: '撰写中', split: '拆分中', checklist: '生成清单中' }
const pending = computed(() => props.execution?.status === 'pending')
const label = computed(() => pending.value ? '排队中' : props.analysis ? analyses[props.analysis] : '执行中')
const agent = computed(() => {
  const run = props.execution
  if (!run) return ''
  return [adapterName(run.adapterType), run.runRole && roles[run.runRole]].filter(Boolean).join(' · ')
})

const elapsed = ref('')
watch(() => pending.value ? null : props.execution?.startedAt, (start, _, onCleanup) => {
  elapsed.value = ''
  if (start == null) return
  const tick = () => {
    const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000))
    elapsed.value = seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'
  }
  tick()
  const timer = setInterval(tick, 1000)
  onCleanup(() => clearInterval(timer))
}, { immediate: true })

const expanded = ref(false)
const log = ref<HTMLElement>()
const follow = ref(true)
const outputTail = computed(() => {
  if (!expanded.value) return ''
  const text = props.output.trimEnd()
  return text.length > 16000 ? '…' + text.slice(-16000) : text
})
function trackScroll() {
  const el = log.value
  if (el) follow.value = el.scrollHeight - el.scrollTop - el.clientHeight < 12
}
watch([outputTail, expanded], () => {
  if (!expanded.value) follow.value = true
  if (follow.value && log.value) log.value.scrollTop = log.value.scrollHeight
}, { flush: 'post' })
</script>

<template>
  <section class="detail-execution" aria-label="执行状态" :class="{ pending }">
    <div class="execution-line">
      <span class="execution-phase" role="status">
        <Clock3 v-if="pending" :size="15" />
        <LoaderCircle v-else class="spinner" :size="15" />
        {{ label }}
      </span>
      <span v-if="agent" class="execution-agent" :title="agent">{{ agent }}</span>
      <span v-if="elapsed" class="execution-time">{{ elapsed }}</span>
      <div class="execution-actions">
        <button v-if="execution && !pending" type="button" :aria-expanded="expanded" aria-label="实时日志" @click="expanded = !expanded">
          日志<ChevronDown :size="13" />
        </button>
        <button v-if="progress" type="button" aria-label="查看运行组" class="group-link"
          :title="'本组已有 ' + progress.completed + ' / ' + progress.total + ' 条执行记录结束'" @click="$emit('openGroup')">
          <Workflow :size="14" />运行组
        </button>
        <button class="stop" type="button" :disabled="stopping" :title="analysis ? '停止并保留原卡片' : '停止执行'" @click="$emit('stop')">
          <Square :size="11" :stroke-width="2.5" />{{ stopping ? '停止中' : '停止' }}
        </button>
      </div>
    </div>
    <pre v-if="expanded" ref="log" tabindex="0" aria-label="最近的执行输出" @scroll="trackScroll">{{ outputTail || '等待 Agent 输出…' }}</pre>
  </section>
</template>

<style scoped>
.detail-execution {
  grid-row: 3;
  min-width: 0;
  padding: 6px 16px 6px 20px;
  background: #f5f9ff;
  border-bottom: 1px solid #e2ebf7;
  color: #405371;
  font-size: 12px;
  container-type: inline-size;
}
.execution-line, .execution-phase, .execution-actions, button {
  display: flex;
  align-items: center;
  white-space: nowrap;
}
.execution-line { gap: 10px; min-height: 30px; }
.execution-phase { gap: 7px; color: #1d58bd; font-weight: 600; font-size: 13px; }
.pending { background: #f7f8fa; border-color: #e7ebef; }
.pending .execution-phase { color: #475569; }
.execution-agent { min-width: 0; text-overflow: ellipsis; overflow: hidden; }
.execution-time { font: 11px var(--font-mono); color: #526784; }
.execution-actions { gap: 2px; margin-left: auto; }
button {
  cursor: pointer;
  color: inherit;
  font: inherit;
  gap: 5px;
  padding: 0 8px;
  min-height: 30px;
  border: 0;
  background: transparent;
  border-radius: 6px;
}
button:hover, button[aria-expanded=true] { background: #e5effe; color: #174da4; }
button[aria-expanded=true] svg { transform: rotate(180deg); }
.stop { margin-left: 6px; color: #a23540; }
.stop:hover { color: #9e1c29; background: #ffe7eb; }
.stop:disabled { cursor: wait; opacity: .65; }
pre {
  margin: 4px 0 6px;
  padding: 10px 12px;
  max-height: min(20dvh, 160px);
  overflow: auto;
  overscroll-behavior: contain;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  border-radius: 7px;
  background: #fff;
  border: 1px solid #dfe7f2;
  font: 11px/1.6 var(--font-mono);
}
@media (prefers-reduced-motion: no-preference) {
  .spinner { animation: spin 1.1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
}
@media (max-width: 620px) {
  .detail-execution { padding: 6px 10px 6px 14px; }
}
@container (max-width: 455px) {
  .execution-line { gap: 6px; }
  .execution-agent, .group-link svg { display: none; }
  button { padding: 0 5px; gap: 3px; }
  .stop { margin-left: 0; }
  .execution-phase { gap: 4px; font-size: 12px; }
}
@container (max-width: 290px) {
  .execution-line { flex-wrap: wrap; }
}
</style>

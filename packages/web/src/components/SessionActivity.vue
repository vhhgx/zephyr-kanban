<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Check, ChevronDown, CircleAlert, Clock3, FilePenLine, FileSearch, LoaderCircle, Search, Terminal, WifiOff, Wrench } from '@lucide/vue'
import type { AgentActivity, SessionActivityItem, SessionProgress } from '@zephyr-kanban/core'
import { adapterName } from '../agent-options.ts'

const props = defineProps<{
  progress: SessionProgress
  current: boolean
  finished: boolean
  streaming: boolean
  reconnecting: boolean
}>()
const emit = defineEmits<{ resize: [] }>()
const now = ref(Date.now())
let interval: number | undefined
watch(() => props.current, current => {
  if (interval !== undefined) window.clearInterval(interval)
  if (current) interval = window.setInterval(() => { now.value = Date.now() }, 1000)
}, { immediate: true })
onBeforeUnmount(() => window.clearInterval(interval))

const items = computed(() => props.progress.activities)
const latest = computed(() => items.value.at(-1))
const idle = computed(() => Math.max(0, Math.floor((now.value - props.progress.lastUpdateAt) / 1000)))
const operations = {
  read: [FileSearch, '正在读取', '已读取'],
  search: [Search, '正在搜索', '搜索结束'],
  edit: [FilePenLine, '正在编辑', '已编辑'],
  command: [Terminal, '正在运行命令', '命令已结束'],
  test: [Terminal, '正在运行测试', '测试已结束'],
  build: [Terminal, '正在构建或检查', '构建或检查已结束'],
  tool: [Wrench, '正在调用工具', '工具执行结束'],
  workspace: [FilePenLine, '工作区更新', '工作区更新'],
} as const

function label(item: AgentActivity) {
  if (item.state === 'failed') return item.exitCode === undefined ? '失败' : '退出码 ' + item.exitCode
  if (item.state === 'waiting') return props.finished ? '未确认' : '等待确认'
  if (item.state === 'running' && props.finished) return '未返回结果'
  if (item.command) return item.state === 'done' ? '完成' : '执行中'
  return operations[item.action][item.state === 'done' ? 2 : 1]
}

const clock = new Intl.DateTimeFormat('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
function duration(seconds: number) {
  if (seconds < 60) return seconds + ' 秒'
  return Math.floor(seconds / 60) + ' 分 ' + String(Math.floor(seconds % 60)).padStart(2, '0') + ' 秒'
}
function timeSpent(item: SessionActivityItem) {
  if (item.endedAt === undefined || item.at >= item.endedAt) return ''
  const ms = item.endedAt - item.at
  return ms < 1000 ? ms + ' ms' : duration(Math.round(ms / 100) / 10)
}
function preview(text: string) {
  return text.trim().split('\n', 1)[0]?.slice(0, 200)
}

const elapsed = computed(() => duration(Math.max(0, Math.floor((now.value - props.progress.startedAt) / 1000))))
const hasCommands = computed(() => items.value.some(item => !!item.command))
const expanded = ref<boolean>()
const visible = computed(() => expanded.value ?? hasCommands.value)
const showAll = ref(false)
const rows = computed(() => showAll.value ? items.value : items.value.slice(-4))
const failures = computed(() => items.value.filter(item => item.state === 'failed').length)
const status = computed(() => {
  if (props.reconnecting) return '连接中断，正在重连…'
  if (props.progress.reviewing) return '正在逐项核对审计结果和已有缺陷'
  if (!latest.value) return props.streaming ? '正在回复' : '等待首次输出'
  if (visible.value) return items.value.length + ' 项操作'
  return label(latest.value)
})
watch([visible, showAll, () => idle.value >= 30, items], () => {
  if (props.current) emit('resize')
}, { flush: 'post' })
</script>

<template>
  <div class="ga-activity" :class="{ 'ga-progress': current, open: visible, 'with-commands': hasCommands }">
    <div class="current">
      <WifiOff v-if="reconnecting" :size="15" aria-hidden="true" />
      <LoaderCircle v-else-if="!latest" class="spin" :size="14" aria-hidden="true" />
      <component v-else :is="hasCommands ? Terminal : operations[latest.action][0]" :size="15" class="signal" aria-hidden="true" />
      <span class="agent">{{ adapterName(progress.adapterType) || 'Agent' }}</span>
      <span class="summary" :role="current ? 'status' : undefined" aria-atomic="true">
        <span :title="latest?.action === 'workspace' ? '按工作区文件修改时间检测，可能包含其他程序的改动' : undefined">{{ status }}</span>
        <code v-if="!visible && !reconnecting && (latest?.command || latest?.file)" :title="latest.command || latest.file">{{ latest.command || latest.file?.split('/').at(-1) }}</code>
        <span v-if="visible && failures" class="failed">{{ failures }} 项失败</span>
      </span>
      <span v-if="current" class="elapsed" :title="'本轮已用时 ' + elapsed">{{ elapsed }}</span>
      <button v-if="hasCommands || items.length > 1" type="button" :aria-expanded="visible" @click="expanded = !visible">
        {{ visible ? '收起' : '执行记录' }}<ChevronDown :size="13" aria-hidden="true" />
      </button>
    </div>
    <div v-if="current && !reconnecting && idle >= 30" class="quiet">
      <Clock3 :size="12" aria-hidden="true" />{{ items.length || streaming ? '距上次更新 ' + duration(idle) : '任务仍在执行，暂时没有新输出' }}
    </div>
    <div v-if="visible && items.length" class="operations">
      <div v-if="progress.omitted" class="quiet">更早的 {{ progress.omitted }} 项操作已省略</div>
      <button v-if="rows.length < items.length" type="button" @click="showAll = true">显示之前的 {{ items.length - rows.length }} 项操作</button>
      <ol aria-label="按开始时间排列的执行记录">
        <li v-for="(item, index) in rows" :key="item.id ?? item.at + ':' + (items.length - rows.length + index)">
          <details v-if="item.command" class="command" :class="item.state">
            <summary>
              <time :title="'开始时间 ' + clock.format(item.at)">{{ clock.format(item.at) }}</time>
              <Check v-if="item.state === 'done'" :size="14" aria-label="完成" />
              <CircleAlert v-else-if="item.state === 'failed'" :size="14" aria-label="失败" />
              <LoaderCircle v-else-if="item.state === 'running' && !finished" class="spin" :size="13" aria-hidden="true" />
              <Clock3 v-else :size="13" aria-hidden="true" />
              <code :title="item.command">{{ item.command }}</code>
              <span class="result">{{ item.state === 'done' && timeSpent(item) ? timeSpent(item) : label(item) }}</span>
              <ChevronDown class="chevron" :size="13" aria-hidden="true" />
              <span v-if="item.output" class="summary-output">{{ preview(item.output) }}</span>
            </summary>
            <div class="detail">
              <div class="detail-meta">
                <span>{{ item.endedAt !== undefined ? clock.format(item.endedAt) + ' 结束' : label(item) }}</span>
                <span v-if="item.state === 'failed' && timeSpent(item)">耗时 {{ timeSpent(item) }}</span>
                <span v-else-if="item.state !== 'failed' && item.exitCode !== undefined">退出码 {{ item.exitCode }}</span>
                <span v-if="item.truncated">输出已截短</span>
              </div>
              <pre v-if="item.output" tabindex="0" aria-label="命令输出">{{ item.output }}</pre>
              <span v-else class="quiet">{{ item.state === 'running' && !finished ? '等待命令输出…' : '未返回输出' }}</span>
            </div>
          </details>
          <div v-else class="file-row">
            <time>{{ clock.format(item.at) }}</time>
            <component :is="operations[item.action][0]" :size="14" :class="item.state" aria-hidden="true" />
            <span>{{ label(item) }}</span>
            <code v-if="item.file" :title="item.file">{{ item.file }}</code>
          </div>
        </li>
      </ol>
    </div>
  </div>
</template>

<style scoped>
.ga-activity {
  flex: none; align-self: flex-start; min-width: 0; width: fit-content; max-width: 100%;
  padding: 6px 11px; color: var(--ink-muted); background: var(--canvas); font-size: 12px;
  border: 1px solid var(--line); border-radius: 4px 12px 12px 12px;
}
.ga-activity.open { background: var(--paper); width: 100%; }
.current, .summary, button, .quiet, .file-row, .detail-meta { display: flex; align-items: center; gap: 7px; min-width: 0; }
.current { min-height: 27px; gap: 5px 10px; }
svg { flex: none; }
.signal, .done, button, .command.done summary > svg:first-of-type { color: var(--accent-dark); }
.failed, .failed .result, .command.failed summary > svg:first-of-type { color: var(--danger); }
.agent { color: var(--ink); font-weight: 550; }
.summary { flex: 1 1 auto; }
.summary > span, .file-row > span, .result { flex: none; white-space: nowrap; }
code, .summary-output { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); font: 12px/1.6 var(--font-mono); min-width:0; }
time, .elapsed, .detail-meta, .result { font-variant-numeric: tabular-nums; color: var(--ink-muted); font-size: 11.5px; white-space: nowrap; }
.elapsed { border-left: 1px solid var(--line-strong); padding-left: 10px; }
button { flex: none; border: 0; background: none; cursor: pointer; font: inherit; padding: 5px; gap: 3px; border-radius: 5px; }
button:hover, summary:hover { background: var(--accent-soft); }
.command.failed summary:hover { background: color-mix(in srgb, var(--danger) 7%, var(--paper)); }
.command.failed .summary-output { color: color-mix(in srgb, var(--danger) 72%, var(--ink)); }
button[aria-expanded=true] svg, details[open] .chevron { transform: rotate(180deg); }
.operations { margin-top:4px; border-top:1px solid var(--line); }
ol { list-style:none; padding:0; margin:0; }
li + li { border-top: 1px solid var(--line); }
.file-row { padding-block:8px; }
summary { display:grid; grid-template-columns: max-content 14px minmax(0,1fr) max-content 14px; align-items:center; gap:2px 9px; padding:8px 2px; border-radius:6px; list-style:none; cursor:pointer; color:var(--ink-muted); }
summary::-webkit-details-marker { display:none; }
.summary-output { grid-column:3 / -1; color:var(--ink-muted); font-size:11.5px; }
details[open] .summary-output { display:none; }
details[open] code { white-space:pre-wrap; overflow-wrap:anywhere; }
.detail { padding:8px 11px; margin:0 0 9px; color:var(--ink); background:var(--canvas); border-radius:7px; }
.detail-meta { flex-wrap:wrap; gap:3px 12px; }
.detail pre { margin:6px 0 0; padding:0; font:12px/1.65 var(--font-mono); white-space:pre-wrap; overflow-wrap:anywhere; max-height:min(260px,32dvh); overflow:auto; overscroll-behavior:contain; }
.quiet { margin: 4px 0; color:var(--ink-muted); }
@container (max-width: 560px) {
  .ga-activity { padding-inline: 8px; }
  .elapsed { padding-left: 6px; }
  .agent { display: none; }
  .summary { flex-wrap: wrap; gap: 1px 5px; }
  code { max-width: 100%; }
  .current, summary { font-size: 11.5px; gap: 4px; }
  summary { grid-template-columns:14px minmax(0,1fr) max-content 14px; }
  summary time { grid-column:2; grid-row:1; }
  summary .result { grid-column:3; grid-row:1; }
  summary .chevron { grid-column:4; grid-row:1; }
  summary code, .summary-output { grid-column:2/-1; }
}
@media (prefers-reduced-motion: no-preference) {
  .spin { animation: ga-rotate 1.4s linear infinite; }
  @keyframes ga-rotate { to { transform: rotate(360deg); } }
}
</style>

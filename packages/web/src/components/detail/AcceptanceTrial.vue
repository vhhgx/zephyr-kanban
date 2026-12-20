<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowUpRight, Check, ChevronDown, ClipboardCheck, Play, SquareTerminal } from '@lucide/vue'
import type { AcceptanceTrial, LaunchStatus, TrialInput, TrialReceipt } from '@zephyr-kanban/core'
import { matchesTrial, runningTrial } from '@zephyr-kanban/core/contracts/trial'
import { api } from '../../api/client.ts'
import { useLauncherStore, type LaunchTarget } from '../../stores/launcher.ts'

const props = defineProps<{ id: string; trial: AcceptanceTrial; target: LaunchTarget; disabled: boolean }>()
const emit = defineEmits<{ tried: [receipt: TrialReceipt]; refresh: [] }>()
const launcher = useLauncherStore()
const external = ref(false)
const note = ref('')
const saving = ref(false)
const error = ref('')
const selected = ref('')
const busy = computed(() => props.disabled || saving.value || launcher.preparing.has(props.target.repoId))
const runs = computed(() => launcher.list(props.target.repoId).filter(s =>
  s.projectId === props.target.id && matchesTrial(props.trial, s.workspace)).sort((a,b) => b.startedAt - a.startedAt))
const candidates = computed(() => runs.value.filter(runningTrial))
const service = computed(() => candidates.value.find(s => token(s) === selected.value) ||
  candidates.value.find(s => s.url) || candidates.value[0])
const progress = computed(() => service.value || runs.value.find(s => !s.endedAt) || runs.value[0])
const automatic = computed(() => props.trial.mode === 'branch')
const subtitle = computed(() => {
  const s = progress.value
  if (props.trial.receipt) return props.trial.receipt.method === 'external' ? '外部验证' : props.trial.receipt.combined ? '联合验收版' : '验收版'
  if (s?.phase === 'failed') return s.serviceId === '@install' ? '依赖安装失败' : '启动失败'
  if (s?.phase === 'stopped') return '服务已停止'
  if (s?.phase === 'exited') return '命令已结束，未检测到运行中的服务'
  if (s?.phase === 'stopping') return '正在停止'
  if (s?.serviceId === '@install') return '正在安装依赖'
  if (s?.phase === 'starting') return '正在启动'
  if (s?.buildOnly) return '仅在构建，请在启动器中配置运行命令。'
  if (service.value) return service.value.workspace?.selection?.sources.length ? '联合验收版运行中' : '验收版运行中'
  if (automatic.value) return '将在独立工作树运行此提交，主目录保持不变。'
  return '将从' + (props.trial.mode === 'direct' ? '主目录' : '本卡工作树') + '启动，包含该目录的未提交改动。'
})
function token(s: LaunchStatus) {
  return [s.workspace?.id,s.serviceId,s.startedAt].join(':')
}
function run() {
  const trial = props.trial
  error.value = ''
  if (trial.mode === 'branch' && trial.branch && trial.head)
    void launcher.launchVersion(props.target, { target:{ name:trial.branch, oid:trial.head }, sources:[] })
  else void launcher.launchLocal(props.target,trial)
}
function logs() {
  const workspace = progress.value?.workspace
  if (workspace) launcher.open({ ...props.target, workspace, trial:true, exact:automatic.value,
    ...(props.trial.fingerprint ? { expectedEdits:props.trial.fingerprint } : {}) })
}
async function record() {
  if (busy.value) return
  const s = service.value
  let input: TrialInput
  if (external.value) input = { method:'external', version:props.trial.version, note:note.value.trim() }
  else if (s?.workspace) input = { method:'launcher', version:props.trial.version, workspaceId:s.workspace.id,
    serviceId:s.serviceId, startedAt:s.startedAt }
  else return
  saving.value = true
  error.value = ''
  try {
    emit('tried', await api.recordTrial(props.id,input))
  } catch (e) { error.value = e instanceof Error ? e.message : '保存试用结果失败，请刷新后重试' }
  finally { saving.value = false }
}
onMounted(() => { launcher.trialViews++ })
onBeforeUnmount(() => { launcher.trialViews-- })
</script>

<template>
  <section class="trial" aria-label="试运行与验证" :class="{ checked: trial.receipt }">
    <div class="trial-row">
      <div class="trial-intro">
        <strong><Check v-if="trial.receipt" :size="15" /><span v-else>1</span>{{ trial.receipt ? '已记录试用' : '试运行' }}</strong>
        <code :title="trial.path || trial.branch || target.path">{{ trial.branch || '当前目录' }}<template v-if="trial.head"> · {{ trial.head.slice(0,8) }}</template></code>
        <small v-if="!trial.receipt" role="status" :class="{ failed: progress?.phase === 'failed' }">{{ subtitle }}</small>
      </div>
      <div class="trial-controls">
        <select v-if="candidates.length > 1" aria-label="验收服务" :value="service && token(service)" @change="selected = ($event.target as HTMLSelectElement).value">
          <option v-for="s in candidates" :key="token(s)" :value="token(s)">{{ s.workspace?.selection?.sources.length ? '联合 · ' : '' }}{{ s.name }}{{ s.port ? ' · ' + s.port : '' }}</option>
        </select>
        <a v-if="service?.url" class="run" :href="service.url" target="_blank" rel="noopener noreferrer"><ArrowUpRight :size="14" />打开验收页面</a>
        <button v-else-if="!progress || progress.endedAt" type="button" class="run" :disabled="busy" @click="run">
          <Play :size="14" />{{ launcher.preparing.has(target.repoId) ? '准备中…' : progress ? '重新启动' : '启动验收版' }}
        </button>
        <button v-if="progress" type="button" class="plain" @click="logs"><SquareTerminal :size="14" />{{ service?.url || progress.endedAt ? '运行日志' : '查看启动器' }}</button>
        <slot />
      </div>
    </div>
    <div v-if="trial.receipt" class="trial-note">
      <span>{{ subtitle }} · {{ trial.receipt.note }}</span><time>{{ new Date(trial.receipt.at).toLocaleString() }}</time>
    </div>
    <template v-else>
      <div class="trial-line">
        <details :open="!!service || external">
          <summary><ChevronDown :size="14" />核对验收标准 · {{ trial.checks.length }} 项</summary>
          <ul><li v-for="(check,i) in trial.checks" :key="i">{{ check }}</li></ul>
        </details>
        <button v-if="trial.policy === 'guided'" type="button" class="plain" :disabled="busy" :aria-expanded="external"
          @click="external = !external; error = ''">{{ external ? '返回看板试运行' : '已在其他环境验证' }}</button>
      </div>
      <template v-if="external">
        <label>外部验证记录
          <textarea v-model="note" :disabled="busy" rows="2" maxlength="1000" placeholder="在哪个环境试用了本版、检查了哪些功能、结果如何" />
        </label>
      </template>
      <div v-if="service || external" class="trial-row trial-confirm">
        <small>{{ external ? '记录会保留在卡片动态中。' : service?.url ? '请打开页面实际操作，核对上方各项。' : '未识别到网页地址。请在应用或终端中实际试用，查看输出。' }}记录后再决定是否通过。</small>
        <button type="button" class="run" :disabled="busy || (external && !note.trim())" @click="record">
          <ClipboardCheck :size="14" />{{ saving ? '正在记录…' : external ? '保存验证记录' : '已试用，记录结果' }}
        </button>
      </div>
      <small v-else-if="trial.policy === 'launcher'">请从看板启动验收版。运行后可记录试用结果。</small>
      <small v-if="error" class="failed" role="alert">{{ error }}
        <button type="button" class="plain" :disabled="busy" @click="emit('refresh')">刷新验收状态</button>
      </small>
    </template>
  </section>
</template>

<style scoped>
.trial { display:grid; grid-template-columns:minmax(0,1fr); gap:10px; padding:12px 14px; background:var(--paper); border:1px solid var(--line); border-radius:10px; }
.trial-row, .trial-line, .trial-controls, .trial-note, .trial-intro { display:flex; align-items:center; gap:6px 12px; flex-wrap:wrap; min-width:0; }
.trial-intro, .trial-row > small, .trial-line > details { flex:1 1 225px; min-width:0; }
.trial-intro strong, .run, .plain, summary { display:inline-flex; align-items:center; gap:5px; }
.trial-intro strong { font-size:13px; }
.trial-intro strong span { display:inline-grid; place-items:center; width:18px; height:18px; border-radius:50%; background:var(--accent-dark); color:white; font:500 11px var(--font-mono); }
.trial-intro small { flex-basis:100%; }
.trial-controls { gap:7px 12px; }
.trial button { border:0; cursor:pointer; font-family:inherit; }
.trial button:disabled { cursor:default; opacity:.55; }
.trial .plain { padding:3px 0; background:none; }
.trial-controls select { font:inherit; font-size:12px; max-width:100%; padding:5px 8px; border-radius:6px; border:1px solid var(--line); background:var(--paper); }
.run, .plain, summary, li, .trial-note, .trial small { font-size:12px; line-height:1.55; }
.trial .run { padding:7px 12px; color:white; border-radius:7px; font-weight:500; background:var(--accent-dark); text-decoration:none; }
.run:hover { filter:brightness(1.08); }
.plain, .checked strong { color:var(--accent-dark); }
.plain:enabled:hover { text-decoration:underline; }
.trial-line { border-top:1px solid var(--line); padding-top:8px; align-items:baseline; }
.trial small, .trial-note, li { color:var(--ink-muted); overflow-wrap:anywhere; }
.trial .failed { color:var(--danger, #ae3039); }
.trial-note time { margin-left:auto; white-space:nowrap; }
summary { cursor:pointer; list-style:none; }
summary::-webkit-details-marker { display:none; }
details:not([open]) svg { transform:rotate(-90deg); }
ul { margin:5px 0 0; padding:0 8px 0 19px; max-height:155px; overflow:auto; }
li + li { margin-top:4px; }
.trial-confirm { padding-top:2px; }
.trial label { display:grid; font-size:12px; gap:4px; }
.trial textarea { width:100%; min-width:0; font-size:13px; padding:8px; color:var(--ink); background:var(--paper); border:1px solid var(--line-strong); border-radius:7px; }
</style>

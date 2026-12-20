<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Activity, AlertTriangle, ArrowRight, Clock3, FileText, Terminal, BookMarked, CheckCircle2, ChevronDown, ChevronRight, CircleSlash, Clock, FileCode2, FileDiff, Loader2, Square, X, XCircle } from '@lucide/vue'
import type { Card, Execution } from '@zephyr-kanban/core'
import MarkdownRender from 'markstream-vue'
import { api, type RunGroupDetail } from '../api/client.ts'
import { MARKSTREAM_CUSTOM_ID } from '../markstream.ts'
import { computeTokenMetrics, executionTokenMetrics } from '../token-metrics.ts'
import { adapterName } from '../agent-options.ts'
import { cardCode } from '../card-code.ts'
import { splitRunOutput, formatRunReports, extractMemoryWrites } from '../run-output.ts'
import { showToast } from '../toast.ts'
import DiffViewerDialog from './DiffViewerDialog.vue'

const props = defineProps<{ groupId: string; card?: Card; pending?: 'answer' | 'plan' | null }>()
const emit = defineEmits<{ close: []; resolve: [section: 'answer' | 'plan'] }>()

const detail = ref<RunGroupDetail | null>(null)
const diffOpen = ref(false)
const diffInitialFile = ref<string | null>(null)
const thoughtOpen = ref<Record<string, boolean>>({})
const resolvedCardId = computed(() => props.card?.id ?? detail.value?.executions[0]?.cardId ?? null)

function openDiff(file: string | null = null): void {
  diffInitialFile.value = file
  diffOpen.value = true
}

function isThoughtExpanded(executionId: string, hasBody: boolean, running: boolean): boolean {
  const override = thoughtOpen.value[executionId]
  if (override !== undefined) return override
  // 正在思考且正文尚未出现时默认展开，一旦正文出现或结束后自动折叠隐藏长篇思考。
  return running && !hasBody
}

function toggleThought(executionId: string, hasBody: boolean, running: boolean): void {
  thoughtOpen.value = { ...thoughtOpen.value, [executionId]: !isThoughtExpanded(executionId, hasBody, running) }
}
const loading = ref(false)
const stopping = ref(false)
const loadFailed = ref(false)
const error = ref<string | null>(null)
watch(error, value => { if (value) { showToast(value, 'error'); error.value = null } })

/** 当前选中的步骤 key（用户手动点选优先；否则自动跟随正在执行的步骤）。 */
const selectedStepKey = ref<string | null>(null)
const userPinnedStep = ref(false)
type RunTab = 'output' | 'prompt' | 'log'
const activeTab = ref<Record<string, RunTab>>({})
/** 已加载的完整输出（api.executionOutput）。 */
const outputs = ref<Record<string, string>>({})
const outputLoading = ref<Record<string, boolean>>({})
const outputFailed = ref<Record<string, boolean>>({})

const outputInFlight = new Set<string>()
let timer: ReturnType<typeof setInterval> | null = null
let disposed = false
let inFlight = false

function stopPolling(): void {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

const active = computed(() => detail.value?.status === 'running' || detail.value?.status === 'pending')
const plan = computed(() => detail.value?.plan ?? null)
const hasWorkerExecution = computed(() => (detail.value?.executions ?? []).some(e => e.runRole === 'worker'))
const isPlanningOnly = computed(() => active.value && plan.value === null && !hasWorkerExecution.value)

/** 实时 Token 与速度指标：已完成用落库精确值；运行中若尚未入库，按已拉取的实时输出动态计算估算速度。 */
function liveStepTokenLine(execution: Execution): string {
  const persisted = executionTokenMetrics(execution)
  if (persisted.hasTokens) return persisted.compactLine
  if (execution.status !== 'running') return ''
  const liveOutput = currentExecView.value?.cleanOutput ?? ''
  const estOut = Math.ceil(liveOutput.length / 4)
  const estIn = Math.ceil(execution.promptSnapshot.length / 4)
  if (estIn === 0 && estOut === 0) return ''
  return computeTokenMetrics({
    inputTokens: estIn,
    outputTokens: estOut,
    tokenEstimated: true,
    startedAt: execution.startedAt,
    firstTokenAt: execution.firstTokenAt ?? null,
    endedAt: null,
  }).compactLine
}

// 后端已将实际拆解、工作步骤和汇总纳入进度。自动生成的计划没有拆解执行。
const progressStats = computed(() => detail.value?.progress ?? { total: 0, completed: 0 })

const percent = computed(() => {
  const { completed, total } = progressStats.value
  if (total === 0) return 0
  return Math.round((completed / total) * 100)
})

type PlanWorker = NonNullable<RunGroupDetail['plan']>['workers'][number]

const STATUS_LABEL: Record<string, string> = {
  pending: '等待中',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已停止',
  interrupted: '已中断',
  completed: '已完成',
  mixed: '部分成功',
}

const WRITE_CLASS_LABEL: Record<string, string> = {
  'read-only': '只读',
  'doc-write': '文档写',
  'code-write': '代码写',
}

interface StepNode {
  readonly key: string
  readonly index: number
  readonly kind: 'master' | 'worker' | 'synth'
  readonly shortLabel: string
  readonly title: string
  readonly status: string
  readonly execution: Execution | null
  readonly worker: PlanWorker | null
}

/** 将每条 worker 执行记录匹配回拆解计划里的 w1/w2/w3。 */
const workerExecutionMap = computed(() => {
  const map = new Map<string, Execution>()
  const workers = plan.value?.workers ?? []
  if (workers.length === 0) return map
  let workerSeq = 0
  for (const execution of detail.value?.executions ?? []) {
    if (execution.runRole !== 'worker') continue
    const snap = execution.promptSnapshot
    const byInstruction = snap
      ? workers.find(w => {
          const probe = w.instruction.trim().slice(0, 64)
          return probe.length > 0 && snap.includes(probe)
        })
      : undefined
    const matched = byInstruction ?? workers[workerSeq] ?? null
    if (matched !== null) map.set(matched.key, execution)
    workerSeq += 1
  }
  return map
})

/** 构造顶部横向步骤条的有序节点：拆解计划 → w1..wN → 汇总验收（多 worker 时）。 */
const steps = computed<readonly StepNode[]>(() => {
  const executions = detail.value?.executions ?? []
  const masterExec = [...executions].reverse().find(e => e.runRole === 'master') ?? null
  const synthExec = [...executions].reverse().find(e => e.runRole === 'synth') ?? null
  const nodes: StepNode[] = []

  if (masterExec !== null || (!plan.value?.workers.length && executions.length === 0)) {
    nodes.push({
      key: 'master',
      index: 1,
      kind: 'master',
      shortLabel: '拆解计划',
      title: '主 Agent · 任务拆解与计划',
      status: masterExec?.status ?? (plan.value !== null ? 'succeeded' : 'pending'),
      execution: masterExec,
      worker: null,
    })
  }

  if (plan.value !== null && plan.value.workers.length > 0) {
    for (const worker of plan.value.workers) {
      const exec = workerExecutionMap.value.get(worker.key) ?? null
      nodes.push({
        key: worker.key,
        index: nodes.length + 1,
        kind: 'worker',
        shortLabel: worker.key,
        title: worker.title === 'solo' ? '子 Agent' : worker.title,
        status: exec?.status ?? 'pending',
        execution: exec,
        worker,
      })
    }
    if ((active.value && plan.value.workers.length > 1) || synthExec !== null) {
      nodes.push({
        key: 'synth',
        index: nodes.length + 1,
        kind: 'synth',
        shortLabel: '汇总验收',
        title: '主 Agent · 汇总与质检评判',
        status: synthExec?.status ?? 'pending',
        execution: synthExec,
        worker: null,
      })
    }
  } else {
    // 尚未拆解完成或无结构化计划时，若有其他非 master 执行也列出
    let idx = 1
    for (const exec of executions) {
      if (exec.runRole === 'master') continue
      const isSynth = exec.runRole === 'synth'
      nodes.push({
        key: exec.id,
        index: nodes.length + 1,
        kind: isSynth ? 'synth' : 'worker',
        shortLabel: isSynth ? '主 Agent' : `子 Agent ${idx}`,
        title: isSynth ? '主 Agent' : `子 Agent ${idx}`,
        status: exec.status,
        execution: exec,
        worker: null,
      })
      if (!isSynth) idx += 1
    }
  }

  return nodes
})

const currentStep = computed<StepNode | null>(() => {
  const list = steps.value
  if (list.length === 0) return null
  if (selectedStepKey.value !== null) {
    const found = list.find(s => s.key === selectedStepKey.value)
    if (found !== undefined) return found
  }
  return list.find(s => s.status === 'running') ?? [...list].reverse().find(s => s.execution !== null) ?? list[0] ?? null
})

function selectStep(step: StepNode): void {
  selectedStepKey.value = step.key
  userPinnedStep.value = true
  if (step.execution !== null) void loadOutput(step.execution.id)
}

function syncAutoSelectedStep(): void {
  const list = steps.value
  if (list.length === 0) return
  if (!userPinnedStep.value) {
    const target = list.find(s => s.status === 'running')
      ?? [...list].reverse().find(s => s.execution !== null)
      ?? list[0]
    if (target !== undefined) selectedStepKey.value = target.key
  }
  const activeStep = currentStep.value
  if (activeStep?.execution !== null && activeStep?.execution !== undefined) {
    void loadOutput(activeStep.execution.id)
  }
}

function statusIcon(status: string) {
  if (status === 'succeeded') return CheckCircle2
  if (status === 'failed') return XCircle
  if (status === 'cancelled') return CircleSlash
  if (status === 'running') return Loader2
  return Clock
}

function statusClass(status: string): string {
  if (status === 'succeeded' || status === 'completed') return 'run-status-ok'
  if (status === 'failed') return 'run-status-fail'
  if (status === 'running') return 'run-status-run'
  if (status === 'cancelled') return 'run-status-stop'
  return 'run-status-idle'
}

function writeClassLabel(value: string | undefined): string | null {
  if (value === undefined) return null
  return WRITE_CLASS_LABEL[value] ?? value
}

const VERDICT_BLOCK_PATTERN = /(?:```[a-zA-Z0-9_-]*[ \t]*\r?\n)?[ \t]*<<<VERDICT>>>[\s\S]*?<<<END_VERDICT>>>(?:[ \t]*\r?\n```)?/gi

/** 评判块由服务端解析成结构化 verdict（单一来源），这里只负责把它从正文里剥掉。 */
function stripVerdictBlock(text: string): string {
  return text.replace(VERDICT_BLOCK_PATTERN, '').replace(/\n{3,}/g, '\n\n').trim()
}

const THOUGHT_BLOCK_PATTERN = /<<<THOUGHT>>>([\s\S]*?)(?:<<<END_THOUGHT>>>|$)/g
const RUN_PLAN_BLOCK_PATTERN = /(?:```[a-zA-Z0-9_-]*[ \t]*\r?\n)?[ \t]*<<<RUN_PLAN>>>[\s\S]*?<<<END_RUN_PLAN>>>(?:[ \t]*\r?\n```)?/gi

interface OutputSegment {
  readonly key: string
  readonly kind: 'thought' | 'answer'
  readonly text: string
}

/** 按原始时间顺序拆出「思考 → 输出 → 思考 → 输出」交错段落，避免把思考和输出割裂成两块。 */
function parseOutputSegments(text: string): OutputSegment[] {
  const segments: OutputSegment[] = []
  let cursor = 0
  let index = 0
  for (const match of text.matchAll(THOUGHT_BLOCK_PATTERN)) {
    const start = match.index ?? 0
    if (start > cursor) {
      const answer = text.slice(cursor, start).replace(/\n{3,}/g, '\n\n').trim()
      if (answer !== '') segments.push({ key: `a-${index++}`, kind: 'answer', text: answer })
    }
    const thought = (match[1] ?? '').trim()
    if (thought !== '') segments.push({ key: `t-${index++}`, kind: 'thought', text: thought })
    cursor = start + match[0].length
  }
  if (cursor < text.length) {
    const tail = text.slice(cursor).replace(/\n{3,}/g, '\n\n').trim()
    if (tail !== '') segments.push({ key: `a-${index++}`, kind: 'answer', text: tail })
  }
  return segments
}

interface ExecView {
  readonly raw: string
  readonly cleanOutput: string
  readonly notices: readonly string[]
  readonly segments: readonly OutputSegment[]
  readonly rawPlanJson: string | null
  readonly memoryTargets: readonly string[]
  readonly hasPrompt: boolean
  readonly usingFullOutput: boolean
}

function buildExecView(execution: Execution, loaded: string | undefined, hasStructuredPlan: boolean): ExecView {
  const usingFullOutput = loaded !== undefined && loaded.trim() !== ''
  const full = usingFullOutput ? loaded : (execution.resultSummary ?? '')
  const clean = splitRunOutput(full)
  let body = clean.body
  if (!body && execution.resultSummary && usingFullOutput) body = splitRunOutput(execution.resultSummary).body
  if (execution.runRole === 'synth') body = stripVerdictBlock(body)
  let rawPlanJson: string | null = null
  if (execution.runRole === 'master' && hasStructuredPlan) {
    const planMatch = /<<<RUN_PLAN>>>([\s\S]*?)<<<END_RUN_PLAN>>>/i.exec(body)
    if (planMatch !== null) {
      rawPlanJson = (planMatch[1] ?? '').trim()
      body = body.replace(RUN_PLAN_BLOCK_PATTERN, '').replace(/\n{3,}/g, '\n\n').trim()
    }
  }
  const mem = extractMemoryWrites(body)
  const segments = parseOutputSegments(formatRunReports(mem.body))
  return {
    raw: full,
    cleanOutput: clean.body,
    notices: clean.notices,
    segments,
    rawPlanJson,
    memoryTargets: mem.targets,
    hasPrompt: execution.promptSnapshot.trim() !== '',
    usingFullOutput,
  }
}

const currentExecView = computed<ExecView | null>(() => {
  const exec = currentStep.value?.execution
  if (exec === undefined || exec === null) return null
  return buildExecView(exec, outputs.value[exec.id], plan.value !== null)
})

/** 质检评判只属于汇总步骤：取服务端解析好的组级 verdict（只是建议，不触发返工）。 */
const currentVerdict = computed<RunGroupDetail['verdict']>(() => {
  const exec = currentStep.value?.execution
  if (exec === undefined || exec === null || exec.runRole !== 'synth') return null
  return detail.value?.verdict ?? null
})

const multiple = computed(() => steps.value.length > 1)
const currentAgent = computed(() => {
  const step = currentStep.value
  const adapter = step?.execution?.adapterType ?? step?.worker?.adapter
  return adapter ? adapterName(adapter) : ''
})
const stepTokens = computed(() => currentStep.value?.execution ? liveStepTokenLine(currentStep.value.execution) : '')
const groupLabel = computed(() => {
  if (props.pending === 'answer') return '待回答'
  if (props.pending === 'plan') return '计划待审批'
  if (isPlanningOnly.value) return '拆解中'
  return detail.value ? STATUS_LABEL[detail.value.status] ?? detail.value.status : ''
})

function currentTab(key: string): RunTab {
  return activeTab.value[key] ?? 'output'
}

function selectTab(key: string, tab: RunTab): void {
  activeTab.value = { ...activeTab.value, [key]: tab }
}

async function loadOutput(executionId: string): Promise<void> {
  if (disposed || outputInFlight.has(executionId)) return
  outputInFlight.add(executionId)
  outputLoading.value = { ...outputLoading.value, [executionId]: true }
  try {
    const text = await api.executionOutput(executionId)
    if (disposed) return
    // 内容未变化时跳过引用更新，避免 200KB 长输出每 2 秒触发全量重绘与滚动条卡顿
    if (outputs.value[executionId] !== text) {
      outputs.value = { ...outputs.value, [executionId]: text }
    }
    outputFailed.value = { ...outputFailed.value, [executionId]: false }
  } catch {
    if (disposed) return
    outputFailed.value = { ...outputFailed.value, [executionId]: true }
  } finally {
    outputInFlight.delete(executionId)
    if (!disposed) outputLoading.value = { ...outputLoading.value, [executionId]: false }
  }
}

async function load(): Promise<void> {
  if (disposed || inFlight) return
  inFlight = true
  loading.value = true
  error.value = null
  try {
    const next = await api.runGroup(props.groupId)
    if (disposed) return
    loadFailed.value = false
    detail.value = next
    syncAutoSelectedStep()
    if (!active.value) stopPolling()
    else if (!timer) timer = setInterval(() => { void load() }, 2000)
  } catch (cause) {
    if (disposed) return
    loadFailed.value = true
    error.value = cause instanceof Error ? cause.message : '加载运行组失败'
    stopPolling()
  } finally {
    inFlight = false
    loading.value = false
  }
}

async function stop(): Promise<void> {
  if (stopping.value) return
  stopping.value = true
  error.value = null
  try {
    await api.stopRunGroup(props.groupId)
    await load()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '停止失败'
  } finally {
    stopping.value = false
  }
}

function formatDuration(execution: { startedAt: number; endedAt: number | null }): string {
  const end = execution.endedAt ?? Date.now()
  const seconds = Math.max(0, Math.round((end - execution.startedAt) / 1000))
  if (seconds < 60) return seconds + 's'
  return Math.floor(seconds / 60) + 'm' + String(seconds % 60).padStart(2, '0') + 's'
}

onMounted(() => { void load() })

onBeforeUnmount(() => {
  disposed = true
  stopPolling()
  outputInFlight.clear()
})
</script>

<template>
  <Dialog.Root open @open-change="e => { if (!e.open) emit('close') }">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner run-group-positioner">
        <Dialog.Content class="dialog-content run-group-content">
          <header class="run-group-header">
            <div class="run-group-header-title">
              <Activity :size="17" aria-hidden="true" />
              <Dialog.Title class="run-group-title">运行详情</Dialog.Title>
              <span v-if="card" class="run-card-code">{{ cardCode(card) }}</span>
              <span v-if="detail" class="run-status" :class="pending ? 'run-status-attention' : statusClass(detail.status)">
                <Loader2 v-if="active && !pending" class="spin" :size="12" />{{ groupLabel }}
              </span>
              <span v-if="multiple && progressStats.total" class="run-header-progress">
                {{ progressStats.completed }} / {{ progressStats.total }} 步
              </span>
            </div>
            <Dialog.CloseTrigger as-child>
              <button type="button" class="icon-button run-group-close" aria-label="关闭运行组"><X :size="16" /></button>
            </Dialog.CloseTrigger>
          </header>

          <div class="dialog-body run-group-body">
            <div v-if="loading && detail === null" class="run-empty">加载中…</div>

            <div v-if="loadFailed" class="run-error" role="alert">运行记录加载失败
              <button class="button button-secondary" type="button" :disabled="loading" @click="load">重新加载</button>
            </div>
            <template v-if="detail">
              <h3 v-if="card" class="run-card-title">{{ card.title }}</h3>
              <button v-if="pending" type="button" class="run-action" @click="emit('resolve', pending)">
                {{ pending === 'answer' ? '这张卡有问题需要回答' : '这张卡有计划需要审批' }}
                <strong>{{ pending === 'answer' ? '去回答' : '去审批' }}<ArrowRight :size="14" /></strong>
              </button>
              <!-- 横向步骤条 -->
              <nav v-if="multiple" class="run-stepper" aria-label="编排执行步骤">
                <template v-for="(step, idx) in steps" :key="step.key">
                  <div
                    v-if="idx > 0"
                    class="stepper-connector"
                    :class="{ done: steps[idx - 1]?.status === 'succeeded' }"
                    aria-hidden="true"
                  />
                  <button
                    type="button"
                    class="stepper-node"
                    :class="{ active: currentStep?.key === step.key }"
                    :data-status="step.status"
                    :aria-pressed="currentStep?.key === step.key"
                    @click="selectStep(step)"
                  >
                    <span class="stepper-circle" :data-status="step.status">
                      <component
                        v-if="step.status !== 'pending'"
                        :is="statusIcon(step.status)"
                        :size="14"
                        :class="{ spin: step.status === 'running' }"
                      />
                      <span v-else>{{ step.index }}</span>
                    </span>
                    <span class="stepper-labels">
                      <strong :title="step.title">{{ step.worker ? step.title : step.shortLabel }}</strong>
                      <small>
                        {{ STATUS_LABEL[step.status] ?? step.status }}
                        <template v-if="step.execution">· {{ formatDuration(step.execution) }}</template>
                      </small>
                    </span>
                  </button>
                </template>
              </nav>

              <div v-if="multiple && progressStats.total" class="run-progress-track" aria-label="运行进度" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
                <div class="run-progress-fill" :style="{ width: percent + '%' }" />
              </div>

              <!-- 当前选中步骤的详情工作区 -->
              <section v-if="currentStep !== null" class="step-detail-card">
                <header class="step-detail-head">
                  <h4 v-if="(currentStep.worker && currentStep.worker.title !== 'solo') || currentStep.kind === 'master'" class="step-detail-title">{{ currentStep.title }}</h4>
                  <div class="step-detail-meta">
                    <strong v-if="currentAgent">{{ currentAgent }}</strong>
                    <span v-if="(!currentStep.worker || currentStep.worker.title === 'solo') && currentStep.kind !== 'master'">{{ multiple ? currentStep.title : currentStep.kind === 'worker' ? '子 Agent' : '主 Agent' }}</span>
                    <span v-if="currentStep.execution?.model || currentStep.worker?.model">{{ currentStep.execution?.model || currentStep.worker?.model }}</span>
                    <span v-if="currentStep.worker?.writeClass">{{ writeClassLabel(currentStep.worker.writeClass) }}</span>
                    <span v-if="currentStep.worker?.dependsOn.length">依赖 {{ currentStep.worker.dependsOn.join('、') }}</span>
                    <span v-if="currentStep.execution" class="step-duration"><Clock3 :size="12" />{{ formatDuration(currentStep.execution) }}</span>
                    <span v-if="stepTokens" class="step-meta-tokens">{{ stepTokens }}</span>
                  </div>
                </header>

                <!-- 拆解步骤：展示目标与汇总验收要求 -->
                <div v-if="currentStep.kind === 'master' && plan !== null" class="step-plan-overview">
                  <div v-if="plan.goal" class="run-plan-block">
                    <span class="run-plan-label">本次目标</span>
                    <p class="run-plan-text">{{ plan.goal }}</p>
                  </div>
                  <div v-if="plan.synthesis" class="run-plan-block">
                    <span class="run-plan-label">汇总 / 验收要求</span>
                    <p class="run-plan-text">{{ plan.synthesis }}</p>
                  </div>
                </div>

                <!-- 子步骤：展示该步的验收要求与范围 -->
                <details v-if="currentStep.worker && (currentStep.worker.acceptanceCriteria || currentStep.worker.scope?.length)" :key="currentStep.key" class="step-worker-brief">
                  <summary>执行时的计划范围与验收标准</summary>
                  <p v-if="currentStep.worker.scope && currentStep.worker.scope.length > 0" class="run-plan-line">
                    <span class="run-plan-line-label">范围</span>{{ currentStep.worker.scope.join('、') }}
                  </p>
                  <p v-if="currentStep.worker.acceptanceCriteria" class="run-plan-line">
                    <span class="run-plan-line-label">验收</span>{{ currentStep.worker.acceptanceCriteria }}
                  </p>
                </details>

                <!-- 尚未开始的步骤 -->
                <div v-if="currentStep.execution === null" class="step-waiting">
                  <p>该步骤尚未开始执行，前置步骤完成后会自动启动。</p>
                  <pre v-if="currentStep.worker?.instruction" class="run-pre">{{ currentStep.worker.instruction }}</pre>
                </div>

                <!-- 已有执行记录的步骤：改动文件速览 + 折叠思考过程 + 页签切换输出 / 指令 -->
                <template v-else>
                  <div
                    v-if="(currentStep.execution.changedFiles?.length ?? 0) > 0"
                    class="step-changed-files"
                  >
                    <span class="step-changed-label">改动文件 ({{ currentStep.execution.changedFiles!.length }})</span>
                    <div class="step-changed-list">
                      <button
                        v-for="file in currentStep.execution.changedFiles"
                        :key="file"
                        type="button"
                        class="step-file-chip"
                        :title="`查看 ${file} 的 Diff`"
                        @click="openDiff(file)"
                      >
                        <FileCode2 :size="12" />
                        <span>{{ file }}</span>
                      </button>
                    </div>
                  </div>

                  <template v-if="currentExecView !== null">
                    <div v-if="currentVerdict" class="run-verdict" :class="currentVerdict.decision === 'pass' ? 'is-pass' : 'is-rework'">
                      <div class="run-verdict-head">
                        <span class="run-verdict-badge">
                          {{ currentVerdict.decision === 'pass' ? '评判：通过' : '评判：未通过 · 建议返工' }}
                        </span>
                      </div>
                      <p v-if="currentVerdict.summary" class="run-verdict-summary">{{ currentVerdict.summary }}</p>
                      <ul v-if="currentVerdict.issues.length > 0" class="run-verdict-issues">
                        <li v-for="(issue, index) in currentVerdict.issues" :key="index">{{ issue }}</li>
                      </ul>
                      <ul v-if="currentVerdict.reworkWorkers.length > 0" class="run-verdict-issues">
                        <li v-for="item in currentVerdict.reworkWorkers" :key="item.key">建议返工 {{ item.key }}：{{ item.feedback }}</li>
                      </ul>
                      <p v-if="currentVerdict.decision === 'rework'" class="run-verdict-note">引擎不会自动返工，请在验收卡上决定是否驳回。</p>
                    </div>

                    <div class="run-tabs" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        class="run-tab"
                        :class="{ active: currentTab(currentStep.key) === 'output' }"
                        :aria-selected="currentTab(currentStep.key) === 'output'"
                        @click="selectTab(currentStep.key, 'output')"
                      ><Activity :size="14" />执行输出</button>
                      <button
                        v-if="currentExecView.hasPrompt || currentStep.worker?.instruction"
                        type="button"
                        role="tab"
                        class="run-tab"
                        :class="{ active: currentTab(currentStep.key) === 'prompt' }"
                        :aria-selected="currentTab(currentStep.key) === 'prompt'"
                        @click="selectTab(currentStep.key, 'prompt')"
                      ><FileText :size="14" />下发指令</button>
                      <button type="button" role="tab" class="run-tab"
                        :aria-selected="currentTab(currentStep.key) === 'log'"
                        :class="{ active: currentTab(currentStep.key) === 'log' }"
                        @click="selectTab(currentStep.key, 'log')">
                        <Terminal :size="14" />运行日志
                        <span v-if="currentExecView.notices.length" class="notice-dot" aria-label="有告警" />
                      </button>
                    </div>

                    <div v-if="currentTab(currentStep.key) === 'output'" class="run-output">
                      <div v-if="!currentExecView.segments.length && !currentExecView.memoryTargets.length && !currentExecView.rawPlanJson && !currentVerdict" class="run-exec-pending" role="status">
                        <template v-if="currentStep.execution.status === 'failed'">
                          <XCircle :size="16" />执行失败，请查看运行日志
                        </template>
                        <template v-else-if="currentStep.execution.status === 'running'">
                          <Loader2 :size="16" class="spin" />正在等待 {{ currentAgent }} 输出…
                        </template>
                        <template v-else>{{ outputLoading[currentStep.execution.id] ? '加载输出中…' : '此步骤没有正文输出' }}</template>
                      </div>
                      <div v-else class="run-output-body">
                        <template v-for="(seg, idx) in currentExecView.segments" :key="`${currentStep.execution.id}-${seg.key}`">
                          <!-- 按原始时间顺序交错渲染：思考 → 输出 → 思考 → 输出 -->
                          <div v-if="seg.kind === 'thought'" class="run-thought-box">
                            <button
                              type="button"
                              class="run-thought-toggle"
                              :aria-expanded="isThoughtExpanded(`${currentStep.execution.id}:${seg.key}`, idx < currentExecView.segments.length - 1, currentStep.execution.status === 'running')"
                              @click="toggleThought(`${currentStep.execution.id}:${seg.key}`, idx < currentExecView.segments.length - 1, currentStep.execution.status === 'running')"
                            >
                              <ChevronDown v-if="isThoughtExpanded(`${currentStep.execution.id}:${seg.key}`, idx < currentExecView.segments.length - 1, currentStep.execution.status === 'running')" :size="13" />
                              <ChevronRight v-else :size="13" />
                              <span>
                                {{
                                  currentStep.execution.status === 'running' && idx === currentExecView.segments.length - 1
                                    ? '正在思考与排查…'
                                    : isThoughtExpanded(`${currentStep.execution.id}:${seg.key}`, idx < currentExecView.segments.length - 1, currentStep.execution.status === 'running')
                                      ? '思考过程（点击收起）'
                                      : '思考过程（已折叠，点击展开）'
                                }}
                              </span>
                            </button>
                            <pre
                              v-if="isThoughtExpanded(`${currentStep.execution.id}:${seg.key}`, idx < currentExecView.segments.length - 1, currentStep.execution.status === 'running')"
                              class="run-thought-body"
                            >{{ seg.text }}</pre>
                          </div>
                          <MarkdownRender
                            v-else
                            mode="chat"
                            html-policy="escape"
                            :custom-id="MARKSTREAM_CUSTOM_ID"
                            :content="seg.text"
                            :final="currentStep.execution.status !== 'running' || idx < currentExecView.segments.length - 1"
                            :fade="false"
                            :max-live-nodes="0"
                            :batch-rendering="true"
                            :render-batch-size="16"
                            :render-batch-delay="8"
                            :render-batch-budget-ms="4"
                            :render-code-blocks-as-pre="true"
                            :typewriter="false"
                          />
                        </template>
                        <details v-if="currentExecView.rawPlanJson !== null" class="run-raw-plan">
                          <summary>查看原始拆解计划 JSON</summary>
                          <pre class="run-thought-body">{{ currentExecView.rawPlanJson }}</pre>
                        </details>
                        <div v-if="currentExecView.memoryTargets.length > 0" class="memory-chips">
                          <BookMarked :size="13" />项目记忆
                          <code v-for="target in currentExecView.memoryTargets" :key="target">{{ target }}</code>
                        </div>
                      </div>
                      <button v-if="currentExecView.notices.length" type="button" class="notice-summary"
                        @click="selectTab(currentStep.key, 'log')">
                        <AlertTriangle :size="14" /><span>{{ currentExecView.notices.join(' · ') }}</span><ChevronRight :size="14" />
                      </button>
                      <p v-if="outputFailed[currentStep.execution.id] && !currentExecView.usingFullOutput" class="run-exec-note">
                        未取到输出文件，已回退展示执行摘要。
                      </p>
                    </div>

                    <div v-else-if="currentTab(currentStep.key) === 'log'" class="run-log">
                      <pre class="run-pre">{{ currentExecView.raw || '暂无日志' }}</pre>
                    </div>
                    <div v-else class="run-prompt">
                      <pre class="run-pre">{{ currentStep.execution.promptSnapshot || currentStep.worker?.instruction }}</pre>
                    </div>
                  </template>
                </template>
              </section>
            </template>
          </div>

          <footer v-if="active || resolvedCardId" class="dialog-footer run-group-footer">
            <button
              v-if="active"
              type="button"
              class="button button-danger run-stop-button"
              :disabled="stopping"
              @click="stop"
            >
              <Square :size="14" /> {{ stopping ? '正在停止…' : '停止运行组' }}
            </button>
            <span class="run-footer-spacer" />
            <button
              v-if="resolvedCardId !== null"
              type="button"
              class="button button-secondary"
              @click="openDiff(null)"
            >
              <FileDiff :size="14" /> 查看变更
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
    <DiffViewerDialog
      v-if="diffOpen && resolvedCardId !== null"
      :card-id="resolvedCardId"
      :group-id="props.groupId"
      :initial-file="diffInitialFile"
      title="编排本次代码变更"
      @close="diffOpen = false; diffInitialFile = null"
    />
  </Dialog.Root>
</template>

<style scoped>
.run-status { display: inline-flex; align-items: center; height: 22px; padding: 0 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600; }
.run-status-ok { background: var(--accent-soft); color: var(--accent-dark); }
.run-status-fail { background: rgba(var(--rgb-bug), 0.1); color: var(--danger); }
.run-status-run { background: rgba(var(--rgb-req), 0.1); color: var(--info); }
.run-status-stop { background: rgb(15 23 42 / 6%); color: var(--ink-muted); }
.run-status-idle { background: rgb(15 23 42 / 5%); color: var(--ink-ter); }
.run-header-progress { font: 500 12px/1 var(--font-mono); color: var(--ink-muted); }

.run-status-attention { color: #915306; background: #fff3d9; }
.run-status { gap: 5px; }
.run-card-code { font: 12px var(--font-mono); color: var(--ink-muted); }
.run-card-title { margin: 0; font: 600 17px/1.45 var(--font-puhuiti); overflow-wrap: anywhere; }
.run-action, .notice-summary, .run-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border: 0;
  border-radius: 8px;
  background: #fff8e9;
  color: #885004;
  text-align: left;
  font-size: 12px;
}
.run-action, .notice-summary { width: 100%; cursor: pointer; }
.run-action strong { display: flex; align-items: center; gap: 4px; margin-left: auto; }
.notice-summary { margin-top: 10px; line-height: 1.6; padding-block: 8px; }
.notice-summary svg { flex: none; }
.notice-summary svg:last-child { margin-left: auto; }
.notice-summary:hover, .run-action:hover { background: #fff1ce; }
.notice-dot { width: 6px; height: 6px; border-radius: 50%; background: #d48821; }
.run-stepper {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 2px 0;
  overflow-x: auto;
}
.stepper-connector {
  flex: 1 0 18px;
  min-width: 18px;
  max-width: 56px;
  height: 2px;
  border-radius: 1px;
  background: rgb(15 23 42 / 10%);
  transition: background 200ms ease;
}
.stepper-connector.done { background: var(--accent); }
.stepper-node {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  transition: background 150ms ease, border-color 150ms ease, box-shadow 150ms ease;
}
.stepper-node:hover { background: var(--wash); }
.stepper-node.active {
  border-color: rgb(15 23 42 / 12%);
  background: #ffffff;
  box-shadow: 0 2px 8px rgb(15 23 42 / 6%);
}
.stepper-node[data-status='running'].active {
  border-color: rgba(var(--rgb-req), .4);
}
.stepper-circle {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  font: 600 11.5px/1 var(--font-mono);
  background: rgb(15 23 42 / 8%);
  color: var(--ink-muted);
}
.stepper-circle[data-status='succeeded'] { background: var(--accent-soft); color: var(--accent-dark); }
.stepper-circle[data-status='running'] { background: rgba(var(--rgb-req), .12); color: var(--info); }
.stepper-circle[data-status='failed'] { background: rgba(var(--rgb-bug), .12); color: var(--danger); }
.stepper-labels {
  display: grid;
  gap: 2px;
}
.stepper-labels strong { max-width: 160px; overflow: hidden; text-overflow: ellipsis; font-size: 12.5px; font-weight: 600; line-height: 1.2; white-space: nowrap; }
.stepper-labels small { font-size: 11px; color: var(--ink-ter); line-height: 1.2; white-space: nowrap; }

.run-progress-track { flex: none; height: 4px; border-radius: 999px; background: rgb(15 23 42 / 7%); overflow: hidden; }
.run-progress-fill { height: 100%; border-radius: 999px; background: var(--accent); transition: width 240ms ease; }


.step-detail-card { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
.step-detail-head { display: grid; gap: 6px; }
.step-detail-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
.step-detail-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; font-size: 12px; color: var(--ink-muted); }
.step-detail-meta strong { color: var(--ink); font-weight: 600; }
.step-duration { display: inline-flex; gap: 4px; align-items: center; font-variant-numeric: tabular-nums; }
.step-meta-tokens { margin-left: auto; font: 11px/1.6 var(--font-mono); overflow-wrap: anywhere; }

.step-plan-overview { display: grid; gap: 8px; }
.step-worker-brief summary { cursor: pointer; font-size: 12px; color: var(--ink-muted); }
.step-worker-brief p { margin-top: 6px; }
.run-plan-block { display: grid; gap: 4px; padding: 10px 12px; border: 1px solid rgb(15 23 42 / 7%); border-radius: 9px; background: #fafbfc; }
.run-plan-label { font-size: 11.5px; font-weight: 600; color: var(--ink-ter); }
.run-plan-text { margin: 0; font-size: 12.5px; line-height: 1.6; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; }
.run-plan-key { flex: 0 0 auto; padding: 2px 7px; border-radius: 5px; background: rgb(15 23 42 / 7%); font-family: var(--font-mono); font-size: 11.5px; font-weight: 600; color: var(--ink); }
.run-plan-line { margin: 0; font-size: 12px; line-height: 1.6; color: var(--ink-muted); overflow-wrap: anywhere; }
.run-plan-line-label { margin-right: 6px; font-size: 11.5px; font-weight: 600; color: var(--ink-ter); }

.step-waiting { display: grid; gap: 10px; color: var(--ink-muted); font-size: 12.5px; }
.step-waiting p { margin: 0; }

.run-pre {
  margin: 0; padding: 10px 12px; max-height: 360px; overflow: auto;
  border: 1px solid var(--line); border-radius: 8px; background: #f8f9fb;
  font-family: var(--font-mono); font-size: 11.5px; line-height: 1.6; color: var(--ink-muted);
  white-space: pre-wrap; overflow-wrap: anywhere; min-width: 0;
}

.run-tabs { display: flex; gap: 20px; border-bottom: 1px solid var(--line); }
.run-tab {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 8px 0; border: none; border-bottom: 2px solid transparent; background: none;
  cursor: pointer; font-size: 12px; color: var(--ink-muted);
}
.run-tab.active { border-bottom-color: var(--accent); color: var(--ink); font-weight: 600; }
.run-output, .run-prompt, .run-log { min-width: 0; }
.run-log .run-pre, .run-prompt .run-pre { max-height: 42dvh; padding: 13px 15px; line-height: 1.75; }
.run-tab:hover { color: var(--ink); }
.run-output-body :deep(.markstream-vue) { font-size: 13px; line-height: 1.75; }
.run-output-body :deep(p:first-child) { margin-top: 0; }
.run-output-body :deep(p:last-child) { margin-bottom: 0; }

.run-output-body { min-width: 0; max-width: 100%; overflow-x: auto; font-size: 12.5px; color: var(--ink); }
.step-changed-files {
  display: grid;
  gap: 6px;
  padding: 9px 11px;
  border: 1px solid rgb(15 23 42 / 7%);
  border-radius: 9px;
  background: #fafbfc;
}
.step-changed-label { font-size: 11.5px; font-weight: 600; color: var(--ink-ter); }
.step-changed-list { display: flex; flex-wrap: wrap; gap: 6px; }
.step-file-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid rgb(15 23 42 / 10%);
  border-radius: 6px;
  background: #ffffff;
  color: var(--ink);
  font: 500 11.5px/1 var(--font-mono);
  cursor: pointer;
  transition: border-color 140ms ease, color 140ms ease, background 140ms ease;
}
.step-file-chip:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-dark);
}
.run-thought-box {
  margin-bottom: 10px;
  border: 1px solid rgb(15 23 42 / 7%);
  border-radius: 8px;
  background: #f8f9fb;
  overflow: hidden;
}
.run-thought-toggle {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 5px;
  padding: 7px 10px;
  border: 0;
  background: transparent;
  color: var(--ink-ter);
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.run-thought-toggle:hover { color: var(--ink-muted); }
.run-thought-body {
  margin: 0;
  padding: 0 12px 10px;
  max-height: 240px;
  overflow: auto;
  color: var(--ink-ter);
  font: 11.5px/1.6 var(--font-sans);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.run-exec-pending {
  display: flex; align-items: center; justify-content: center; min-height: 92px;
  gap: 8px; font-size: 13px; color: var(--ink-muted);
}
.run-exec-pending .spin { color: var(--info); }
.spin { animation: run-turn 1.2s linear infinite; }
@keyframes run-turn { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
.run-exec-note { margin: 6px 0 0; font-size: 11.5px; color: var(--ink-ter); }
.run-verdict { display: grid; gap: 6px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: #f8f9fb; }
.run-verdict.is-pass { border-color: var(--accent); }
.run-verdict.is-rework { border-color: var(--danger); }
.run-verdict-head { display: flex; align-items: center; gap: 8px; }
.run-verdict-badge { padding: 2px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; }
.run-verdict.is-pass .run-verdict-badge { background: var(--accent-soft); color: var(--accent-dark); }
.run-verdict.is-rework .run-verdict-badge { background: rgba(var(--rgb-bug), 0.1); color: var(--danger); }
.run-verdict-rounds { font-size: 11.5px; color: var(--ink-ter); }
.run-verdict-summary { margin: 0; font-size: 12.5px; line-height: 1.6; color: var(--ink); overflow-wrap: anywhere; }
.run-verdict-issues { margin: 0; padding-left: 18px; display: grid; gap: 3px; font-size: 12px; line-height: 1.6; color: var(--ink-muted); }
.run-verdict-note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--ink-ter); }

.run-empty { padding: 24px; text-align: center; color: var(--ink-muted); font-size: 13px; }
.run-stop-button { flex: 0 0 auto; }
.run-footer-spacer { flex: 1 1 auto; }

.run-group-positioner { z-index: var(--z-dialog); }
.run-group-content {
  display: flex;
  flex-direction: column;
  width: min(740px, 94vw);
  max-height: min(85dvh, 860px);
  overflow: hidden;
  border: 1px solid rgb(15 23 42 / 12%);
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 24px 64px -12px rgb(15 23 42 / 24%), 0 6px 20px -4px rgb(15 23 42 / 10%);
}
.run-group-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 12px;
  padding: 18px 22px;
  overflow: auto;
  overscroll-behavior: contain;
}
.run-group-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 18px;
  border-bottom: 1px solid rgb(15 23 42 / 7%);
  background: #fafbfc;
}
.run-group-header-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.run-group-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  color: var(--ink);
}
.run-group-close { flex: 0 0 auto; width: 30px; height: 30px; }
.run-raw-plan {
  margin-top: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--canvas);
  overflow: hidden;
}
.run-raw-plan summary {
  padding: 7px 11px;
  font-size: 12px;
  color: var(--ink-muted);
  cursor: pointer;
  user-select: none;
}
.run-raw-plan summary:hover { color: var(--ink); }
.run-group-footer .button { min-height: 32px; font-size: 12px; }
.run-group-footer {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 18px;
  border-top: 1px solid rgb(15 23 42 / 7%);
  background: #fafbfc;
}

@media (max-width: 620px) {
  .run-group-positioner {
    align-items: flex-end;
    padding: 0;
  }
  .run-group-content {
    width: 100vw;
    max-width: 100vw;
    max-height: 92dvh;
    border: 0;
    border-radius: 14px 14px 0 0;
  }
  .run-tabs { gap: 16px; }
  .run-tab { gap: 4px; }
  .step-meta-tokens { width: 100%; margin-left: 0; }
  .run-group-header-title { gap: 6px; }
  .run-group-header {
    padding: 10px 14px;
  }
  .run-group-body {
    padding: 12px 14px;
  }
  .run-group-footer {
    padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  }
}
</style>

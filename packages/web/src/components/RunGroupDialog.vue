<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { BookMarked, CheckCircle2, ChevronDown, ChevronRight, CircleSlash, Clock, FileCode2, FileDiff, Loader2, Square, X, XCircle } from '@lucide/vue'
import type { Execution } from '@zephyr-kanban/core'
import MarkdownRender from 'markstream-vue'
import { api, type RunGroupDetail } from '../api/client.ts'
import { MARKSTREAM_CUSTOM_ID } from '../markstream.ts'
import { computeTokenMetrics, executionTokenMetrics } from '../token-metrics.ts'
import { showToast } from '../toast.ts'
import DiffViewerDialog from './DiffViewerDialog.vue'

const props = defineProps<{ groupId: string; cardId?: string }>()
const emit = defineEmits<{ close: [] }>()

const detail = ref<RunGroupDetail | null>(null)
const diffOpen = ref(false)
const diffInitialFile = ref<string | null>(null)
const thoughtOpen = ref<Record<string, boolean>>({})
const resolvedCardId = computed(() => props.cardId ?? detail.value?.executions[0]?.cardId ?? null)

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
const error = ref<string | null>(null)
watch(error, value => { if (value) { showToast(value, 'error'); error.value = null } })

/** 当前选中的步骤 key（用户手动点选优先；否则自动跟随正在执行的步骤）。 */
const selectedStepKey = ref<string | null>(null)
const userPinnedStep = ref(false)
/** 每个步骤当前查看的页签：输出与结论 / 下发指令。 */
const activeTab = ref<Record<string, 'output' | 'prompt'>>({})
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
  const liveOutput = outputs.value[execution.id] ?? execution.resultSummary ?? ''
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

const progressStats = computed(() => {
  const raw = detail.value?.progress ?? { total: 0, completed: 0 }
  const workersCount = plan.value?.workers.length ?? 0
  const plannedTotal = workersCount > 0 ? 1 + workersCount + (workersCount > 1 ? 1 : 0) : 0
  const total = Math.max(raw.total, plannedTotal)
  const completed = Math.min(raw.completed, total)
  return { completed, total }
})

const percent = computed(() => {
  if (isPlanningOnly.value) return 12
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

  if (masterExec !== null || plan.value !== null || executions.length === 0) {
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
        title: worker.title,
        status: exec?.status ?? 'pending',
        execution: exec,
        worker,
      })
    }
    if (plan.value.workers.length > 1 || synthExec !== null) {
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
        key: isSynth ? 'synth' : `w${idx}`,
        index: nodes.length + 1,
        kind: isSynth ? 'synth' : 'worker',
        shortLabel: isSynth ? '汇总验收' : `w${idx}`,
        title: isSynth ? '主 Agent · 汇总与质检评判' : `子 Agent #${idx}`,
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

const MEMORY_WRITE_PATTERN = /<<<MEMORY_WRITE>>>([\s\S]*?)<<<END_MEMORY_WRITE>>>/g

function extractMemoryWrites(text: string): { targets: readonly string[]; body: string } {
  const targets: string[] = []
  for (const match of text.matchAll(MEMORY_WRITE_PATTERN)) {
    try {
      const parsed = JSON.parse(match[1] ?? '') as { target_file?: unknown }
      targets.push(typeof parsed.target_file === 'string' ? parsed.target_file : '项目记忆')
    } catch {
      targets.push('项目记忆')
    }
  }
  const body = targets.length > 0
    ? text.replace(MEMORY_WRITE_PATTERN, '').replace(/\n{3,}/g, '\n\n').trim()
    : text
  return { targets, body }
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
  readonly segments: readonly OutputSegment[]
  readonly rawPlanJson: string | null
  readonly memoryTargets: readonly string[]
  readonly hasPrompt: boolean
  readonly usingFullOutput: boolean
}

function buildExecView(execution: Execution, loaded: string | undefined, hasStructuredPlan: boolean): ExecView {
  const usingFullOutput = loaded !== undefined && loaded.trim() !== ''
  const full = usingFullOutput ? loaded : (execution.resultSummary ?? '')
  let body = full
  if (execution.runRole === 'synth' && full !== '') body = stripVerdictBlock(full)
  let rawPlanJson: string | null = null
  if (execution.runRole === 'master' && hasStructuredPlan) {
    const planMatch = /<<<RUN_PLAN>>>([\s\S]*?)<<<END_RUN_PLAN>>>/i.exec(body)
    if (planMatch !== null) {
      rawPlanJson = (planMatch[1] ?? '').trim()
      body = body.replace(RUN_PLAN_BLOCK_PATTERN, '').replace(/\n{3,}/g, '\n\n').trim()
    }
  }
  const mem = extractMemoryWrites(body)
  const segments = parseOutputSegments(mem.body)
  return {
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

function currentTab(key: string): 'output' | 'prompt' {
  return activeTab.value[key] ?? 'output'
}

function selectTab(key: string, tab: 'output' | 'prompt'): void {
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
    detail.value = next
    syncAutoSelectedStep()
    if (!active.value) stopPolling()
  } catch (cause) {
    if (disposed) return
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

onMounted(async () => {
  await load()
  if (!disposed && active.value && error.value === null) {
    timer = setInterval(() => { void load() }, 2000)
  }
})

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
              <Dialog.Title class="run-group-title">编排运行组</Dialog.Title>
              <span v-if="detail !== null" class="run-status" :class="statusClass(detail.status)">
                {{ STATUS_LABEL[detail.status] ?? detail.status }}
              </span>
              <span v-if="detail !== null" class="run-header-progress">
                <template v-if="isPlanningOnly">正在拆解任务…</template>
                <template v-else-if="progressStats.total > 0">{{ progressStats.completed }} / {{ progressStats.total }} 步骤</template>
              </span>
            </div>
            <Dialog.CloseTrigger as-child>
              <button type="button" class="icon-button run-group-close" aria-label="关闭运行组"><X :size="16" /></button>
            </Dialog.CloseTrigger>
          </header>

          <div class="dialog-body run-group-body">
            <div v-if="loading && detail === null" class="run-empty">加载中…</div>

            <template v-else-if="detail !== null">
              <!-- 横向步骤条 -->
              <nav class="run-stepper" aria-label="编排执行步骤">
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
                      <strong>{{ step.shortLabel }}</strong>
                      <small>
                        {{ STATUS_LABEL[step.status] ?? step.status }}
                        <template v-if="step.execution">· {{ formatDuration(step.execution) }}</template>
                      </small>
                    </span>
                  </button>
                </template>
              </nav>

              <div class="run-progress-track" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
                <div class="run-progress-fill" :class="{ 'is-indeterminate': isPlanningOnly }" :style="{ width: percent + '%' }" />
              </div>

              <!-- 当前选中步骤的详情工作区 -->
              <section v-if="currentStep !== null" class="step-detail-card">
                <header class="step-detail-head">
                  <div class="step-detail-title-row">
                    <span v-if="currentStep.worker" class="run-plan-key">{{ currentStep.worker.key }}</span>
                    <h3 class="step-detail-title">{{ currentStep.title }}</h3>
                  </div>
                  <div class="step-detail-meta">
                    <span class="run-status" :class="statusClass(currentStep.status)">
                      {{ STATUS_LABEL[currentStep.status] ?? currentStep.status }}
                    </span>
                    <span v-if="currentStep.execution" class="step-meta-item">
                      {{ currentStep.execution.adapterType }}
                    </span>
                    <span v-else-if="currentStep.worker" class="step-meta-item">
                      {{ currentStep.worker.adapter }}
                    </span>
                    <span v-if="currentStep.execution?.model || currentStep.worker?.model" class="step-meta-item">
                      {{ currentStep.execution?.model || currentStep.worker?.model }}
                    </span>
                    <span v-if="writeClassLabel(currentStep.worker?.writeClass)" class="step-meta-item">
                      {{ writeClassLabel(currentStep.worker?.writeClass) }}
                    </span>
                    <span v-if="currentStep.worker && currentStep.worker.dependsOn.length > 0" class="step-meta-item">
                      依赖 {{ currentStep.worker.dependsOn.join('、') }}
                    </span>
                    <span v-if="currentStep.execution" class="step-meta-item">
                      耗时 {{ formatDuration(currentStep.execution) }}
                    </span>
                    <span
                      v-if="currentStep.execution && liveStepTokenLine(currentStep.execution)"
                      class="step-meta-tokens"
                    >
                      {{ liveStepTokenLine(currentStep.execution) }}
                    </span>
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
                <div v-if="currentStep.worker && (currentStep.worker.acceptanceCriteria || (currentStep.worker.scope && currentStep.worker.scope.length > 0))" class="step-worker-brief">
                  <p v-if="currentStep.worker.scope && currentStep.worker.scope.length > 0" class="run-plan-line">
                    <span class="run-plan-line-label">范围</span>{{ currentStep.worker.scope.join('、') }}
                  </p>
                  <p v-if="currentStep.worker.acceptanceCriteria" class="run-plan-line">
                    <span class="run-plan-line-label">验收</span>{{ currentStep.worker.acceptanceCriteria }}
                  </p>
                </div>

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
                      >输出与结论</button>
                      <button
                        v-if="currentExecView.hasPrompt || currentStep.worker?.instruction"
                        type="button"
                        role="tab"
                        class="run-tab"
                        :class="{ active: currentTab(currentStep.key) === 'prompt' }"
                        :aria-selected="currentTab(currentStep.key) === 'prompt'"
                        @click="selectTab(currentStep.key, 'prompt')"
                      >下发指令</button>
                    </div>

                    <div v-if="currentTab(currentStep.key) === 'output'" class="run-output">
                      <p v-if="outputLoading[currentStep.execution.id] && !currentExecView.usingFullOutput" class="run-exec-pending">正在加载完整输出…</p>
                      <p v-else-if="currentExecView.segments.length === 0 && currentExecView.memoryTargets.length === 0 && currentExecView.rawPlanJson === null" class="run-exec-pending">
                        {{ currentStep.execution.status === 'running' ? '正在执行中，等待输出…' : '暂无输出。' }}
                      </p>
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
                          <summary>查看原始拆解计划 JSON（已解析至上方卡片与步骤条）</summary>
                          <pre class="run-thought-body">{{ currentExecView.rawPlanJson }}</pre>
                        </details>
                        <div v-if="currentExecView.memoryTargets.length > 0" class="run-memory-chips">
                          <span v-for="(target, idx) in currentExecView.memoryTargets" :key="`${target}-${idx}`" class="run-memory-chip">
                            <BookMarked :size="12" /> 已提交知识变更 → {{ target }}
                          </span>
                        </div>
                      </div>
                      <p v-if="outputFailed[currentStep.execution.id] && !currentExecView.usingFullOutput" class="run-exec-note">
                        未取到输出文件，已回退展示执行摘要。
                      </p>
                    </div>

                    <div v-else class="run-prompt">
                      <pre class="run-pre">{{ currentStep.worker?.instruction || currentStep.execution.promptSnapshot }}</pre>
                    </div>
                  </template>
                </template>
              </section>
            </template>
          </div>

          <footer class="dialog-footer run-group-footer">
            <button
              v-if="active"
              type="button"
              class="button button-danger run-stop-button"
              :disabled="stopping"
              @click="stop"
            >
              <Square :size="14" /> {{ stopping ? '正在停止…' : '停止整个运行组' }}
            </button>
            <span class="run-footer-spacer" />
            <button
              v-if="resolvedCardId !== null"
              type="button"
              class="button button-secondary"
              @click="openDiff(null)"
            >
              <FileDiff :size="14" /> 查看代码 Diff
            </button>
            <button type="button" class="button button-secondary" @click="emit('close')">关闭</button>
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

/* 横向步骤条 */
.run-stepper {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px;
  overflow-x: auto;
  overflow-y: hidden;
  border: 1px solid rgb(15 23 42 / 7%);
  border-radius: 12px;
  background: #f8f9fb;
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
.stepper-node:hover { background: rgb(255 255 255 / 75%); }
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
.stepper-labels strong { font-size: 12.5px; font-weight: 600; line-height: 1.2; white-space: nowrap; }
.stepper-labels small { font-size: 11px; color: var(--ink-ter); line-height: 1.2; white-space: nowrap; }

.run-progress-track { flex: none; height: 4px; border-radius: 999px; background: rgb(15 23 42 / 7%); overflow: hidden; }
.run-progress-fill { height: 100%; border-radius: 999px; background: var(--accent); transition: width 240ms ease; }
.run-progress-fill.is-indeterminate { background: var(--info); }

/* 选中步骤详情卡片：固定在弹窗主区内部，由 .run-output / .run-prompt 独立滚动，防止展开思考后内容撑破卡片底边。 */
.step-detail-card {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  overflow: hidden;
  padding: 14px 16px;
  border: 1px solid rgb(15 23 42 / 8%);
  border-radius: 12px;
  background: #ffffff;
}
.step-detail-head {
  flex: none;
  display: grid;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgb(15 23 42 / 6%);
}
.step-detail-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.step-detail-title { margin: 0; font-size: 14px; font-weight: 600; color: var(--ink); line-height: 1.4; }
.step-detail-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 11.5px; color: var(--ink-muted); }
.step-meta-item {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  background: #f4f5f7;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-muted);
}
.step-meta-tokens {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-ter);
}

.step-plan-overview,
.step-worker-brief { display: grid; gap: 8px; }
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

.run-tabs { flex: none; display: flex; gap: 4px; border-bottom: 1px solid var(--line); }
.run-tab {
  padding: 5px 10px; border: none; border-bottom: 2px solid transparent; background: none;
  cursor: pointer; font-size: 12px; color: var(--ink-muted);
}
.run-tab.active { border-bottom-color: var(--accent); color: var(--ink); font-weight: 600; }
.run-output, .run-prompt {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}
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
.run-exec-pending { margin: 4px 0 0; font-size: 12px; color: var(--ink-ter); }
.run-exec-note { margin: 6px 0 0; font-size: 11.5px; color: var(--ink-ter); }
.run-memory-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.run-memory-chip {
  display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 9px;
  border: 1px solid rgba(var(--rgb-fea), .24); border-radius: 6px;
  background: var(--accent-soft); color: var(--accent-dark); font-size: 11.5px; font-weight: 500;
}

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
  width: 92vw;
  max-width: 900px;
  max-height: 85vh;
  overflow: hidden;
  border: 1px solid rgb(15 23 42 / 12%);
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 24px 64px -12px rgb(15 23 42 / 24%), 0 6px 20px -4px rgb(15 23 42 / 10%);
}
.run-group-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  padding: 14px 18px;
  overflow: hidden;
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
    height: 92dvh;
    max-height: 92dvh;
    border: 0;
    border-radius: 14px 14px 0 0;
  }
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

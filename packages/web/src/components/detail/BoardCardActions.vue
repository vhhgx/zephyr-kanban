<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, CheckCheck, ChevronDown, ChevronRight, ClipboardCheck, Folder, ScanSearch, Sparkles } from '@lucide/vue'
import type { BoardAction, Card, ColumnKey, Project } from '@zephyr-kanban/core'
import { adapterName } from '../../agent-options.ts'
import { boardAnalysisOptions, loadRuntime } from '../../runtime-cache.ts'
import { useBoardStore } from '../../stores/board.ts'
import ModulePicker from '../board/ModulePicker.vue'
import { canRecheck, workStages } from '../board/presentation.ts'

const props = defineProps<{
  card: Card
  projects: readonly Project[]
  busy: boolean
  canAssign: boolean
  canSetScope: boolean
}>()
const emit = defineEmits<{
  assign: [id: string | null]
  scope: [ids: string[]]
  analyze: [action: BoardAction, adapter?: string]
  move: [stage: ColumnKey]
  open: [id: string]
  retro: []
  archive: []
}>()
const store = useBoardStore()
const id = ref(props.card.projectId ?? '')
watch(
  () => props.card.projectId,
  (next) => {
    id.value = next ?? ''
  },
)
const project = computed(() => props.projects.find((p) => p.id === props.card.projectId))
const editable = computed(
  () =>
    props.canSetScope &&
    (props.card.repoScope?.length ?? 0) <= 1 &&
    ((project.value?.moduleOptions?.length ?? 0) > 1 || !!props.card.repoScope?.length),
)
const moduleId = ref(props.card.repoScope?.[0] ?? '')
watch(
  () => props.card.repoScope?.[0],
  (value) => {
    moduleId.value = value ?? ''
  },
)
const work = computed(() => props.card.mode === 'work')
const standalone = computed(() => !work.value && props.card.projectId === null && props.card.type === 'requirement')
const inTesting = computed(() => standalone.value && props.card.columnKey === 'test')
const goal = computed(() => work.value && props.card.type === 'requirement')
const cards = computed(() => store.board?.cards ?? [])
const recheck = computed(() => canRecheck(props.card, cards.value))
const todos = computed(() =>
  goal.value
    ? cards.value.filter((c) => c.mode === 'work' && c.type === 'task' && c.sourceCardId === props.card.id)
    : [],
)
const completed = computed(() => todos.value.filter((c) => c.columnKey === 'done').length)
const parent = computed(() =>
  work.value && props.card.sourceCardId ? cards.value.find((c) => c.id === props.card.sourceCardId) : null,
)
const checklist = computed(() => [...props.card.body.matchAll(/^\s*[-*]\s+\[ \]\s+(.+)$/gm)].length)
const progress = computed(() => store.analyzing.get(props.card.id))
const disabled = computed(() => props.busy || !!progress.value || !!store.board?.cardActivity[props.card.id]?.queued)
const steps: Partial<Record<ColumnKey, { to: ColumnKey; label: string; back?: ColumnKey }>> = {
  ready: { to: 'dev', label: '开始执行' },
  dev: { to: 'test', label: '提交成果检查' },
  test: { to: 'release', label: '检查通过', back: 'dev' },
  release: { to: 'done', label: '完成交付', back: 'test' },
}
const step = computed(() => steps[props.card.columnKey])
const showAI = computed(() => recheck.value || (goal.value && ['backlog', 'review'].includes(props.card.columnKey)))
const adapter = ref('')
const adapters = ref<string[]>([])
const assistantHint = ref('')
const canAnalyze = computed(
  () =>
    !disabled.value &&
    !!adapter.value &&
    id.value === (props.card.projectId ?? '') &&
    moduleId.value === (props.card.repoScope?.[0] ?? ''),
)
watch(
  showAI,
  async (visible) => {
    if (!visible) return
    assistantHint.value = '正在检查可用助手…'
    try {
      const runtime = await loadRuntime()
      const { types, preferred } = boardAnalysisOptions(runtime)
      adapters.value = types
      if (!types.includes(adapter.value)) adapter.value = preferred
      assistantHint.value = types.length
        ? `默认助手 ${adapterName(runtime.defaultAdapter)} 无法执行只读分析，请为本次操作选择助手。`
        : '暂无可用的只读助手，请检查 CLI 配置'
    } catch {
      assistantHint.value = '无法读取助手配置，请刷新重试'
    }
  },
  { immediate: true },
)
</script>

<template>
  <section v-if="canAssign || work || recheck || editable || inTesting" class="board-actions">
    <div v-if="canAssign" class="project-row">
      <label class="project-field">
        <Folder :size="15" />
        <span>所属项目</span>
        <span class="project-value">
          <select v-model="id" :disabled="disabled" aria-label="更改所属项目"
            :title="id ? projects.find(p => p.id === id)?.name : work ? '未分配' : '分配项目后，可由项目 Agent 开发或审阅'">
            <option value="">未分配</option>
            <option
              v-for="p in projects.filter((p) => p.status === 'active' || p.id === card.projectId)"
              :key="p.id"
              :value="p.id"
            >
              {{ p.name }}
            </option>
          </select>
          <ChevronDown :size="13" />
        </span>
      </label>
      <button
        v-if="id !== (card.projectId ?? '')"
        class="button"
        type="button"
        :disabled="disabled"
        @click="emit('assign', id || null)"
      >
        确认更改
      </button>
      <button
        v-else-if="standalone && !inTesting"
        type="button"
        class="button"
        :disabled="disabled"
        title="在看板外已完成的需求可直接送测，无需分配项目"
        @click="emit('move', 'test')"
      >
        <ClipboardCheck :size="14" /> 提交待测试
      </button>
    </div>
    <div v-if="inTesting" class="controls">
      <strong>等待人工验收</strong>
      <button type="button" class="button" :disabled="disabled" @click="emit('move', 'backlog')">退回需求池</button>
      <button type="button" class="button button-primary" :disabled="disabled" @click="emit('archive')">
        验收后归档
      </button>
    </div>
    <div v-if="editable && id === card.projectId" class="controls">
      <ModulePicker v-model="moduleId" :project="project" :disabled="disabled" />
      <button
        v-if="moduleId !== (card.repoScope?.[0] ?? '')"
        class="button"
        type="button"
        :disabled="disabled"
        @click="emit('scope', moduleId ? [moduleId] : [])"
      >
        确认范围
      </button>
      <button v-else-if="moduleId" class="button" type="button" :disabled="disabled" @click="emit('scope', [])">
        清除范围
      </button>
    </div>
    <div v-if="showAI" class="controls">
      <strong v-if="goal">{{ card.columnKey === 'review' ? '工作文档审阅' : '目标分析' }}</strong>
      <button
        v-if="recheck"
        type="button"
        class="button button-primary"
        :disabled="!canAnalyze"
        @click="emit('analyze', 'recheck', adapter || undefined)"
      >
        <ScanSearch :size="15" /> {{ progress ? '复查中…' : '再次审查此问题' }}
      </button>
      <select v-if="adapters.length" v-model="adapter" :disabled="disabled" aria-label="只读分析助手">
        <option v-if="!adapter" value="" disabled>选择只读助手</option>
        <option v-for="name in adapters" :key="name" :value="name">{{ adapterName(name) }}</option>
      </select>
      <small v-if="!adapter">{{ assistantHint }}</small>
      <small v-if="recheck"
        >只读检查{{
          card.gitBranch ? '分支 ' + card.gitBranch : '当前工作目录'
        }}，含未提交的修改。确认修复后自动进入待测试。</small
      >
    </div>
    <template v-if="work">
      <div v-if="goal && card.columnKey === 'backlog'" class="controls">
        <button
          class="button button-primary"
          type="button"
          :disabled="!canAnalyze"
          @click="emit('analyze', 'draft', adapter || undefined)"
        >
          <Sparkles :size="14" /> {{ progress ? '正在分析…' : 'AI 分析目标' }}
        </button>
        <button class="button" type="button" :disabled="disabled || !card.body.trim()" @click="emit('move', 'review')">
          直接送审
        </button>
        <small>分析后生成工作文档，确认后再拆解待办。</small>
      </div>
      <div v-else-if="goal && card.columnKey === 'review'" class="controls">
        <button
          type="button"
          class="button button-primary"
          :disabled="!canAnalyze"
          @click="emit('analyze', 'split', adapter || undefined)"
        >
          <CheckCheck :size="14" /> {{ progress ? '正在拆解…' : '确认并由 AI 拆解 Todo' }}
        </button>
        <button
          v-if="checklist"
          type="button"
          class="button"
          :disabled="disabled"
          @click="emit('analyze', 'checklist')"
        >
          按 {{ checklist }} 个勾选项拆解
        </button>
        <button type="button" class="button" :disabled="disabled" @click="emit('move', 'backlog')">退回修改</button>
      </div>
      <div v-else-if="step" class="controls">
        <button
          class="button button-primary"
          type="button"
          :disabled="disabled || (step.to === 'test' && goal && (!todos.length || completed < todos.length))"
          @click="emit('move', step.to)"
        >
          {{ step.label }} <ArrowRight :size="13" />
        </button>
        <button v-if="step.back" class="button" type="button" :disabled="disabled" @click="emit('move', step.back)">
          退回{{ workStages[step.back] }}
        </button>
        <small v-if="goal && !todos.length">请先从归档恢复关联 Todo</small>
        <small v-else-if="goal && completed < todos.length">全部待办交付后可检查目标成果</small>
      </div>
      <div v-else-if="card.columnKey === 'done'" class="controls">
        <button type="button" class="button" @click="emit('retro')"><ClipboardCheck :size="14" /> 写复盘</button>
        <button type="button" class="button" :disabled="disabled" @click="emit('move', 'dev')">重新执行</button>
      </div>
      <button v-if="parent" type="button" class="related" @click="emit('open', parent.id)">
        工作目标 · {{ parent.title }} <ChevronRight :size="13" />
      </button>
      <details v-if="todos.length" open>
        <summary>关联 Todo · 已交付 {{ completed }} / {{ todos.length }}</summary>
        <button v-for="todo in todos" :key="todo.id" class="related" type="button" @click="emit('open', todo.id)">
          <span>{{ todo.title }}</span
          ><small>{{ workStages[todo.columnKey] }}</small
          ><ChevronRight :size="13" />
        </button>
      </details>
    </template>
  </section>
</template>

<style scoped>
.board-actions {
  display: grid;
  gap: 9px;
  grid-template-columns: minmax(0, 1fr);
  container-type: inline-size;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--detail-hairline, var(--line));
  font-size: 13px;
}
.project-row,
.project-field,
.project-value {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 6px;
  white-space: nowrap;
}
.project-row { justify-content: space-between; gap: 10px; }
.project-field { font-size: 12px; color: var(--ink-muted); }
.project-field > svg { flex: none; }
.project-value { position: relative; }
.project-value select {
  appearance: none;
  min-width: 0;
  max-width: 180px;
  text-overflow: ellipsis;
  padding: 0 24px 0 8px;
  height: 30px;
  border-color: var(--line);
  background: var(--paper, white);
  font-size: 13px;
  field-sizing: content;
}
.project-value svg { position: absolute; right: 6px; pointer-events: none; }
.project-value select:hover:not(:disabled) { border-color: var(--line-strong); }
.project-row .button {
  flex: none;
  min-height: 30px;
  padding: 5px 10px;
  font-size: 12px;
  color: var(--accent-dark);
  background: var(--accent-soft);
}
.project-row .button:hover:not(:disabled) { box-shadow: inset 0 0 0 1px var(--accent); }
@container (max-width: 310px) {
  .project-field > span:first-of-type { display: none; }
}
.controls,
.related {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.controls strong {
  margin-right: auto;
}
select {
  appearance: auto;
  cursor: pointer;
  padding: 5px 6px;
  max-width: 165px;
  color: var(--ink);
  background: white;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  font-size: 12px;
}
.controls .button {
  padding: 7px 10px;
  min-height: 30px;
  height: auto;
  font-size: 12px;
}
small {
  color: var(--ink-muted);
  font-size: 12px;
  line-height: 1.5;
}
summary {
  padding: 5px 0;
  font-weight: 600;
  cursor: pointer;
}
.related {
  width: 100%;
  flex-wrap: nowrap;
  padding: 7px 0;
  border: 0;
  border-top: 1px solid var(--line);
  background: transparent;
  cursor: pointer;
  color: var(--ink);
  text-align: left;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.related:hover {
  color: var(--accent-dark);
}
.related span {
  flex: 1;
}
.related small {
  flex-shrink: 0;
}
</style>

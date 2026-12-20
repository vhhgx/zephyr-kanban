<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { cardCode } from '../card-code.ts'
import { GitBranch, RefreshCw, Settings2, Check, Plus, Trash2 } from '@lucide/vue'
import type { Card, Config, Criterion, Flow, Part, Preference } from '@zephyr-kanban/core'
import { useBoardStore } from '../stores/board.ts'
import { needsCardAction, phaseNames } from '../collaboration.ts'
import { request } from '../api/client.ts'
import { uuid } from '../uuid.ts'
import BaseDialog from './BaseDialog.vue'
import CollaborationSettings from './collaboration/CollaborationSettings.vue'
import CollaborationPrompts from './collaboration/CollaborationPrompts.vue'
import './collaboration/editor.css'

type Item = Card & { dependencies: string[]; criteria: Criterion[] }
interface Data {
  config: Config
  overrides: Partial<Config>
  cards: Item[]
  states: Record<string, Flow>
  timings?: Record<string, { roundMs: number; totalMs: number; remainingMs: number; mode: 'round'|'cumulative' }>
  slots: { path: string; state: string; branch: string; card_id: string }[]
  preferences: Preference[]
  templates: string[]
  environment: unknown
  profile: unknown
  measurements: unknown
  adapters: { type: string; level: string }[]
}
const props = defineProps<{ initial: { project: string; id?: string; settings?: boolean } }>()
defineEmits<{ close: []; openCard: [card: Card] }>()
const board = useBoardStore()
const project = ref(props.initial.project)
const id = ref(props.initial.id ?? '')
const data = ref<Data>()
const timing = computed(() => data.value?.timings?.[id.value])
function duration(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒'
}
const busy = ref(false)
const error = ref('')
const notice = ref('')
const tab = ref(props.initial.settings ? '协同设置' : '任务')
const tabs = ['任务', '协同设置', '提示词', '画像与偏好']
const scope = ref('项目')
const filter = ref('')
const selected = ref<string[]>([])
const anchor = ref('')
const multi = ref(false)
const action = ref('')
const parts = ref<Part[]>([])
const upstream = ref<string[]>([])
const artifacts = ref<{ kind: string; payload: unknown; id: number }[]>([])
const config = ref<Config>()
const original = ref('')
const loadedQuery = ref('')
const preferences = ref<Preference[]>([])
const prompts = ref<InstanceType<typeof CollaborationPrompts>>()
const dirty = computed(() => tab.value === '协同设置' && !!config.value && JSON.stringify(config.value) !== original.value)
const editing = computed(() => ['协同设置', '提示词'].includes(tab.value))
const locked = computed(() => busy.value || !!prompts.value?.saving)
function canLeave() {
  return (!dirty.value && !prompts.value?.dirty) || window.confirm('离开后将丢弃未保存的修改，继续吗？')
}
function switchProject(event: Event) {
  const field = event.target as HTMLSelectElement
  if (canLeave()) project.value = field.value
  else field.value = project.value
}
function switchTab(next: string) {
  if (tab.value !== next && canLeave()) tab.value = next
}
function refreshView() {
  if (!canLeave()) return
  if (prompts.value) void prompts.value.reload()
  refresh()
}
const cards = computed(() => data.value?.cards ?? [])
const current = computed(() => cards.value.find((c) => c.id === id.value))
const state = computed(() => data.value?.states[id.value])
const visible = computed(() =>
  cards.value.filter((c) => ('#' + c.cardNumber + ' ' + c.title).toLowerCase().includes(filter.value.toLowerCase())),
)
const picked = computed(() => cards.value.filter((c) => selected.value.includes(c.id)))
const candidates = computed(() => cards.value.filter((c) => c.id !== id.value && c.type !== 'feature'))
const prefix = '/api/v1/collaboration'
const query = computed(() =>
  scope.value === '全局'
    ? ''
    : '?project=' +
      encodeURIComponent(project.value) +
      (scope.value === '卡片' ? '&card=' + encodeURIComponent(id.value) : ''),
)
const stringify = (value: unknown) => JSON.stringify(value, null, 2)
const submit = <T,>(path: string, body: unknown, method = 'POST') =>
  request<T>(path, { method, body: JSON.stringify(body) })
async function guard(callback: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await callback()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '请求失败'
  } finally {
    busy.value = false
  }
}
function focus(card: Item) {
  id.value = card.id
  action.value = ''
  upstream.value = [...card.dependencies]
  artifacts.value = []
}
async function reload() {
  const info = await request<Data>(prefix + '?project=' + encodeURIComponent(project.value))
  data.value = info
  const target = current.value ?? cards.value[0]
  if (target) focus(target)
  if (!target) {
    id.value = ''
    if (scope.value === '卡片') scope.value = '项目'
  }
  selected.value = []
  multi.value = false
  const cfg = scope.value === '项目' ? info : await request<Data>(prefix + query.value)
  config.value = cfg.config
  original.value = JSON.stringify(cfg.config)
  loadedQuery.value = query.value
  preferences.value = info.preferences
}
function refresh() {
  void guard(reload)
}
onMounted(refresh)
watch(project, () => {
  scope.value = '项目'
  id.value = ''
  refresh()
})
watch(scope, refresh)
watch(tab, () => {
  multi.value = false
  if (tab.value === '任务' && !current.value && cards.value[0]) focus(cards.value[0])
  selected.value = []
  action.value = ''
  error.value = notice.value = ''
  if (tab.value === '协同设置') refresh()
})
function toggle(card: Item, event: MouseEvent) {
  if (event.shiftKey && anchor.value) {
    const a = visible.value.findIndex((c) => c.id === anchor.value)
    const b = visible.value.indexOf(card)
    if (a >= 0)
      selected.value = visible.value
        .slice(Math.min(a, b), Math.max(a, b) + 1)
        .filter((c) => c.type === 'task')
        .map((c) => c.id)
  } else if ((multi.value || event.ctrlKey || event.metaKey) && card.type === 'task') {
    selected.value = selected.value.includes(card.id)
      ? selected.value.filter((x) => x !== card.id)
      : [...selected.value, card.id]
  } else {
    focus(card)
    selected.value = []
  }
  anchor.value = card.id
}
async function done(message: string) {
  await reload()
  await board.refresh()
  notice.value = message
}
function control(kind: 'retry' | 'cancel') {
  void guard(async () => {
    await submit(prefix + '/' + kind, { ids: [id.value] })
    await done('已提交操作')
  })
}
function addPart() {
  parts.value.push({ title: '', body: '', criteria: [], files: [], reason: '手动拆分', noAutomation: true })
}
function split() {
  parts.value = []
  addPart()
  addPart()
  parts.value[0]!.criteria = current.value!.criteria.map((x) => ({ ...x, inheritedFrom: x.id }))
  action.value = 'split'
}
function suggest() {
  void guard(async () => {
    const result = await submit<{ parts: Part[] }>('/api/v1/cards/' + id.value + '/suggest-split', {})
    parts.value = result.parts
    action.value = 'split'
  })
}
function saveSplit() {
  void guard(async () => {
    const c = current.value!
    const body = parts.value.map((p, i) => ({
      ...p,
      criteria: p.criteria.map((x, j) => ({ ...x, id: 'AC-' + (j + 1) })),
      key: p.key ?? String(i + 1),
    }))
    await submit('/api/v1/cards/' + id.value + (c.type === 'feature' ? '/tasks' : '/split'), {
      parts: body,
      requestId: uuid(),
      expectedUpdatedAt: c.updatedAt,
    })
    await done('已创建任务卡')
  })
}
function merge() {
  void guard(async () => {
    await submit('/api/v1/cards/merge', {
      requestId: uuid(),
      primaryId: id.value,
      cardIds: selected.value,
      expectedUpdatedAt: Object.fromEntries(picked.value.map((c) => [c.id, c.updatedAt])),
    })
    multi.value = false
    await done('已合并，原卡可在归档中恢复')
  })
}
function saveDependencies() {
  void guard(async () => {
    await submit(
      '/api/v1/cards/' + id.value + '/dependencies',
      { requestId: uuid(), dependencies: upstream.value, expectedUpdatedAt: current.value!.updatedAt },
      'PUT',
    )
    await done('依赖已更新')
  })
}
function change(kind: string, body: unknown = {}, method = 'POST') {
  void guard(async () => {
    await submit(prefix + kind, body, method)
    await done('已更新')
  })
}
function saveSettings() {
  void guard(async () => {
    const cfg = config.value!
    const prior = JSON.parse(original.value) as Config
    const overrides = (await request<Data>(prefix + query.value)).overrides
    const changed = Object.fromEntries(
      (Object.keys(cfg) as (keyof Config)[])
        .filter((k) => JSON.stringify(cfg[k]) !== JSON.stringify(prior[k]))
        .map((k) => [k, cfg[k]]),
    )
    await submit(prefix + '/config' + query.value, { ...overrides, ...changed }, 'PUT')
    await done('设置已保存')
  })
}
function resetSettings() {
  if (window.confirm(scope.value === '全局' ? '恢复全局默认设置？' : '清除当前范围的设置并恢复继承？'))
    change('/config' + query.value, {}, 'PUT')
}
function cleanSlot(path?: string) {
  if (!canLeave()) return
  change('/projects/' + project.value + '/clean', path ? { path, rebuild: true } : {})
}
function lines(event: Event) {
  return (event.target as HTMLInputElement).value
    .split(/[\n,，]/)
    .map((x) => x.trim())
    .filter(Boolean)
}
function history() {
  void guard(async () => {
    artifacts.value = (
      await request<{ artifacts: typeof artifacts.value }>('/api/v1/cards/' + id.value + '/artifacts')
    ).artifacts
    action.value = 'history'
  })
}
function checkout() {
  void guard(async () => {
    notice.value = (await submit<{ path: string }>(prefix + '/cards/' + id.value + '/preview', {})).path
  })
}
function stop() {
  void guard(async () => {
    await submit('/api/v1/run-groups/' + state.value?.group + '/stop', {})
    await done('已请求停止')
  })
}
function toggleSelection() {
  multi.value = !multi.value
  selected.value = []
}
function configureCard() {
  tab.value = '协同设置'
  scope.value = '卡片'
}
function previewMerge() {
  id.value = selected.value[0]!
  action.value = 'merge'
}
function clearSelection() {
  selected.value = []
  action.value = ''
}
function showTaskMenu(card: Item) {
  focus(card)
  action.value = 'deps'
}
function newCriterion(part: Part) {
  part.criteria.push({
    id: 'AC-' + (part.criteria.length + 1),
    check: '',
    expect: '符合描述',
    type: 'manual',
    executable: false,
  })
}
</script>

<template>
  <BaseDialog title="多 Agent 协同" content-class="collab-dialog" :can-close="canLeave" @close="$emit('close')">
    <template #header-icon><GitBranch :size="19" /></template>
    <template #header-extra>
      <select :value="project" aria-label="项目" class="collab-project" :disabled="locked" @change="switchProject">
        <option v-for="p in board.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <button type="button" class="icon-button" aria-label="刷新协同状态" :disabled="locked" @click="refreshView">
        <RefreshCw :size="15" />
      </button>
    </template>
    <nav class="collab-nav">
      <button v-for="t in tabs" :key="t" :class="{ chosen: t === tab }" :disabled="locked" @click="switchTab(t)">
        {{ t }}
      </button>
    </nav>
    <p v-if="error" class="collab-alert" role="alert">{{ error }}</p>
    <p v-if="!editing && (notice || busy)" class="collab-alert success" role="status">{{ busy ? '处理中…' : notice }}</p>
    <section
      v-if="data && config"
      :class="editing ? 'cc-editor' : ['collab-content', { 'collab-tasks': tab === '任务' }]"
    >
      <template v-if="tab === '任务'">
        <div class="collab-actions">
          <input v-model="filter" placeholder="按卡号或标题筛选" aria-label="筛选任务" />
          <button
            :class="{ chosen: multi }"
            @click="toggleSelection"
          >
            {{ multi ? '退出多选' : '选择模式' }}
          </button>
        </div>
        <div class="collab-columns">
          <aside>
            <button
              v-for="c in visible"
              :key="c.id"
              class="collab-row"
              :class="{ chosen: c.id === id || selected.includes(c.id), child: c.parentCardId }"
              @click="toggle(c, $event)"
              @contextmenu.prevent="showTaskMenu(c)"
            >
              <span class="task-meta">
                <span v-if="multi && c.type === 'task'">{{ selected.includes(c.id) ? '☑' : '☐' }}</span>
                <small>{{ cardCode(c) }}</small>
                <b v-if="data.states[c.id]" class="flow-phase" :data-phase="data.states[c.id]!.phase">{{ phaseNames[data.states[c.id]!.phase] }}</b>
              </span>
              <span class="task-title">{{ c.title }}</span>
            </button>
            <p v-if="!visible.length">没有匹配的任务</p>
          </aside>
          <article v-if="current" :key="current.id">
            <small
              >{{ cardCode(current) }} ·
              {{ current.type === 'feature' ? '功能卡' : current.type === 'bug' ? '缺陷卡' : '任务卡' }}</small
            >
            <h3>{{ current.title }}</h3>
            <p v-if="state">
              <b class="flow-phase" :data-phase="state.phase">{{ phaseNames[state.phase] }}</b>
              <span v-if="!needsCardAction(state.phase) && state.note !== phaseNames[state.phase]"> {{ state.note }}</span>
            </p>
            <div v-if="timing?.totalMs" class="task-budget" aria-label="执行用时">
              <span>本轮 {{ duration(timing.roundMs) }}</span>
              <span>累计 {{ duration(timing.totalMs) }}</span>
              <span>{{ timing.mode === 'round' ? '本轮' : '累计' }}剩余 {{ duration(timing.remainingMs) }}</span>
            </div>
            <div v-if="state?.manualChecks && ['verified','in_acceptance'].includes(state.phase)" class="box">
              暂无自动验收命令，请在验收前手动检查交付内容。
            </div>
            <div v-if="state?.suggestion" class="box">
              <p>{{ state.suggestion.adapter }} · {{ state.suggestion.rule }}</p>
              <button @click="change('/cards/' + id + '/confirm-rule')">确认并保存环境规则</button>
            </div>
            <div class="collab-actions">
              <button @click="$emit('openCard', current)">打开卡片</button>
              <button v-if="state && ['blocked', 'cancelled'].includes(state.phase)" @click="control('retry')">
                重试
              </button>
              <button v-if="state && ['running', 'analyzing'].includes(state.phase)" @click="stop">停止</button>
              <button
                v-if="state && ['blocked', 'waiting', 'awaiting_answer', 'awaiting_approval'].includes(state.phase)"
                @click="control('cancel')"
              >
                取消本卡
              </button>
              <button v-if="state?.phase === 'in_acceptance' && state.branch" @click="checkout">创建验收检出</button>
              <button v-if="current.type === 'task'" @click="split">手动拆分</button>
              <button v-if="current.type !== 'bug'" @click="suggest">AI 拆分建议</button>
              <button v-if="current.type !== 'feature'" @click="action = 'deps'">编辑依赖</button>
              <button @click="history">执行产物</button>
              <button
                @click="configureCard"
              >
                <Settings2 :size="14" />卡片设置
              </button>
            </div>
            <template v-if="action === 'deps'">
              <h4>依赖任务</h4>
              <label v-for="c in candidates" :key="c.id" class="collab-check"
                ><input v-model="upstream" type="checkbox" :value="c.id" />#{{ c.cardNumber }} {{ c.title }}</label
              >
              <button class="primary" @click="saveDependencies">保存依赖</button>
            </template>
            <template v-else-if="action === 'split'">
              <div v-for="(part, i) in parts" :key="i" class="collab-stack box">
                <div class="collab-actions">
                  <strong>任务 {{ i + 1 }}</strong
                  ><button aria-label="移除任务" @click="parts.splice(i, 1)"><Trash2 :size="14" /></button>
                </div>
                <input v-model="part.title" placeholder="任务标题" aria-label="任务标题" />
                <textarea v-model="part.body" placeholder="任务内容" aria-label="任务内容" />
                <template v-if="current.type === 'feature'">
                  <input v-model="part.reason" placeholder="拆分理由" aria-label="拆分理由" />
                  <input
                    :value="part.files?.join(',')"
                    placeholder="预计文件，逗号分隔"
                    aria-label="预计文件"
                    @change="part.files = lines($event)"
                  />
                  <label class="collab-check"
                    ><input v-model="part.noAutomation" type="checkbox" />项目没有自动化测试</label
                  >
                </template>
                <strong>验收项</strong>
                <label v-if="current.type === 'task'" v-for="ac in current.criteria" :key="ac.id" class="collab-check">
                  <input
                    type="checkbox"
                    :checked="part.criteria.some((x) => x.inheritedFrom === ac.id)"
                    @change="
                      part.criteria = part.criteria.some((x) => x.inheritedFrom === ac.id)
                        ? part.criteria.filter((x) => x.inheritedFrom !== ac.id)
                        : [...part.criteria, { ...ac, inheritedFrom: ac.id }]
                    "
                  />{{ ac.check }}
                </label>
                <div v-for="(x, j) in part.criteria" :key="j" class="collab-actions">
                  <select v-model="x.type" aria-label="验收类型">
                    <option v-for="type in ['manual', 'command', 'ui', 'api','equivalence','metric','permission']" :key="type">{{ type }}</option>
                  </select>
                  <input v-model="x.check" aria-label="检查内容" placeholder="检查内容或脚本名" /><input
                    v-model="x.expect"
                    aria-label="期望结果"
                    placeholder="期望结果"
                  />
                  <button aria-label="移除验收项" @click="part.criteria.splice(j, 1)">×</button>
                </div>
                <button @click="newCriterion(part)">添加验收项</button>
              </div>
              <div class="collab-actions">
                <button @click="addPart"><Plus :size="14" />增加任务</button
                ><button class="primary" @click="saveSplit">确认拆分</button>
              </div>
            </template>
            <template v-else-if="action === 'merge'">
              <h4>合并预览</h4>
              <label
                >主卡<select v-model="id">
                  <option v-for="c in picked" :key="c.id" :value="c.id">{{ c.title }}</option>
                </select></label
              >
              <section v-for="c in picked" :key="c.id" class="box">
                <b>#{{ c.cardNumber }} {{ c.title }}</b>
                <p>{{ c.body }}</p>
                <small>{{ c.acceptanceCriteria }}</small>
              </section>
              <p>
                合并后保留外部依赖
                {{
                  cards
                    .filter((c) => !selected.includes(c.id) && picked.some((x) => x.dependencies.includes(c.id)))
                    .map((c) => '#' + c.cardNumber)
                    .join('、') || '无'
                }}
              </p>
              <button class="primary" @click="merge">确认合并并归档其余卡片</button>
            </template>
            <template v-else-if="action === 'history'">
              <p v-if="!artifacts.length">暂无执行产物</p>
              <details v-for="a in artifacts" :key="a.id">
                <summary>{{ a.kind }} · {{ a.id }}</summary>
                <pre>{{ stringify(a.payload) }}</pre>
              </details>
            </template>
            <template v-else>
              <p>{{ current.body }}</p>
              <h4>验收标准</h4>
              <p v-for="x in current.criteria" :key="x.id">{{ x.check }} · {{ x.expect }}</p>
              <button
                v-for="c in cards.filter((c) => current?.dependencies.includes(c.id))"
                :key="c.id"
                @click="focus(c)"
              >
                依赖 #{{ c.cardNumber }}
              </button>
            </template>
          </article>
        </div>
        <div v-if="selected.length" class="collab-actions footer">
          已选 {{ selected.length }} 张<button
            :disabled="selected.length < 2"
            @click="previewMerge"
          >
            合并预览</button
          ><button
            @click="clearSelection"
          >
            清空选择
          </button>
        </div>
      </template>
      <CollaborationSettings
        v-else-if="tab === '协同设置'"
        v-model="config"
        :scope="scope"
        :card="current"
        :adapters="data.adapters"
        :slots="data.slots"
        :cards="cards"
        :busy="busy || loadedQuery !== query"
        :dirty="dirty"
        :notice="notice"
        :can-leave="canLeave"
        @scope="scope = $event"
        @save="saveSettings"
        @reset="resetSettings"
        @clean="cleanSlot"
      />
      <CollaborationPrompts
        v-else-if="tab === '提示词'"
        ref="prompts"
        :key="project"
        :project="project"
        :cards="cards.filter(c => c.projectId === project)"
        :templates="data.templates"
        :initial-id="id"
      />
      <template v-else>
        <div class="collab-actions">
          <h4>项目和 CLI 环境</h4>
          <button @click="change('/projects/' + project + '/probe')">重新评估</button>
        </div>
        <details v-if="data.profile">
          <summary>项目画像</summary>
          <pre
            >{{ stringify(data.profile) }}
{{ stringify(data.measurements) }}</pre>
        </details>
        <details>
          <summary>适配器能力与环境</summary>
          <pre>{{ stringify(data.environment ?? data.adapters) }}</pre>
        </details>
        <h4>全局偏好</h4>
        <div v-for="(p, i) in preferences" :key="i" class="box collab-stack">
          <div class="collab-actions">
            <input v-model="p.title" aria-label="偏好标题" placeholder="主题" />
            <select v-model="p.level" aria-label="级别">
              <option value="hard">必须遵守</option>
              <option value="soft">偏好</option>
            </select>
            <button aria-label="删除偏好" @click="preferences.splice(i, 1)"><Trash2 :size="15" /></button>
          </div>
          <input
            :value="p.tags.join(',')"
            aria-label="适用角色"
            placeholder="适用角色，如 frontend,review"
            @change="p.tags = lines($event)"
          />
          <input
            :value="p.stack.join(',')"
            aria-label="适用技术栈"
            placeholder="依赖名称，如 vue"
            @change="p.stack = lines($event)"
          />
          <textarea v-model="p.content" aria-label="偏好内容" placeholder="输入规则" />
        </div>
        <div class="collab-actions">
          <button @click="preferences.push({ title: '', content: '', level: 'soft', tags: [], stack: [] })">
            新增偏好</button
          ><button class="primary" @click="change('/preferences', { preferences }, 'PUT')">确认并保存</button>
        </div>
      </template>
    </section>
  </BaseDialog>
</template>

<style>
.collab-dialog .task-budget { display:flex; flex-wrap:wrap; gap:5px 16px; font-size:12px; color:var(--ink-muted); font-variant-numeric:tabular-nums }
.dialog-content.collab-dialog {
  display: flex;
  flex-direction: column;
  width: min(960px, calc(100vw - 24px));
  max-height: calc(100dvh - 30px);
  overflow: hidden;
  min-width: 0;
  color: var(--ink);
  font-size: 13px;
}
.collab-dialog .dialog-header {
  flex-wrap: wrap;
  gap: 10px;
}
.collab-dialog .dialog-header > div {
  flex: 1;
}

.collab-nav,
.collab-actions,
.collab-check {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.collab-nav {
  padding: 0 18px;
  border-bottom: 1px solid var(--line-strong);
  gap: 4px;
}
.collab-nav button,
.collab-content button,
.collab-dialog .collab-project,
.collab-content :is(select, input:not([type='checkbox']), textarea) {
  font: inherit;
  color: inherit;
  background: var(--paper);
  border: 1px solid var(--line-strong);
  border-radius: 7px;
  padding: 7px 10px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}
.collab-nav button,
.collab-content button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
  min-height: 32px;
}
.collab-nav button {
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  padding: 10px;
  background: none;
}
.collab-nav button.chosen {
  color: #076345;
  border-color: var(--accent);
  font-weight: 650;
}
.collab-content button:hover,
.collab-nav button:hover,
.collab-content button.chosen {
  background: var(--accent-soft);
  color: #076345;
}
.collab-content button.primary {
  background: #08704f;
  color: white;
  border-color: transparent;
}
.collab-content button:disabled {
  cursor: default;
  opacity: 0.52;
}
.collab-alert {
  margin: 8px 20px 0;
  color: #a63823;
  overflow-wrap: anywhere;
}
.collab-alert.success,
.collab-content b:not(.flow-phase) {
  color: #076345;
}
.collab-content {
  overflow: auto;
  min-height: 0;
  min-width: 0;
  padding: 16px 20px 20px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.collab-content :is(h3, h4, p) {
  margin: 10px 0;
}
.collab-content :is(h3, h4) {
  font-size: 15px;
}
.collab-content h4 {
  margin-top: 18px;
}
.collab-content :is(small, p) {
  color: var(--ink-muted);
  white-space: pre-line;
}
.collab-content pre {
  background: var(--accent-soft);
  white-space: pre-wrap;
  padding: 12px;
  font-size: 12px;
  max-height: 300px;
  overflow: auto;
}
.collab-content summary {
  cursor: pointer;
  padding: 10px 0;
}
.collab-content label:not(.collab-check),
.collab-stack {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.collab-content textarea {
  width: 100%;
  min-height: 70px;
  resize: vertical;
}
.collab-actions {
  margin: 8px 0;
}
.collab-dialog:has(.collab-tasks) {
  height: calc(100dvh - 40px);
}
.collab-tasks {
  flex: 1;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  overflow: hidden;
}
.collab-columns {
  display: grid;
  grid-template-columns: minmax(210px, 32%) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 20px;
  padding-top: 6px;
}
.collab-columns > :is(aside, article) {
  min-height: 0;
  min-width: 0;
  overflow: auto;
  overscroll-behavior: contain;
}
.collab-columns aside {
  padding-right: 8px;
  border-right: 1px solid var(--line-strong);
}
.collab-columns button.collab-row {
  width: 100%;
  text-align: left;
  justify-content: start;
  flex-wrap: wrap;
  border: 0;
  background: transparent;
  margin-bottom: 3px;
  padding: 10px;
}
.collab-columns button.collab-row.child {
  padding-left: 16px;
}
.collab-columns button.collab-row:is(.chosen, :hover) {
  background: var(--accent-soft);
}
.collab-row .task-meta {
  width: 100%; min-width: 0;
  display: flex; align-items: center; gap: 8px;
}
.collab-columns .task-meta small { font: 11px var(--font-mono); color: #64748b; }
.collab-columns .task-title { font-size: 13px; font-weight: 500; line-height: 1.5; }
.collab-columns button.collab-row.chosen { box-shadow: inset 3px 0 var(--accent); color: var(--ink); }
.collab-columns button.collab-row { row-gap: 6px; }
.collab-row b {
  font-size: 11px;
  margin-left: auto;
}
.collab-content .box {
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  padding: 12px;
  margin: 10px 0;
}
.collab-content .footer {
  margin-bottom: 0;
  padding-top: 10px;
  border-top: 1px solid var(--line-strong);
}
@media (max-width: 650px) {
  .collab-columns {
    grid-template-columns: 100%;
    grid-template-rows: min(20dvh, 40%) minmax(0, 1fr);
    gap: 12px;
  }
  .collab-columns aside {
    border: 0;
    border-bottom: 1px solid var(--line-strong);
  }
  .collab-nav {
    padding: 0 8px;
  }
  .collab-nav button {
    padding: 8px 5px;
    font-size: 12px;
  }
  .collab-content {
    padding: 10px 12px;
  }
  .collab-content button {
    min-height: 38px;
  }
}
</style>

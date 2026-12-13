<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { GitBranch, RefreshCw, Settings2, Check, Plus, Trash2 } from '@lucide/vue'
import type { Card, Config, Criterion, Flow, Part, Preference, Step } from '@zephyr-kanban/core'
import { useBoardStore } from '../stores/board.ts'
import { phaseNames } from '../collaboration.ts'
import { request } from '../api/client.ts'
import { uuid } from '../uuid.ts'
import BaseDialog from './BaseDialog.vue'

type Item = Card & { dependencies: string[]; criteria: Criterion[] }
interface Data {
  config: Config
  overrides: Partial<Config>
  cards: Item[]
  states: Record<string, Flow>
  slots: { path: string; state: string; branch: string; card_id: string }[]
  preferences: Preference[]
  templates: string[]
  environment: unknown
  profile: unknown
  measurements: unknown
  adapters: { type: string; level: string }[]
}
interface Version {
  version: number
  body: string
  hash: string
}
const props = defineProps<{ initial: { project: string; id?: string; settings?: boolean } }>()
defineEmits<{ close: [] }>()
const board = useBoardStore()
const project = ref(props.initial.project)
const id = ref(props.initial.id ?? '')
const data = ref<Data>()
const busy = ref(false)
const error = ref('')
const notice = ref('')
const tab = ref(props.initial.settings ? '协同设置' : '任务')
const tabs = ['任务', '计划审批', '协同设置', '提示词', '画像与偏好']
const scope = ref('项目')
const filter = ref('')
const selected = ref<string[]>([])
const anchor = ref('')
const multi = ref(false)
const action = ref('')
const parts = ref<Part[]>([])
const upstream = ref<string[]>([])
const text = ref('')
const steps = ref<Step[]>([])
const artifacts = ref<{ kind: string; payload: unknown; id: number }[]>([])
const config = ref<Config>()
const original = ref('')
const preferences = ref<Preference[]>([])
const template = ref('solo.execute')
const policy = ref('')
const previous = ref<Version[]>([])
const preview = ref('')
const cards = computed(() => data.value?.cards ?? [])
const current = computed(() => cards.value.find((c) => c.id === id.value))
const state = computed(() => data.value?.states[id.value])
const visible = computed(() =>
  cards.value.filter((c) => ('#' + c.cardNumber + ' ' + c.title).toLowerCase().includes(filter.value.toLowerCase())),
)
const approvals = computed(() =>
  cards.value
    .filter((c) => data.value?.states[c.id]?.phase === 'awaiting_approval')
    .sort((a, b) => String(data.value?.states[a.id]?.note).localeCompare(String(data.value?.states[b.id]?.note))),
)
const approvalGroups = computed(() => {
  const groups = new Map<string, Item[]>()
  for (const c of approvals.value) {
    const reason = data.value?.states[c.id]?.note || '计划待审批'
    groups.set(reason, [...(groups.get(reason) ?? []), c])
  }
  return [...groups]
})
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
  text.value = ''
  steps.value = JSON.parse(JSON.stringify(state.value?.plan?.steps ?? []))
  upstream.value = [...card.dependencies]
  artifacts.value = []
  preview.value = ''
}
async function loadTemplate() {
  const result = await request<{ current: Version; versions: Version[] }>(
    prefix + '/templates/' + template.value + query.value,
  )
  policy.value = result.current.body
  previous.value = result.versions
  preview.value = ''
}
async function reload() {
  const info = await request<Data>(prefix + '?project=' + encodeURIComponent(project.value))
  data.value = info
  const target = current.value ?? approvals.value[0] ?? cards.value[0]
  if (target) focus(target)
  if (!target) id.value = ''
  selected.value = []
  const cfg = scope.value === '项目' ? info : await request<Data>(prefix + query.value)
  config.value = cfg.config
  original.value = JSON.stringify(cfg.config)
  preferences.value = info.preferences
  if (tab.value === '提示词') await loadTemplate()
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
watch([scope, template], refresh)
watch(tab, () => {
  selected.value = []
  action.value = ''
  if (tab.value === '提示词' && scope.value === '卡片') scope.value = '项目'
  if (tab.value === '提示词' || tab.value === '协同设置') refresh()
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
function control(kind: string, ids = [id.value]) {
  void guard(async () => {
    await submit(prefix + '/' + kind, {
      ids,
      text: text.value,
      ...(kind === 'approve' &&
      ids.length === 1 &&
      steps.value.length &&
      ids[0] === id.value &&
      stringify(steps.value) !== stringify(state.value?.plan?.steps)
        ? { steps: steps.value }
        : {}),
    })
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
const thresholds = {
  reassessMerges: '重新评估间隔（合并数）',
  reassessPercent: '重新评估阈值（行数变化 %）',
  maxFiles: '单卡文件上限',
  soloFiles: 'Solo 文件阈值',
  maxModules: '跨模块阈值',
  timeoutMinutes: '整卡时限（分钟）',
  commandSeconds: '命令时限（秒）',
  answerMinutes: '回答时限（分钟）',
  maxRework: '返工轮次',
  maxRepairs: '合并修复上限',
  poolSize: '常驻槽位',
  maxSize: '并行上限',
  previewMinutes: '验收检出时限（分钟）',
  sampleSize: '推荐样本下限',
  budgetBytes: '偏好字节上限',
}
const roles: Record<string, string> = {
  split: '拆分者',
  lead: '主 Agent',
  backend: '后端',
  frontend: '前端',
  docs: '文档',
  test: '测试',
}
function setRole(role: string, value: string) {
  if (!config.value) return
  if (!value) delete config.value.roles[role]
  else config.value.roles[role] = { adapter: value }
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
function showPreview() {
  void guard(async () => {
    preview.value = (
      await submit<{ prompt: string }>(prefix + '/templates/' + template.value + '/preview', { cardId: id.value })
    ).prompt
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
function showPlan(card: Item) {
  tab.value = '任务'
  focus(card)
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
  <BaseDialog title="多 Agent 协同" content-class="collab-dialog" @close="$emit('close')">
    <template #header-icon><GitBranch :size="19" /></template>
    <template #header-extra>
      <select v-model="project" aria-label="项目" class="collab-project">
        <option v-for="p in board.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <button type="button" class="icon-button" aria-label="刷新协同状态" :disabled="busy" @click="refresh">
        <RefreshCw :size="15" />
      </button>
    </template>
    <nav class="collab-nav">
      <button v-for="t in tabs" :key="t" :class="{ chosen: t === tab }" @click="tab = t">
        {{ t }}<span v-if="t === '计划审批' && approvals.length"> {{ approvals.length }}</span>
      </button>
    </nav>
    <p v-if="error" class="collab-alert" role="alert">{{ error }}</p>
    <p v-if="notice || busy" class="collab-alert success" role="status">{{ busy ? '处理中…' : notice }}</p>
    <section v-if="data && config" class="collab-content">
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
              <span v-if="multi && c.type === 'task'">{{ selected.includes(c.id) ? '☑' : '☐' }}</span><small
                >#{{ c.cardNumber }}</small
              >
              {{ c.title }}
              <b v-if="data.states[c.id]">{{ phaseNames[data.states[c.id]!.phase] }}</b>
            </button>
            <p v-if="!visible.length">没有匹配的任务</p>
          </aside>
          <article v-if="current">
            <small
              >#{{ current.cardNumber }} ·
              {{ current.type === 'feature' ? '功能卡' : current.type === 'bug' ? '缺陷卡' : '任务卡' }}</small
            >
            <h3>{{ current.title }}</h3>
            <p v-if="state">
              <b>{{ phaseNames[state.phase] }}</b> {{ state.note === phaseNames[state.phase] ? '' : state.note }}
            </p>
            <div v-if="state?.phase === 'awaiting_approval'" class="collab-stack">
              <small
                >{{ state.inPlace || !state.branch ? '项目目录串行执行' : '独立工作区' }} · {{ state.branch || '无 Git 分支' }}</small
              >
              <div v-for="step in steps" :key="step.key" class="collab-stack">
                {{ step.key }} · {{ step.role }} · {{ step.adapter }} {{ step.model }} ·
                {{ step.parallel ? '并行' : '串行' }}
                <small
                  >依赖 {{ step.dependsOn.join('、') || '无' }} · {{ step.scope.join('、') || '自动识别范围' }}</small
                >
                <label>步骤说明<textarea v-model="step.instruction" /></label>
                <label
                  >文件范围（每行一项）<textarea :value="step.scope.join('\n')" @change="step.scope = lines($event)" />
                </label>
                <label v-if="steps.length > 1"
                  >依赖步骤（每行一个编号）<textarea
                    :value="step.dependsOn.join('\n')"
                    @change="step.dependsOn = lines($event)"
                  />
                </label>
                <label v-if="steps.length > 1" class="collab-check"
                  ><input type="checkbox" v-model="step.parallel" />允许并行</label
                >
              </div>
              <input v-model="text" placeholder="驳回意见" aria-label="驳回意见" />
              <div class="collab-actions">
                <button class="primary" @click="control('approve')">批准计划</button
                ><button @click="control('solo')">改为 Solo</button><button @click="control('reject')">驳回</button>
              </div>
            </div>
            <div v-if="state?.suggestion" class="box">
              <p>{{ state.suggestion.adapter }} · {{ state.suggestion.rule }}</p>
              <button @click="change('/cards/' + id + '/confirm-rule')">确认并保存环境规则</button>
            </div>
            <div v-if="state?.phase === 'awaiting_answer'" class="collab-stack">
              <textarea v-model="text" aria-label="回答" placeholder="输入回答" /><button @click="control('answer')">
                提交并继续
              </button>
            </div>
            <div class="collab-actions">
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
      <template v-else-if="tab === '计划审批'">
        <p v-if="!approvals.length">当前项目没有待审批的计划。</p>
        <section v-for="[reason, group] in approvalGroups" :key="reason">
          <h4>{{ reason }}</h4>
          <div v-for="c in group" :key="c.id" class="collab-actions box">
            <label class="collab-check"
              ><input v-model="selected" type="checkbox" :value="c.id" /> #{{ c.cardNumber }} {{ c.title }}</label
            >
            <small>{{ data.states[c.id]?.plan?.mode }} · {{ data.states[c.id]?.branch || '项目目录' }}</small>
            <button
              @click="showPlan(c)"
            >
              查看计划
            </button>
          </div>
        </section>
        <button
          v-if="approvals.length"
          class="primary"
          :disabled="!selected.length"
          @click="control('approve', selected)"
        >
          批准选中计划（{{ selected.length }}）
        </button>
      </template>
      <template v-else-if="tab === '协同设置'">
        <div class="collab-actions">
          <label
            >设置范围<select v-model="scope">
              <option>全局</option>
              <option>项目</option>
              <option v-if="current" value="卡片">当前卡片 #{{ current.cardNumber }}</option>
            </select></label
          >
          <button class="primary" @click="saveSettings"><Check :size="14" />保存设置</button>
          <button @click="change('/config' + query, {}, 'PUT')">恢复继承</button>
        </div>
        <h4>执行与审批</h4>
        <div class="collab-fields">
          <label
            >执行模式<select v-model="config.mode">
              <option value="auto">自动分诊</option>
              <option>Solo</option>
              <option>Lead</option>
            </select></label
          >
          <label
            >计划审批<select v-model="config.approval">
              <option value="conditional">按风险审批</option>
              <option value="always">始终审批</option>
              <option value="never">仅受限 CLI</option>
            </select></label
          >
          <label
            >工作树<select v-model="config.worktree">
              <option value="confirm">开始前确认</option>
              <option value="auto">自动创建</option>
              <option value="off">关闭</option>
            </select></label
          >
          <label v-if="scope !== '卡片'"
            >子 Agent 自检<select v-model="config.selfCheck">
              <option value="none">不执行命令</option>
              <option value="light">快速检查</option>
              <option value="full">包级验证</option>
            </select></label
          >
        </div>
        <h4>角色与模型</h4>
        <p>能力等级 C 的 CLI 不能执行只读任务，写入前必须审批。</p>
        <div v-for="(label, role) in roles" :key="role" class="collab-fields role">
          <strong>{{ label }}</strong>
          <select
            :value="config.roles[role]?.adapter ?? ''"
            :aria-label="label + ' CLI'"
            @change="setRole(role, ($event.target as HTMLSelectElement).value)"
          >
            <option value="">沿用路由</option>
            <option
              v-for="a in data.adapters"
              :key="a.type"
              :value="a.type"
              :disabled="['lead', 'split'].includes(role) && a.level === 'C'"
            >
              {{ a.type }} · {{ a.level }}
            </option>
          </select>
          <input
            v-if="config.roles[role]"
            v-model="config.roles[role]!.model"
            :aria-label="label + '模型'"
            placeholder="默认模型"
          />
        </div>
        <template v-if="scope !== '卡片'">
          <h4>工作树与调度</h4>
          <div class="collab-actions">
            <label class="collab-check"><input type="checkbox" v-model="config.parallel" />卡内并行</label>
            <label class="collab-check"><input type="checkbox" v-model="config.prewarm" />预建槽位</label>
            <label class="collab-check"><input type="checkbox" v-model="config.install" />根据锁文件安装依赖</label>
            <label class="collab-check"
              ><input type="checkbox" v-model="config.allowValidationChanges" />允许验收项明确要求的验证配置变更</label
            >
            <label
              >槽位不足<select v-model="config.exhausted">
                <option value="wait">等待</option>
                <option value="temporary">临时创建</option>
                <option value="serial">串行</option>
              </select></label
            >
          </div>
          <div class="collab-fields">
            <label v-for="(label, k) in thresholds" :key="k"
              >{{ label }}<input v-model.number="config[k]" type="number" min="0"
            /></label>
            <label
              >敏感路径<textarea :value="config.sensitive.join('\n')" @change="config.sensitive = lines($event)" />
            </label>
            <label>胶水文件<textarea :value="config.glue.join('\n')" @change="config.glue = lines($event)" /></label>
          </div>
          <div class="collab-actions">
            <span>审批条件</span
            ><label v-for="c in ['敏感路径', '跨模块', '并行步骤']" :key="c" class="collab-check"
              ><input type="checkbox" v-model="config.conditions" :value="c" />{{ c }}</label
            >
          </div>
          <h4>项目工作区 · {{ data.slots.length }}</h4>
          <div v-for="s in data.slots" :key="s.path" class="box">
            <p>{{ s.state }} · {{ s.branch || '空闲' }} {{ cards.find((c) => c.id === s.card_id)?.title }}</p>
            <small>{{ s.path }}</small>
            <button
              :disabled="s.state === 'leased'"
              @click="change('/projects/' + project + '/clean', { path: s.path, rebuild: true })"
            >
              重建槽位
            </button>
          </div>
          <button v-if="data.slots.length" @click="change('/projects/' + project + '/clean')">清理空闲工作区</button>
        </template>
      </template>
      <template v-else-if="tab === '提示词'">
        <div class="collab-actions">
          <select v-model="scope" aria-label="模板范围">
            <option>全局</option>
            <option>项目</option>
          </select>
          <select v-model="template" aria-label="角色模板">
            <option v-for="name in data.templates" :key="name">{{ name }}</option>
          </select>
          <button class="primary" @click="change('/templates/' + template + query, { body: policy }, 'PUT')">
            保存新版本
          </button>
          <button @click="change('/templates/' + template + query, { body: '' }, 'PUT')">恢复默认</button>
        </div>
        <label>策略部分<textarea class="policy" v-model="policy" /></label>
        <p>请保留卡片标题、验收标准和上下文变量。引擎会自动追加只读的输出协议。</p>
        <div class="collab-actions">
          <select v-model="id" aria-label="预览卡片">
            <option v-for="c in cards" :key="c.id" :value="c.id">#{{ c.cardNumber }} {{ c.title }}</option>
          </select>
          <button :disabled="!id" @click="showPreview">预览已保存版本</button>
        </div>
        <pre v-if="preview">{{ preview }}</pre>
        <details v-for="v in previous" :key="v.version">
          <summary>版本 {{ v.version }} · {{ v.hash.slice(0, 10) }}</summary>
          <pre>{{ v.body || '继承默认' }}</pre>
          <button @click="policy = v.body">载入此版本</button>
        </details>
      </template>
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
.dialog-content.collab-dialog {
  display: flex;
  flex-direction: column;
  width: min(940px, calc(100vw - 24px));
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
.collab-project {
  max-width: 28%;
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
.collab-dialog :is(select, input:not([type='checkbox']), textarea) {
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
.collab-content b {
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
.collab-content .policy {
  min-height: 160px;
}
.collab-actions {
  margin: 8px 0;
}
.collab-columns {
  display: grid;
  grid-template-columns: minmax(210px, 32%) minmax(0, 1fr);
  gap: 20px;
  padding-top: 6px;
}
.collab-columns aside {
  max-height: 52dvh;
  overflow: auto;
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
  padding-left: 22px;
}
.collab-columns button.collab-row:is(.chosen, :hover) {
  background: var(--accent-soft);
}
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
  position: sticky;
  bottom: 0;
  background: var(--paper);
  padding: 10px;
  border-top: 1px solid var(--line-strong);
}
.collab-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 12px;
}
.collab-fields.role {
  grid-template-columns: 80px 1fr 1fr;
  align-items: center;
  margin: 6px 0;
}
@media (max-width: 650px) {
  .collab-columns {
    grid-template-columns: 100%;
    gap: 12px;
  }
  .collab-columns aside {
    max-height: 20dvh;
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
  .collab-fields.role {
    grid-template-columns: 52px 1fr 1fr;
  }
  .collab-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>

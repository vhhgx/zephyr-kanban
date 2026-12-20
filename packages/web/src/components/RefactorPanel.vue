<script setup lang="ts">
import { inventoryMapping } from '@zephyr-kanban/core/domain/system'
import { computed, ref, watch } from 'vue'
import type { Card, SystemModule } from '@zephyr-kanban/core'
const props = defineProps<{
  projectId: string
  modules: readonly SystemModule[]
  cards: readonly Card[]
  run: (action: string, input?: Record<string, unknown>) => Promise<any>
}>()
type Rule = { title: string; example: string; level: string; forbidden: string }
type Policy = { indent: number; quote: string; semi: boolean; rules: Rule[] }
type Point = {
  id: string
  menu: string
  page: string
  moduleId: string
  action: string
  permission: string
  endpoint: string
  manual: string
  tests: string[]
  shared: boolean
}
type Target = {
  moduleId: string
  scope: string[]
  lock: string
  legacy: string
  maxCycles: number | null
  maxLarge: number | null
}
type Difference = {
  moduleId: string
  files: string[]
  reason: string
  decision: string
  kind: string
  switches: number
}
type Stats = { references: number; large: number; cycles: number; duplicates: number }
type Report = { moduleId: string; metrics: Stats; missing: string[]; inventory: Point[]; duplicates: string[][] }
type Batch = { feature: string; menu: string; tasks: string[]; kind: string }
type Epic = {
  id: string
  revision: string
  design: string
  targets: Target[]
  inventory: Point[]
  differences: Difference[]
  mode: string
  roles: string[]
  accepted: boolean
  coverage: number
  taskAcceptance: boolean
  limit: number
  history: (Stats & { moduleId: string; coverage: number; violations: number })[]
  batches: Batch[]
  frozen: Record<string, { evidence: string[] }>
  sampleApproved: boolean
  locks: string[]
  merged: string[]
  problems: { cardId: string; disposition: string }[]
  finalized: boolean
}
type State = {
  defaults: { coverage: number; taskAcceptance: boolean; limit: number }
  epics: Epic[]
  conventions: {
    approved: {
      repoId: string
      version: string
      policy: Policy
      baseline: Record<string, number>
      conflicts: string[]
    }[]
    templates: { stack: string; name: string; policy: Policy }[]
  }
}
type Trial = {
  revision: string
  total: number
  files: Record<string, number>
  generated: string[]
  invalidExamples: Rule[]
}
const tabs = ['重构设计', '批次与验收', '团队规范']
const tab = ref('重构设计'),
  error = ref(''),
  message = ref(''),
  busy = ref(false)
const data = ref<State>(),
  moduleId = ref(''),
  epicId = ref(''),
  targets = ref<Target[]>([]),
  reports = ref<Report[]>([]),
  points = ref<Point[]>([]),
  differences = ref<Difference[]>([])
const title = ref(''),
  design = ref(''),
  mode = ref('expand'),
  roles = ref('管理员,受限用户'),
  settings = ref({ coverage: 100, taskAcceptance: false, limit: 10 })
const sample = ref(false),
  approvedDesign = ref(false),
  approvedInventory = ref(false),
  tested = ref(false),
  finalized = ref(false)
const taskId = ref(''),
  before = ref(''),
  after = ref(''),
  files = ref(''),
  notes = ref<Record<string, string>>({})
const policy = ref<Policy>({ indent: 2, quote: 'single', semi: false, rules: [] })
const scan = ref<{
    count: number
    votes: Record<string, number>
    distribution: Record<string, string[]>
    recommended: Policy
    reason: string
  }>(),
  trial = ref<Trial>()
const teamName = ref(''),
  stack = ref(''),
  template = ref('')
const syncPolicy = ref<{ revision: string; policy: Policy }>()
const templateDiff = ref<{ key: string; before: unknown; after: unknown }[]>([])
const templateCopy = ref<Policy>()
const formatPlan = ref<{ steps: string[]; commands: string[][]; total: number; zero: boolean }>()
const installTarget = ref('script'),
  installConfirmed = ref(false)
function clearComparison() {
  templateCopy.value = undefined
  templateDiff.value = []
}
function adoptTemplate() {
  if (templateCopy.value) policy.value = clone(templateCopy.value)
  clearComparison()
  message.value = '模板已复制到草稿。请检查当前仓库的样板路径并重新试运行。'
}
watch(template, clearComparison)
watch(installTarget, () => {
  installConfirmed.value = false
})
const epic = computed(() => data.value?.epics.find((e) => e.id === epicId.value))
const selected = computed(() => props.modules.find((m) => m.id === moduleId.value))
const active = computed(() => data.value?.conventions.approved.find((c) => c.repoId === selected.value?.repoId))
const mapping = computed(() => inventoryMapping(points.value))
const savedMapping = computed(() => inventoryMapping(epic.value?.inventory ?? []))
const card = (id: string) => props.cards.find((c) => c.id === id)
const moduleName = (id: string) => props.modules.find((m) => m.id === id)?.name ?? id
const cardName = (id: string) => {
  const c = card(id)
  return c ? '#' + c.cardNumber + ' ' + c.title : id
}
const splits = (v: string) =>
  v
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
const field = (e: Event) => (e.target as HTMLInputElement).value
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const findingCards = computed(() => [...new Map(epic.value?.problems.map((p) => [p.cardId, p])).values()])
function makeTarget(id: string) {
  const path = props.modules.find((m) => m.id === id)?.subPath
  return {
    moduleId: id,
    scope: [!path || path === '.' ? '**' : path + '/**'],
    lock: 'freeze',
    legacy: '',
    maxCycles: null,
    maxLarge: null,
  }
}
function init() {
  const e = epic.value
  targets.value = e ? clone(e.targets) : moduleId.value ? [makeTarget(moduleId.value)] : []
  points.value = clone(e?.inventory ?? [])
  differences.value = clone(e?.differences ?? [])
  reports.value = []
  settings.value = e
    ? { coverage: e.coverage, taskAcceptance: e.taskAcceptance, limit: e.limit }
    : clone(data.value?.defaults ?? { coverage: 100, taskAcceptance: false, limit: 10 })
  title.value = card(epicId.value)?.title ?? ''
  design.value = e?.design ?? card(epicId.value)?.body ?? ''
  roles.value = e?.roles.join(',') ?? '管理员,受限用户'
  mode.value = e?.mode ?? 'expand'
  approvedDesign.value = approvedInventory.value = sample.value = tested.value = finalized.value = false
  taskId.value = ''
}
function resetPolicy() {
  clearComparison()
  syncPolicy.value = undefined
  formatPlan.value = undefined
  installConfirmed.value = false
  scan.value = undefined
  trial.value = undefined
  policy.value = clone(active.value?.policy ?? { indent: 2, quote: 'single', semi: false, rules: [] })
}
function addPoint() {
  points.value.push({
    id: 'BP-' + (points.value.length + 1),
    menu: '',
    page: '',
    moduleId: targets.value[0]?.moduleId ?? '',
    action: '',
    permission: '',
    endpoint: '',
    manual: '',
    tests: [],
    shared: false,
  })
}
function addTarget() {
  const next = props.modules.find((m) => !targets.value.some((t) => t.moduleId === m.id))
  if (next) targets.value.push(makeTarget(next.id))
}
function invoke(action: string, extra: Record<string, unknown> = {}) {
  return props.run('refactor.' + action, { moduleId: moduleId.value, epicId: epicId.value, ...extra })
}
async function load() {
  data.value = await invoke('state')
}
async function act(action: string, extra: Record<string, unknown> = {}) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    if (action === 'state') {
      await load()
      return
    }
    if (action === 'diagnose') {
      reports.value = await invoke(action, { targets: targets.value })
      for (const p of reports.value.flatMap((r) => r.inventory))
        if (!points.value.some((x) => x.id === p.id)) points.value.push(p)
      return
    }
    if (action === 'draft') {
      design.value = await invoke(action, { cardId: epicId.value, targets: targets.value })
      return
    }
    if (action === 'suggestCodemod') {
      const proposal = await invoke(action, { taskId: taskId.value })
      before.value = proposal.before
      after.value = proposal.after
      files.value = proposal.files.join('\n')
      message.value = '已生成替换建议，请核对文本与范围后试运行。'
      return
    }
    if (action === 'start') {
      const created: Epic = await invoke(action, {
        title: title.value,
        design: design.value,
        roles: splits(roles.value),
        mode: mode.value,
        targets: targets.value,
        inventory: points.value,
        differences: differences.value,
        ...settings.value,
      })
      await load()
      epicId.value = created.id
      init()
      tab.value = '批次与验收'
      return
    }
    if (action === 'conventions.sync') {
      if (!syncPolicy.value) {
        syncPolicy.value = await invoke(action)
        return
      }
      await invoke(action, { confirmed: true, revision: syncPolicy.value.revision })
      await load()
      resetPolicy()
      message.value = '已采用 Git 中的团队规范。'
      return
    }
    if (action === 'conventions.plan') {
      formatPlan.value = await invoke(action)
      return
    }
    if (action === 'conventions.install') {
      const result = await invoke(action, {
        target: installTarget.value,
        version: active.value?.version,
        confirmed: installConfirmed.value,
      })
      installConfirmed.value = false
      message.value = '已添加 ' + result.paths.join('、')
      await load()
      return
    }
    if (action === 'conventions.scan') {
      scan.value = await invoke(action)
      if (scan.value) policy.value = { ...scan.value.recommended, rules: policy.value.rules }
      return
    }
    if (action === 'conventions.trial') {
      trial.value = await invoke(action, { policy: policy.value })
      return
    }
    if (action === 'conventions.compare') {
      const item = data.value?.conventions.templates[Number(template.value)]
      if (!item) return
      const result = await invoke(action, { name: item.name, stack: item.stack })
      templateDiff.value = result.changes
      templateCopy.value = clone(result.template.policy)
      message.value = templateDiff.value.length ? '请核对下方模板差异，再决定是否复制。' : '模板与当前规范一致。'
      return
    }
    const result = await invoke(action, extra)
    message.value =
      action === 'conventions.propose'
        ? '提案已进入待审阅列 #' + result.cardNumber
        : action === 'codemod'
          ? '子集试运行通过。启动该任务时将自动执行全量替换。'
          : '已更新'
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
watch(
  () => [props.projectId, ...props.modules.map((m) => m.id)].join(':'),
  async () => {
    moduleId.value = props.modules[0]?.id ?? ''
    epicId.value = ''
    data.value = undefined
    await act('state')
    resetPolicy()
    init()
  },
  { immediate: true },
)
watch(epicId, init)
watch(moduleId, resetPolicy)
watch(
  policy,
  () => {
    trial.value = undefined
  },
  { deep: true },
)
</script>
<template>
  <section class="refactor">
    <nav>
      <button v-for="item in tabs" :key="item" :aria-pressed="item === tab" @click="tab = item">
        {{ item }}</button><button :disabled="busy" @click="act('state')">刷新</button>
    </nav>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else role="status">{{ busy ? '处理中…' : message }}</p>
    <fieldset :disabled="busy">
      <label v-if="tab !== '团队规范'"
        >重构史诗
        <select v-model="epicId">
          <option value="">新建史诗</option>
          <option
            v-for="c in cards.filter((c) => c.type === 'refactor' && c.projectId === projectId)"
            :key="c.id"
            :value="c.id"
          >
            {{ cardName(c.id) }}
          </option>
        </select>
      </label>
      <template v-if="tab === '重构设计'">
        <fieldset :disabled="epic?.accepted">
          <label>目标<input v-model="title" placeholder="迁移订单页请求层" /></label>
          <div class="row">
            <label
              >迁移模式<select v-model="mode">
                <option value="expand">扩展再收缩</option>
                <option value="branch">抽象分支</option>
                <option value="strangler">绞杀者</option>
              </select></label
            >
            <label>回归角色<input v-model="roles" placeholder="至少两个角色，用逗号分隔" /></label>
          </div>
          <div v-for="(t, i) in targets" :key="i" class="box">
            <div class="row">
              <select v-model="t.moduleId" aria-label="目标模块" @change="targets[i] = makeTarget(t.moduleId)">
                <option v-for="m in modules" :key="m.id" :value="m.id">{{ m.name }}</option>
              </select>
              <select v-model="t.lock" aria-label="模块锁">
                <option value="freeze">冻结</option>
                <option value="warn">警告</option>
                <option value="none">不限</option></select
              ><button v-if="targets.length > 1" @click="targets.splice(i, 1)">移除</button>
            </div>
            <label
              >允许修改的仓库相对路径<input
                :value="t.scope.join(',')"
                placeholder="src/views/**,src/api/**"
                @change="t.scope = splits(field($event))"
            /></label>
            <label>旧实现引用文本<input v-model="t.legacy" placeholder="填写后，引用清零才允许收尾" /></label>
            <div class="row">
              <label
                >循环依赖上限<input
                  type="number"
                  min="0"
                  :value="t.maxCycles"
                  @change="t.maxCycles = field($event) === '' ? null : Number(field($event))"
              /></label>
              <label
                >千行文件上限<input
                  type="number"
                  min="0"
                  :value="t.maxLarge"
                  @change="t.maxLarge = field($event) === '' ? null : Number(field($event))"
              /></label>
            </div>
          </div>
          <div class="row">
            <button :disabled="targets.length >= modules.length" @click="addTarget">增加模块</button
            ><button @click="act('diagnose')">诊断并提取业务点</button
            ><button v-if="epicId" @click="act('draft')">只读 Agent 起草设计</button>
          </div>
          <div v-for="r in reports" :key="r.moduleId" class="box">
            <strong>{{ moduleName(r.moduleId) }}</strong> · 旧引用 {{ r.metrics.references }} · 循环
            {{ r.metrics.cycles }} · 千行文件 {{ r.metrics.large }}
            <p v-if="r.missing.length">核对隐藏入口、弹窗和回调 {{ r.missing.join('、') }}</p>
            <button
              v-for="(group, i) in r.duplicates"
              :key="i"
              @click="
                differences.push({
                  moduleId: r.moduleId,
                  files: group,
                  kind: 'parameter',
                  reason: '',
                  decision: '',
                  switches: 0,
                })
              "
            >
              分析重复实现 · {{ group.length }} 处
            </button>
          </div>
          <div v-for="(d, i) in differences" :key="i" class="box">
            {{ d.files.join('、') }}
            <input v-model="d.reason" placeholder="说明共同的变化原因" /><input
              v-model="d.decision"
              placeholder="差异与保持原行为的处理方式"
            />
            <label>开关数<input v-model.number="d.switches" type="number" min="0" max="4" /></label>
            <select v-model="d.kind" aria-label="副本差异">
              <option value="parameter">参数区分</option>
              <option value="bug">保留差异并建缺陷</option>
              <option value="decision">需要人工决定</option>
            </select>
            <button @click="differences.splice(i, 1)">不提取</button>
          </div>
          <label
            >目标结构、不变量与禁止事项<textarea
              v-model="design"
              rows="5"
              placeholder="描述迁移步骤、样板文件与需保持的用户行为"
            ></textarea>
          </label>
          <h4>业务清单 · {{ points.length }} 项 · 业务点映射率 {{ mapping.percent }}%</h4>
          <p>关联自动测试 {{ mapping.automated }} · 仅人工检查 {{ mapping.manualOnly }} · 待补 {{ mapping.missing }}</p>
          <p>映射率统计已填写测试路径或人工检查方法的业务点。测试执行结果见批次与验收。</p>
          <details v-for="(p, i) in points" :key="i" class="box">
            <summary>
              {{ p.id }} · {{ p.menu }} · {{ p.action || '待填写' }} ·
              {{ p.tests.length ? '自动' : p.manual ? '人工' : '待补' }}
            </summary>
            <div class="row">
              <input v-model="p.id" placeholder="稳定编号" /><select v-model="p.moduleId" aria-label="业务模块">
                <option v-for="t in targets" :key="t.moduleId" :value="t.moduleId">{{ moduleName(t.moduleId) }}</option>
              </select>
            </div>
            <div class="row">
              <input v-model="p.menu" placeholder="菜单" /><input v-model="p.page" placeholder="页面文件路径" />
            </div>
            <input v-model="p.action" placeholder="业务操作" /><input
              v-model="p.permission"
              placeholder="权限码"
            /><input v-model="p.endpoint" placeholder="接口" />
            <input
              :value="p.tests.join(',')"
              placeholder="冻结测试、契约或截图基线文件，用逗号分隔"
              @change="p.tests = splits(field($event))"
            />
            <input v-model="p.manual" placeholder="或填写人工检查项" />
            <div class="row">
              <label><input v-model="p.shared" type="checkbox" />公共层优先迁移</label
              ><button @click="points.splice(i, 1)">移出范围</button>
            </div>
          </details>
          <button @click="addPoint">增加业务点</button>
          <div class="row">
            <label>映射率门槛 %<input v-model.number="settings.coverage" type="number" min="0" max="100" /></label
            ><label>单次发现上限<input v-model.number="settings.limit" type="number" min="1" max="100" /></label>
          </div>
          <label><input v-model="settings.taskAcceptance" type="checkbox" />为迁移任务单独生成验收卡</label>
          <div class="row">
            <button @click="act('settings', settings)">保存默认值</button
            ><button class="primary" @click="act('start')">提交设计审阅</button>
          </div>
        </fieldset>
      </template>
      <template v-else-if="tab === '批次与验收'">
        <p v-if="!epic">请选择一张已提交设计的重构史诗。</p>
        <template v-else-if="!epic.accepted">
          <p>{{ epic.design }}</p>
          <p>
            {{ epic.inventory.length }} 个业务点，映射率 {{ savedMapping.percent }}%，门槛
            {{ epic.coverage }}%。请在重构设计页核对清单和锁定路径。
          </p>
          <label><input v-model="approvedDesign" type="checkbox" />确认目标设计、模块锁和差异处理方式</label>
          <label><input v-model="approvedInventory" type="checkbox" />确认清单及遗漏项</label>
          <button
            class="primary"
            :disabled="!approvedDesign || !approvedInventory"
            @click="
              act('approve', {
                confirmDesign: approvedDesign,
                confirmInventory: approvedInventory,
                revision: epic.revision,
              })
            "
          >
            批准并拆分任务
          </button>
        </template>
        <template v-else>
          <h4>已合并 {{ epic.merged.length }} 项 · 持锁 {{ epic.locks.length }} 项 · 业务点映射率 {{ savedMapping.percent }}%</h4>
          <p>关联自动测试 {{ savedMapping.automated }} · 仅人工检查 {{ savedMapping.manualOnly }} · 待补 {{ savedMapping.missing }}</p>
          <details v-for="(baseline, id) in epic.frozen" :key="id" class="box">
            <summary>{{ moduleName(String(id)) }} · 冻结基线时通过 {{ baseline.evidence?.length ?? 0 }} 条 L2 命令</summary>
            <p v-for="(entry, index) in baseline.evidence" :key="index">{{ entry }}</p>
          </details>
          <div v-for="t in epic.targets" :key="t.moduleId" class="box">
            {{ moduleName(t.moduleId) }} · 引用燃尽
            {{
              epic.history
                .filter((h) => h.moduleId === t.moduleId)
                .map((h) => h.references)
                .join(' → ')
            }}
          </div>
          <div v-for="b in epic.batches" :key="b.feature" class="box">
            <strong>{{ cardName(b.feature) }}</strong>
            <p v-for="id in b.tasks" :key="id">
              {{ cardName(id) }} · {{ epic.merged.includes(id) ? '已合并' : card(id)?.phase || '待处理' }}
            </p>
            <button
              v-if="b.tasks.some((id) => card(id)?.columnKey === 'ready')"
              @click="act('launch', { feature: b.feature })"
            >
              启动待开发任务
            </button>
            <template v-if="b.kind === 'safety' && !Object.keys(epic.frozen).length">
              <label><input v-model="tested" type="checkbox" />已核对业务点、人工检查方法和角色权限</label>
              <button
                :disabled="!tested || savedMapping.percent < epic.coverage"
                @click="act('freeze', { confirmCoverage: tested })"
              >
                在旧代码运行 L2 并冻结
              </button>
            </template>
            <template v-if="b.kind === 'sample' && !epic.sampleApproved"
              ><label><input v-model="sample" type="checkbox" />样板审查通过，确认迁移方式</label
              ><button :disabled="!sample" @click="act('sample', { confirmed: sample })">放开其他批次</button></template
            >
          </div>
          <details class="box">
            <summary>机械替换脚本</summary>
            <select v-model="moduleId" aria-label="替换模块">
              <option v-for="m in modules" :key="m.id" :value="m.id">{{ m.name }}</option>
            </select>
            <select v-model="taskId" aria-label="迁移任务">
              <option value="">选择任务</option>
              <option
                v-for="id in epic.batches
                  .flatMap((b) => b.tasks)
                  .filter((id) => card(id)?.repoScope?.includes(moduleId))"
                :key="id"
                :value="id"
              >
                {{ cardName(id) }}
              </option>
            </select>
            <button :disabled="!taskId || busy" @click="act('suggestCodemod')">AI 建议替换规则</button>
            <input v-model="before" placeholder="原文本" /><input v-model="after" placeholder="替换为" /><textarea
              v-model="files"
              placeholder="文件路径，每行一个"
            ></textarea>
            <button @click="act('codemod', { taskId, before, after, files: splits(files) })">试运行子集并保存</button>
          </details>
          <h4>重构发现 {{ findingCards.length }} 项</h4>
          <div v-for="p in findingCards" :key="p.cardId" class="box">
            {{ cardName(p.cardId) }} · {{ p.disposition || '未分配' }}
            <input v-model="notes[p.cardId]" placeholder="修复顺序或决策结论" /><button
              @click="act('triage', { cardId: p.cardId, disposition: notes[p.cardId] })"
            >
              记录处理方式
            </button>
          </div>
          <template v-if="!epic.finalized"
            ><label><input v-model="finalized" type="checkbox" />确认设计作为项目硬规则</label
            ><button :disabled="!finalized" @click="act('finalize', { confirmed: finalized })">
              固化项目记忆与刷新画像
            </button></template
          >
        </template>
      </template>
      <template v-else>
        <label
          >仓库所属模块<select v-model="moduleId">
            <option v-for="m in modules" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select></label
        >
        <p v-if="active">现有基线 {{ Object.values(active.baseline).reduce((x, y) => x + y, 0) }} 处违规</p>
        <p v-if="active?.conflicts.length" role="alert">手工修改冲突 {{ active.conflicts.join('、') }}</p>
        <div v-if="active?.conflicts.length" class="box">
          <p>如团队已更新规范，请先拉取提交并核对 Git 版本。未提交的手动修改需先处理。</p>
          <p v-if="syncPolicy">{{ JSON.stringify(syncPolicy.policy, null, 2) }}</p>
          <button @click="act('conventions.sync')">
            {{ syncPolicy ? '确认采用已提交版本' : '查看 Git 中的规范' }}
          </button>
        </div>
        <details v-if="active" class="box">
          <summary>收敛计划与团队检查</summary>
          <p>
            已采用仓库中的 .zephyr/conventions/policy.json。请将规范和 baseline.json
            一起提交，以便团队成员使用同一基线。
          </p>
          <button :disabled="!!active.conflicts.length" @click="act('conventions.plan')">预览格式化计划</button>
          <template v-if="formatPlan">
            <p>
              {{
                formatPlan.zero
                  ? '当前违规已清零，后续不允许新增违规。'
                  : '共 ' + formatPlan.total + ' 处违规。这里只生成计划，不执行命令。'
              }}
            </p>
            <ol>
              <li v-for="step in formatPlan.steps" :key="step">{{ step }}</li>
            </ol>
            <details v-if="formatPlan.commands.length">
              <summary>查看建议的命令参数</summary>
              <p v-for="cmd in formatPlan.commands" :key="cmd[1]">{{ JSON.stringify(cmd) }}</p>
            </details>
          </template>
          <label
            >可选检查方式
            <select v-model="installTarget">
              <option value="script">独立 Node 检查器</option>
              <option value="pre-commit">本机 Git 提交前钩子</option>
              <option value="ci">GitHub Actions 与独立检查器</option>
            </select>
          </label>
          <p v-if="installTarget === 'pre-commit'">
            规范和基线提交后，可在此仓库添加 .git/hooks/pre-commit。钩子仅检查暂存区的改动，已有钩子会保留。
          </p>
          <p v-else>
            生成 .zephyr/conventions/check.cjs，使用 node .zephyr/conventions/check.cjs 检查 Git 索引。<span
              v-if="installTarget === 'ci'"
              >另生成 .github/workflows/zephyr-conventions.yml，在推送和拉取请求时检查。</span
            >
          </p>
          <label><input v-model="installConfirmed" type="checkbox" />确认添加上述文件，已有文件不覆盖</label>
          <button :disabled="!!active.conflicts.length || !installConfirmed" @click="act('conventions.install')">
            添加检查
          </button>
        </details>
        <button @click="act('conventions.scan')">统计仓库并推荐风格</button>
        <details v-if="scan">
          <summary>{{ scan.count }} 个文件 · {{ scan.reason }}</summary>
          <p v-for="(count, key) in scan.votes" :key="key">
            {{ key }} · {{ count }} · {{ scan.distribution[key]?.join('、') }}
          </p>
        </details>
        <div class="row">
          <label
            >缩进<select v-model="policy.indent">
              <option :value="2">两空格</option>
              <option :value="4">四空格</option>
            </select></label
          >
          <label
            >引号<select v-model="policy.quote">
              <option value="single">单引号</option>
              <option value="double">双引号</option>
            </select></label
          >
          <label><input v-model="policy.semi" type="checkbox" />分号</label>
        </div>
        <div v-for="(rule, i) in policy.rules" :key="i" class="box">
          <input v-model="rule.title" placeholder="结构规范" /><input
            v-model="rule.example"
            placeholder="样板文件路径"
          /><input v-model="rule.forbidden" placeholder="禁止出现的文本，可选" />
          <div class="row">
            <select v-model="rule.level" aria-label="规则等级">
              <option value="hard">硬规则</option>
              <option value="soft">建议</option></select
            ><button @click="policy.rules.splice(i, 1)">移除</button>
          </div>
        </div>
        <button @click="policy.rules.push({ title: '', level: 'hard', example: '', forbidden: '' })">
          新增结构规范
        </button>
        <button @click="act('conventions.trial')">试运行</button>
        <template v-if="trial">
          <p>{{ trial.total }} 处违规 · {{ trial.invalidExamples.length }} 个样板不符合硬规则</p>
          <details>
            <summary>生成文件与违规明细</summary>
            {{ trial.generated.join('、') }}
            <p v-for="(n, path) in trial.files" :key="path">{{ path }} · {{ n }}</p>
          </details>
          <button
            class="primary"
            :disabled="trial.invalidExamples.length > 0"
            @click="act('conventions.propose', { policy, revision: trial.revision })"
          >
            提交规范提案
          </button>
        </template>
        <h4>规则模板</h4>
        <div v-if="active" class="row">
          <input v-model="teamName" placeholder="模板名称" /><input v-model="stack" placeholder="技术栈" /><button
            @click="act('conventions.template', { name: teamName, stack })"
          >
            保存已批准规则
          </button>
        </div>
        <div class="row">
          <select v-model="template" aria-label="模板">
            <option value="">选择模板</option>
            <option v-for="(t, i) in data?.conventions.templates" :key="i" :value="String(i)">
              {{ t.stack }} · {{ t.name }}
            </option>
          </select>
          <button :disabled="!template" @click="act('conventions.compare')">对比差异</button>
        </div>
        <template v-if="templateCopy">
          <div v-for="item in templateDiff" :key="item.key" class="box">
            <strong>{{ item.key }}</strong>
            <p>当前 {{ JSON.stringify(item.before) ?? '无' }}</p>
            <p>模板 {{ JSON.stringify(item.after) ?? '无' }}</p>
          </div>
          <button @click="adoptTemplate">使用模板替换草稿</button>
        </template>
      </template>
    </fieldset>
  </section>
</template>
<style scoped>
.refactor {
  font-size: 13px;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
fieldset,
.box {
  display: grid;
  gap: 10px;
  min-width: 0;
  border: 0;
  padding: 0;
  margin: 0;
}
.box {
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 12px;
}
nav,
.row,
label {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.row > label,
.row > input,
.row > select {
  flex: 1 1 100px;
}
input:not([type='checkbox']),
textarea,
select {
  flex: 1 1 110px;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  background: transparent;
  color: inherit;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  padding: 7px;
  font: inherit;
}
button {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 6px 10px;
  cursor: pointer;
  font: inherit;
  color: inherit;
  background: transparent;
}
button:enabled:hover,
button[aria-pressed='true'] {
  background: var(--accent-soft);
  color: var(--accent-dark);
}
button.primary {
  background: var(--accent);
  color: white;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
p,
h4 {
  margin: 4px 0;
  white-space: pre-wrap;
}
[role='alert'] {
  color: var(--danger, #b44229);
}
summary {
  cursor: pointer;
}
</style>

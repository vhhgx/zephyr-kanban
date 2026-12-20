<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, Clock3, Files, FolderGit2, GitBranch, RotateCcw, SlidersHorizontal, Users } from '@lucide/vue'
import type { Card, Config } from '@zephyr-kanban/core'
import { cardCode } from '../../card-code.ts'
import WorkflowPolicies from './WorkflowPolicies.vue'
import { ListChecks } from '@lucide/vue'

const cfg = defineModel<Config>({ required: true })
const props = defineProps<{
  scope: string
  card: Card | undefined
  adapters: { type: string; level: string }[]
  slots: { path: string; state: string; branch: string; card_id: string }[]
  cards: Card[]
  busy: boolean
  dirty: boolean
  notice: string
  canLeave: () => boolean
}>()
const emit = defineEmits<{ scope: [scope: string]; save: []; reset: []; clean: [path?: string] }>()
const sections = [
  { title: '执行策略', icon: SlidersHorizontal, hint: '选择任务的执行方式，以及需要人工确认的情况。' },
  { title: '角色与模型', icon: Users, hint: '为每个角色指定 CLI 和模型，未指定时沿用路由配置。' },
  { title: '工作树与并行', icon: GitBranch, hint: '分配工作树槽位，控制并行任务和依赖安装。' },
  { title: '执行限制', icon: Clock3, hint: '设置超时、返工次数和任务拆分阈值。' },
  { title: '文件规则', icon: Files, hint: '路径相对于仓库根目录，每行填写一个匹配规则。' },
  { title: '批次与验收', icon: ListChecks, hint: '设置单项阻塞后的行为、自动验收环境和超时恢复方式。' },
  { title: '项目工作区', icon: FolderGit2, hint: '查看当前项目的分支和工作树占用情况。' },
]
const available = computed(() => props.scope === '卡片' ? sections.slice(0, 2) : sections)
const page = ref(0)
const section = computed(() => sections[page.value]!)
watch(() => props.scope, () => { if (page.value >= available.value.length) page.value = 0 })
function selectScope(e: Event) {
  const select = e.target as HTMLSelectElement
  if (props.canLeave()) emit('scope', select.value)
  else select.value = props.scope
}
const modes = [
  { key: 'mode', label: '执行模式', hint: '自动分诊会按任务复杂度选择 Solo 或 Lead。', options: { auto: '自动分诊', Solo: 'Solo', Lead: 'Lead' } },
  { key: 'worktree', label: '工作树', hint: '选择开始开发时如何准备工作目录。', options: { confirm: '开始前确认', auto: '自动创建', off: '关闭' } },
  { key: 'selfCheck', label: '子 Agent 自检', hint: '设置子任务完成后运行的检查。', options: { none: '不执行命令', light: '快速检查', full: '包级验证' } },
  { key: 'approval', label: '审批策略', hint: '此项控制看板的计划审批，独立于 Agent 的执行权限。能力等级 C 的 CLI 写入前始终需要审批。', options: { conditional: '按风险审批', always: '始终审批', never: '仅受限 CLI' } },
] as const
const roles: Record<string, string> = { split: '拆分者', lead: '主 Agent', backend: '后端', frontend: '前端', docs: '文档', test: '测试' }
function setRole(role: string, event: Event) {
  const adapter = (event.target as HTMLSelectElement).value
  if (!adapter) delete cfg.value.roles[role]
  else cfg.value.roles[role] = { adapter }
}
const limits = [
  { title: '时间限制', fields: [
    ['timeoutMinutes', '整卡时限', '分钟'], ['commandSeconds', '命令时限', '秒'],
    ['answerMinutes', '回答时限', '分钟'], ['previewMinutes', '验收检出时限', '分钟'],
  ] },
  { title: '任务范围与返工', fields: [
    ['maxFiles', '单卡文件上限', '个'], ['soloFiles', 'Solo 文件阈值', '个'], ['maxModules', '跨模块阈值', '个'],
    ['maxRework', '返工上限', '轮'], ['maxRepairs', '合并修复上限', '次'],
  ] },
  { title: '项目评估与偏好', fields: [
    ['reassessMerges', '重新评估间隔', '次合并'], ['reassessPercent', '变更行数阈值', '%'],
    ['sampleSize', '推荐样本下限', '个'], ['budgetBytes', '偏好大小上限', '字节'],
  ] },
] as const
const toggles = [
  ['parallel', '卡内并行', '允许同一卡片内互不依赖的步骤并行执行。'],
  ['prewarm', '预建槽位', '提前准备常驻工作树。'],
  ['install', '安装依赖', '根据仓库锁文件安装依赖。'],
] as const
const patterns = [
  ['sensitive', '敏感路径', '配合审批策略中的「敏感路径」条件使用。'],
  ['glue', '胶水文件', '多个模块共用的入口、路由和接口定义等文件。'],
] as const
const patternsText = ref({ sensitive: '', glue: '' })
watch(cfg, current => {
  patternsText.value = { sensitive: current.sensitive.join('\n'), glue: current.glue.join('\n') }
}, { immediate: true })
function setPatterns(key: 'sensitive' | 'glue', event: Event) {
  const value = (event.target as HTMLTextAreaElement).value
  patternsText.value[key] = value
  cfg.value[key] = value.split(/[\n,，]/).map(line => line.trim()).filter(Boolean)
}
const slotNames: Record<string, string> = { leased: '使用中', idle: '空闲', dirty: '有改动', broken: '异常', preview: '验收中' }
const invalid = computed(() => {
  if (props.scope === '卡片') return ''
  for (const [key, label] of [['poolSize', '常驻槽位'], ['maxSize', '并行上限'], ...limits.flatMap(group => [...group.fields])] as const) {
    const n = cfg.value[key]
    const min = ['poolSize','maxRework','maxRepairs'].includes(key) ? 0 : 1
    const max = ['poolSize','maxSize'].includes(key) ? 32 : 1000000
    if (!Number.isInteger(n) || n < min || n > max) return label + '需为 ' + min + ' 到 ' + max + ' 之间的整数'
  }
  return cfg.value.poolSize > cfg.value.maxSize ? '常驻槽位不能超过并行上限' : ''
})
</script>

<template>
  <aside class="cc-rail">
    <label class="cc-scope">设置范围
      <select aria-label="设置范围" :value="scope" :disabled="busy" @change="selectScope">
        <option>全局</option><option>项目</option>
        <option v-if="card" value="卡片">卡片 · {{ cardCode(card) }}</option>
      </select>
    </label>
    <nav class="cc-choices" aria-label="设置分类">
      <button v-for="(item, i) in available" :key="item.title" :aria-current="page === i" @click="page = i">
        <component :is="item.icon" :size="16" />{{ item.title }}
        <span v-if="item.title === '项目工作区'" class="cc-count">{{ slots.length }}</span>
      </button>
    </nav>
    <select v-model="page" aria-label="设置分类" class="cc-mobile">
      <option v-for="(item, i) in available" :key="item.title" :value="i">{{ item.title }}</option>
    </select>
  </aside>
  <div class="cc-main">
    <div :key="page" class="cc-scroll">
      <h3>{{ section.title }}</h3>
      <p class="cc-caption">{{ section.hint }}</p>
      <fieldset :disabled="busy">
        <template v-if="page === 0">
          <template v-for="item in modes" :key="item.key">
            <label v-if="scope !== '卡片' || item.key !== 'selfCheck'" class="setting-row">
              <span>{{ item.label }}<small>{{ item.hint }}</small></span>
              <select v-model="cfg[item.key]" :aria-label="item.label">
                <option v-for="(label, value) in item.options" :key="value" :value="value">{{ label }}</option>
              </select>
            </label>
          </template>
          <label v-if="scope === '卡片'" class="setting-row">
            <span>单卡文件上限<small>按计划中不同的文件计数。只作用于本卡，保存后重试。</small></span>
            <input type="number" aria-label="单卡文件上限" v-model.number="cfg.maxFiles" min="1" max="1000000" />
          </label>
          <div v-if="scope !== '卡片' && cfg.approval === 'conditional'" class="risk-row">
            <span>审批条件</span>
            <label v-for="condition in ['敏感路径','跨模块','并行步骤']" :key="condition">
              <input v-model="cfg.conditions" type="checkbox" :value="condition" />{{ condition }}
            </label>
          </div>
        </template>
        <template v-else-if="page === 1">
          <div class="role-row role-head"><span>角色</span><span>CLI</span><span>模型</span></div>
          <div v-for="(label, role) in roles" :key="role" class="role-row">
            <span>{{ label }}</span>
            <select :value="cfg.roles[role]?.adapter ?? ''" :aria-label="label + ' CLI'" @change="setRole(role, $event)">
              <option value="">沿用路由</option>
              <option v-for="a in adapters" :key="a.type" :value="a.type" :disabled="['lead','split'].includes(role) && a.level === 'C'">
                {{ a.type }} · {{ a.level }}
              </option>
            </select>
            <input v-if="cfg.roles[role]" v-model="cfg.roles[role]!.model" :aria-label="label + '模型'" placeholder="默认模型" />
            <span v-else class="role-default">跟随路由</span>
          </div>
          <p class="cc-caption">拆分者和主 Agent 需要只读能力，不能使用等级 C 的 CLI。</p>
        </template>
        <template v-else-if="page === 2">
          <div class="number-grid">
            <label>常驻槽位<input type="number" v-model.number="cfg.poolSize" min="0" max="32" /></label>
            <label>并行上限<input type="number" v-model.number="cfg.maxSize" min="1" max="32" /></label>
            <label>槽位不足<select v-model="cfg.exhausted">
              <option value="wait">等待</option><option value="temporary">临时创建</option><option value="serial">串行</option>
            </select></label>
          </div>
          <label class="setting-row" v-for="[key, label, hint] in toggles" :key="key">
            <span>{{ label }}<small>{{ hint }}</small></span>
            <input type="checkbox" class="cc-switch" v-model="cfg[key]" :aria-label="label" />
          </label>
        </template>
        <template v-else-if="page === 3">
          <section v-for="group in limits" :key="group.title">
            <h4>{{ group.title }}</h4>
            <div class="number-grid">
              <label v-for="[key,label,unit] in group.fields" :key="key">
                {{ label }}
                <span><input type="number" :aria-label="label" v-model.number="cfg[key]" :min="['maxRework','maxRepairs'].includes(key) ? 0 : 1" /><i>{{ unit }}</i></span>
              </label>
            </div>
          </section>
        </template>
        <template v-else-if="page === 4">
          <div class="file-rules">
            <label v-for="[key, label, hint] in patterns" :key="key">{{ label }}<small>{{ hint }}</small>
              <textarea :aria-label="label" :value="patternsText[key]" rows="7" spellcheck="false"
                @input="setPatterns(key, $event)" />
            </label>
          </div>
          <label class="setting-row">
            <span>允许修改验证配置<small>仅在验收项明确要求时允许变更。</small></span>
            <input type="checkbox" class="cc-switch" v-model="cfg.allowValidationChanges" />
          </label>
        </template>
        <template v-else-if="page === 5">
          <WorkflowPolicies v-model="cfg" />
          <label v-if="scope === '项目'" class="setting-row">
            <span>工作树测试样本<small>每行一个文件名。只临时复制根目录内 Git 已忽略的 JSON 数据，勿填写凭据。</small></span>
            <textarea aria-label="工作树测试样本" :value="cfg.testFixtures?.join('\n')" rows="4" spellcheck="false" placeholder="sample.json"
              @change="cfg.testFixtures = ($event.target as HTMLTextAreaElement).value.split('\n').map(name => name.trim()).filter(Boolean)" />
          </label>
        </template>
        <template v-else>
          <p v-if="!slots.length" class="cc-quiet">当前项目暂无工作区</p>
          <div v-for="slot in slots" :key="slot.path" class="cc-workspace">
            <div><span class="cc-badge" :data-state="slot.state">{{ slotNames[slot.state] || slot.state }}</span>
              <code>{{ slot.branch || '未绑定分支' }}</code>
              <button :disabled="slot.state === 'leased'" @click="emit('clean', slot.path)">重建槽位</button>
            </div>
            <span>{{ cards.find(c => c.id === slot.card_id)?.title }}</span>
            <small>{{ slot.path }}</small>
          </div>
          <button v-if="slots.length" @click="emit('clean')">清理空闲工作区</button>
        </template>
      </fieldset>
    </div>
    <footer class="cc-foot">
      <button class="cc-link" :disabled="busy" @click="emit('reset')"><RotateCcw :size="14" />{{ scope === '全局' ? '恢复默认' : '恢复继承' }}</button>
      <span role="status" :class="{ 'cc-warning': invalid }">{{ busy ? '处理中…' : invalid || (dirty ? '有未保存的修改' : notice) }}</span>
      <button class="cc-save" :disabled="busy || !dirty || !!invalid" @click="emit('save')"><Check :size="15" />保存设置</button>
    </footer>
  </div>
</template>

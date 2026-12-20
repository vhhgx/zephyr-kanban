<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Check, ChevronDown, FlaskConical, Layers3, TimerReset } from '@lucide/vue'
import type { Config } from '@zephyr-kanban/core'
import { request } from '../../api/client.ts'

const props = defineProps<{ global?: boolean }>()
const cfg = defineModel<Config>()
const group = ref(0)
const saving = ref(false)
const saved = ref('')
const error = ref('')
type Field = {
  key: keyof Config
  label: string
  hint: string
  choices?: Record<string, string>
  min?: number
  max?: number
  global?: boolean
}
const sections: { name: string; icon: typeof Layers3; fields: Field[] }[] = [
  { name: '批次处理', icon: Layers3, fields: [
    { key: 'reviewOverview', label: '项目审查后的知识提案', hint: '仅控制自动生成的 OVERVIEW.md 待审阅卡。已有提案将保留。', choices: { 'when-clear': '有待审阅概览时跳过', each: '每次审查都提议', off: '不自动生成' } },
    { key: 'reviewBase', label: '隔离修复的起点', hint: '审查时有未提交改动或所选问题版本不一致时，使用目标分支。启动时可以更改。', choices: { target: '目标分支当前提交', review: '优先使用审查提交' } },
    { key: 'batchFailure', label: '单项暂停后', hint: '共用文件或依赖未完成的任务会继续等待。', choices: { continue: '继续无冲突的任务', pause: '暂停整批新任务' } },
    { key: 'pendingTestFiles', label: '待审批计划共用测试文件', hint: '仅用于共享分支中尚未写入的计划。源码和敏感文件仍需等待。', choices: { recheck: '串行处理，变更后再核对', reserve: '保留文件，等待审批' } },
    { key: 'testScope', label: '回归测试范围', hint: '验收要求增改测试时，自动纳入相关新测试、同名测试，以及同包内直接导入源码或与所在模块同名的 JS / TS 集成测试。敏感路径和已审批范围仍受保护。', choices: {
      related: '自动纳入相关测试', named: '仅新测试和同名测试', new: '只自动纳入新测试', ask: '额外测试先确认', strict: '严格按计划执行',
    } },
    { key: 'reviewRework', label: '主审要求返工', hint: '自动返工只重做责任步骤及依赖项，连续遇到同一问题会暂停。', choices: { auto: '自动返工并复验', manual: '暂停，交给我处理' } },
    { key: 'maxRework', label: '返工次数上限', hint: '设为 0 可关闭自动返工。', min: 0, global: true },
    { key: 'approval', label: '计划审批', hint: '单独控制开发计划。即使选择最高 CLI 权限，受限工具仍需人工审批。', choices: { conditional: '按风险审批', always: '始终审批', never: '仅强制审批项' }, global: true },
    { key: 'noChange', label: '审查修复没有改动', hint: '复核者需要给出已经修好或不适用的文件证据。', choices: { review: '独立只读复核', block: '暂停并检查' } },
    { key: 'noChecks', label: '没有自动验收命令', hint: '标为待补验时仍须人工验收，不会自动发布。', choices: { manual: '标记待人工补验', block: '暂停，等待补充检查' } },
  ] },
  { name: '验收环境', icon: FlaskConical, fields: [
    { key: 'selfCheck', label: '子 Agent 自检', hint: '限制子 Agent 的命令权限。验收器仍会执行项目检查。', choices: { none: '不执行命令', light: '轻量检查', full: '允许完整自检' }, global: true },
    { key: 'verificationQuestions', label: '子 Agent 请求代跑', hint: '仅允许原有测试、类型和静态检查脚本，结果返回原步骤。', choices: { delegate: '验收器自动执行', ask: '每次先问我' } },
    { key: 'stepChecks', label: '跨步骤类型错误', hint: '仅当报错文件都属于后续串行步骤时可延后处理，整卡交付前必须重验。', choices: { defer: '交给后续步骤修复', immediate: '当前步骤立即修复' } },
    { key: 'scriptAdditions', label: '补充验收命令', hint: '原有检查必须全部保留，且顺序不变。仅识别以 && 串联的简单检查命令。', choices: { ordered: '允许在中间补充', append: '仅允许追加到末尾' } },
    { key: 'install', label: '在工作树安装依赖', hint: '只对存在锁文件的工作树生效。', choices: { true: '自动安装', false: '不自动安装' }, global: true },
    { key: 'installPolicy', label: '依赖安装方式', hint: 'npm 和 pnpm 可优先复用本地缓存。两种方式都保留锁文件。', choices: { cached: '优先缓存', locked: '按包管理器默认方式' } },
    { key: 'refreshLock', label: '依赖刷新时机', hint: '仅在启用自动安装的隔离工作树中生效，不改动主目录的依赖。', choices: { changed: '锁文件变更后也刷新', lease: '只在领用工作树时' } },
    { key: 'testEnvironment', label: '测试环境', hint: '临时 MySQL 使用本机 Docker 的 mysql:8.0 镜像，为每轮验收提供空库和临时目录，结束后清理。', choices: { temporary: '每次新建临时目录', mysql8: '临时 MySQL 8', project: '沿用项目环境' } },
    { key: 'testSetup', label: '测试数据准备', hint: '使用已有的准备脚本。选择临时 MySQL 8 后，可在测试通过时用 prisma migrate status 核对迁移，生成脚本须带 --schema。', choices: { off: '由项目测试自行准备', prisma: '先生成 Prisma 客户端', 'prisma-status': '生成 Prisma 客户端并检查迁移', script: '先执行 test:setup', 'prisma-script': '生成 Prisma 并运行 test:setup' } },
  ] },
  { name: '时限与恢复', icon: TimerReset, fields: [
    { key: 'timeBudget', label: '执行时间计算', hint: '按轮计时会在手动重试和验收驳回后重置。等待人工答复的间隔不计时。', choices: { round: '每轮单独计时', cumulative: '整卡累计计时' } },
    { key: 'timeoutMinutes', label: '整卡时限（分钟）', hint: '与「编排与路由」中的组超时取较小值。', min: 1, global: true },
    { key: 'commandSeconds', label: '单条命令时限（秒）', hint: '适用于安装依赖与自动验收。', min: 1, global: true },
    { key: 'resumeSteps', label: '重试起点', hint: '继续前核对计划、代码版本和文件内容。发生变化时重新执行。', choices: { verified: '接着已核对的步骤', restart: '从第一步重新执行' } },
    { key: 'maxConcurrentChecks', label: '并发验收上限', hint: '所有项目的验收和依赖安装共享名额，范围 1 到 32。', min: 1, max: 32 },
    { key: 'minMemoryMB', label: '最低可用内存（MB）', hint: '内存不足时先等待。设为 0 可关闭此限制。', min: 0 },
  ] },
]
const fields = computed(() => sections[group.value]!.fields.filter(item => props.global || !item.global))
const endpoint = '/api/v1/collaboration/config'
async function load() {
  error.value = ''
  try { cfg.value = await request<Config>(endpoint) }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '无法加载验收策略' }
}
onMounted(() => { if (props.global) void load() })
async function update(field: Field, event: Event) {
  if (!cfg.value) return
  const input = event.target as HTMLInputElement | HTMLSelectElement
  const value = input.value
  const key = field.key
  const prior = cfg.value[key]
  saved.value = ''
  error.value = ''
  if (input instanceof HTMLInputElement && (!value || !input.checkValidity())) {
    error.value = field.label + '需为 ' + input.min + ' 到 ' + input.max + ' 之间的整数'
    input.value = String(prior)
    return
  }
  const next = typeof prior === 'boolean' ? value === 'true' : field.choices ? value : Number(value)
  if (next === prior) return
  const change = { [key]: next }
  if (!props.global) {
    Object.assign(cfg.value, change)
    return
  }
  saving.value = true
  try {
    cfg.value = await request<Config>(endpoint, { method: 'PATCH', body: JSON.stringify(change) })
    saved.value = '已保存'
  } catch (cause) {
    input.value = String(prior)
    error.value = cause instanceof Error ? cause.message : '保存未成功'
  } finally { saving.value = false }
}
</script>

<template>
  <section class="workflow-policies" aria-label="批次与验收">
    <header v-if="global" class="policy-header">
      <div><h3>批次与验收</h3><p>全局默认值。项目可在协同设置中单独调整。</p></div>
      <small role="status"><Check v-if="saved" :size="14" />{{ saving ? '保存中…' : saved }}</small>
    </header>
    <p v-if="error" class="policy-error" role="alert">{{ error }} <button v-if="!cfg" type="button" @click="load">重试</button></p>
    <template v-if="cfg">
      <nav aria-label="验收设置分类">
        <button v-for="(section,i) in sections" :key="section.name" type="button" :aria-pressed="i === group" @click="group = i">
          <component :is="section.icon" :size="15" />{{ section.name }}
        </button>
      </nav>
      <label v-for="field in fields" :key="field.key" class="policy-row">
        <span>{{ field.label }}<small>{{ field.hint }}</small></span>
        <span class="policy-control">
          <select v-if="field.choices" :aria-label="field.label" :disabled="saving" :value="String(cfg[field.key])" @change="update(field, $event)">
            <option v-for="(option, value) in field.choices" :key="value" :value="value" :disabled="value === 'prisma-status' && cfg.testEnvironment !== 'mysql8'">{{ option }}</option>
          </select>
          <ChevronDown v-if="field.choices" :size="14" />
          <input v-else :aria-label="field.label" type="number" step="1" :min="field.min" :max="field.max ?? 1000000"
            :disabled="saving" :value="String(cfg[field.key])" @change="update(field, $event)" />
        </span>
      </label>
    </template>
    <p v-else-if="!error">正在读取设置…</p>
  </section>
</template>

<style scoped>
.workflow-policies { container-type: inline-size; width:100%; min-width:0; color:var(--ink); --policy-green: #20644d }
.workflow-policies .policy-header { display:flex; align-items:flex-start; justify-content:space-between; margin-bottom:18px }
.policy-header small { color:var(--policy-green); display:flex; align-items:center; gap:4px; white-space:nowrap }
.policy-header h3 { font-size:16px; font-weight:600; line-height:1.45; margin:0 }
.policy-header p,.policy-row small { display:block; color:var(--ink-muted); font-size:12px; font-weight:400; line-height:1.6; margin:4px 0 0 }
.workflow-policies nav { display:flex; gap:3px; background:var(--surface, #f3f5f4); padding:4px; margin:0 0 6px; border-radius:10px }
.workflow-policies nav button { flex:1; display:flex; justify-content:center; align-items:center; gap:6px; padding:8px 3px; min-height:32px; border:0; border-radius:7px; font:inherit; font-size:13px; color:var(--ink-muted); background:transparent; cursor:pointer }
.workflow-policies nav button[aria-pressed=true] { background:var(--paper); color:var(--policy-green); box-shadow:0 1px 4px #13251f17; font-weight:600 }
.workflow-policies .policy-row { display:grid; grid-template-columns:minmax(0,1fr) minmax(158px, 34%); gap:19px; padding:14px 0; align-items:center; font-size:13px; line-height:1.45; font-weight:500; border-bottom:1px solid var(--line) }
.policy-row:last-child { border-bottom:0 }
.policy-control { display:block; position:relative; min-width:0 }
.policy-control svg { position:absolute; top:50%; transform:translateY(-50%); right:10px; color:var(--ink-muted); pointer-events:none }
.workflow-policies .policy-control :is(select,input) { width:100%; min-width:0; height:35px; padding:0 10px; border:1px solid var(--line); background:var(--paper); border-radius:8px; color:var(--ink); font-size:13px; font-weight:400; text-overflow:ellipsis }
.workflow-policies .policy-control select { padding-right:29px; appearance:none; cursor:pointer }
.workflow-policies :focus-visible { outline:2px solid var(--accent); outline-offset:2px }
.policy-error { color:var(--danger); font-size:13px }
@container (max-width:450px) {
  .workflow-policies .policy-row { grid-template-columns: minmax(0,1fr); gap:7px; padding:11px 0 }
  .workflow-policies nav button { font-size:12px }
  .workflow-policies nav svg { display:none }
}
</style>

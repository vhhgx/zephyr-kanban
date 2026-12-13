<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Network, Plus, RefreshCw, GitBranch } from '@lucide/vue'
import type { SystemState, SystemRepo, SystemModule } from '@zephyr-kanban/core'
import { request } from '../api/client.ts'
import { useBoardStore } from '../stores/board.ts'
import BaseDialog from './BaseDialog.vue'
import { phaseNames } from '../collaboration.ts'
import RegressionPanel from './RegressionPanel.vue'
import IntegrationPanel from './IntegrationPanel.vue'
import RefactorPanel from './RefactorPanel.vue'

const props = defineProps<{ initial: string }>()
defineEmits<{ close: [] }>()
const store = useBoardStore()
const projectId = ref(props.initial)
const data = ref<SystemState>()
const tabs = ['仓库与模块', '跨仓库开发', '技术栈与联调', '团队规范与重构', '回归证据']
const tab = ref(0),
  busy = ref(false),
  error = ref(''),
  notice = ref('')
const cards = computed(() => (store.board?.cards ?? []).filter((c) => c.projectId === projectId.value))
const card = (id: string) => cards.value.find((c) => c.id === id)
const repoName = (id: string) => data.value?.repos.find((m) => m.id === id)?.name
const moduleName = (id: string) => data.value?.modules.find((m) => m.id === id)?.name
const features = computed(() =>
  cards.value.filter(
    (c) =>
      c.type === 'feature' &&
      c.columnKey === 'ready' &&
      !data.value?.plans.some((p) => p.featureId === c.id) &&
      !c.tags.includes('重构'),
  ),
)
const title = ref(''),
  description = ref(''),
  feature = ref(''),
  selected = ref<string[]>([]),
  provider = ref(''),
  contract = ref(true),
  migration = ref(false)
const rework = ref<Record<string, { moduleId: string; feedback: string }>>({})
function draft(id: string) {
  return (rework.value[id] ??= { moduleId: '', feedback: '' })
}
function attribute(featureId: string) {
  void perform(async () => {
    rework.value[featureId] = await run('attribute', { featureId, evidence: draft(featureId).feedback })
  }, '请核对责任模块和返工要求，确认后再生成返工卡')
}
const location = ref(''),
  impact = ref<string[]>([])
const repository = ref<Partial<SystemRepo>>({})
const poolOverride = ref(false),
  poolSize = ref(0),
  maxSize = ref(3),
  worktree = ref('auto')
const module = ref<Partial<SystemModule>>({})
const owners = ref(''),
  editor = ref(''),
  ownerOptions = ref<{ pattern: string; owners: string[] }[]>([])
async function run(action: string, input: Record<string, unknown> = {}) {
  const id = projectId.value
  const result = await request<any>('/api/v1/admin/systems/' + encodeURIComponent(id) + '/' + action, {
    method: 'POST',
    body: JSON.stringify(input),
  })
  if (action !== 'state' && !action.endsWith('.state') && action !== 'owners' && action !== 'impact')
    await store.refresh()
  return result
}
async function refresh() {
  const id = projectId.value
  const result = (await run('state')) as SystemState
  if (id !== projectId.value) return
  data.value = result
  location.value = result.location
}
async function perform(fn: () => Promise<void>, message = '') {
  if (busy.value) return
  error.value = ''
  notice.value = ''
  busy.value = true
  try {
    await fn()
    notice.value = message
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
function change(action: string, input: Record<string, unknown>, message = '已保存') {
  void perform(async () => {
    await run(action, input)
    await refresh()
    editor.value = ''
    if (action === 'rework') delete rework.value[String(input.featureId)]
    if (action === 'split') {
      feature.value = ''
      impact.value = []
    }
  }, message)
}
function editRepo(repo?: SystemRepo) {
  repository.value = repo ? { ...repo } : { path: '', name: '', devBranch: null, isPrimary: false }
  poolOverride.value = !!repo?.pool
  poolSize.value = repo?.pool?.poolSize ?? 0
  maxSize.value = repo?.pool?.maxSize ?? 3
  worktree.value = repo?.pool?.worktree ?? 'auto'
  editor.value = 'repo'
}
function editModule(repoId: string, m?: SystemModule) {
  module.value = m ? { ...m } : { repoId, subPath: '.', role: 'fullstack' }
  owners.value = m?.owners.join(', ') ?? ''
  ownerOptions.value = []
  editor.value = 'module'
}
function remove(kind: string, id: string) {
  if (window.confirm('解除登记后将无法在看板选择此项。保留磁盘文件，继续吗？')) change(kind, { id }, '已解除登记')
}
function create(type: 'feature' | 'task' = 'feature') {
  void perform(
    async () => {
      const item = await store.createCard({
        projectId: projectId.value,
        type,
        title: title.value,
        body: description.value,
        repoScope: selected.value,
      })
      feature.value = type === 'feature' ? (item?.id ?? '') : ''
      title.value = ''
      description.value = ''
    },
    type === 'feature' ? '已新建功能卡' : '已新建模块任务',
  )
}
watch(
  projectId,
  () => {
    data.value = undefined
    selected.value = []
    feature.value = ''
    editor.value = ''
    tab.value = 0
    void perform(refresh)
  },
  { immediate: true },
)
watch(feature, () => {
  selected.value = [...(card(feature.value)?.repoScope ?? [])]
  impact.value = []
})
watch(selected, () => {
  impact.value = []
  if (!selected.value.includes(provider.value)) provider.value = ''
})
watch(tab, () => {
  error.value = ''
  notice.value = ''
  editor.value = ''
})
</script>
<template>
  <BaseDialog title="多仓库与重构" content-class="system-dialog" @close="$emit('close')">
    <div class="sys-tools">
      <select v-model="projectId" :disabled="busy" aria-label="业务项目">
        <option v-for="p in store.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <button
        type="button"
        :disabled="busy"
        @click="
          perform(async () => {
            await store.refresh()
            await refresh()
          })
        "
      >
        <RefreshCw :size="14" /> 刷新
      </button>
      <span v-if="data">{{ data.repos.length }} 个仓库 · {{ data.modules.length }} 个模块</span>
    </div>
    <nav class="sys-tabs" aria-label="系统功能">
      <button v-for="(t, i) in tabs" :key="t" :aria-pressed="i === tab" @click="tab = i">{{ t }}</button>
    </nav>
    <div v-if="error" role="alert" class="sys-error">{{ error }}</div>
    <div v-if="busy || notice" role="status" class="sys-notice">{{ busy ? '处理中…' : notice }}</div>
    <div v-if="data" class="sys-body">
      <fieldset v-if="tab < 2" class="sys-fields" :disabled="busy">
        <template v-if="tab === 0">
          <div class="sys-row">
            <h3>项目仓库</h3>
            <button @click="editRepo()"><Plus :size="14" />添加仓库</button>
          </div>
          <form
            v-if="editor === 'repo'"
            class="sys-box sys-grid"
            @submit.prevent="
              change('saveRepo', { ...repository, pool: poolOverride ? { poolSize, maxSize, worktree } : null })
            "
          >
            <label>仓库名称<input v-model="repository.name" required /></label>
            <label>本机 Git 根目录<input v-model="repository.path" :disabled="!!repository.id" required /></label>
            <label>开发分支<input v-model="repository.devBranch" placeholder="自动识别" /></label>
            <label class="sys-check"><input v-model="repository.isPrimary" type="checkbox" />主仓库</label>
            <label class="sys-check"><input v-model="poolOverride" type="checkbox" />单独设置工作树池</label>
            <template v-if="poolOverride">
              <label
                >工作树策略<select v-model="worktree">
                  <option value="auto">自动</option>
                  <option value="confirm">按启动选项</option>
                  <option value="off">关闭</option>
                </select></label
              >
              <label>常驻槽位<input type="number" v-model.number="poolSize" min="0" :max="maxSize" /></label>
              <label>槽位上限<input type="number" v-model.number="maxSize" min="1" max="32" /></label>
            </template>
            <div class="sys-row">
              <button class="sys-primary">保存仓库</button><button type="button" @click="editor = ''">取消</button>
            </div>
          </form>
          <section v-for="r in data.repos" :key="r.id" class="sys-box">
            <div class="sys-row">
              <GitBranch :size="16" /><strong>{{ r.name }}</strong
              ><small v-if="r.isPrimary">主仓库</small><span>{{ r.devBranch || '自动识别分支' }}</span>
              <button @click="editRepo(r)">编辑</button><button @click="editModule(r.id)">添加模块</button
              ><button v-if="r.id !== projectId && !r.isPrimary" @click="remove('removeRepo', r.id)">移除</button>
            </div>
            <p>
              {{ r.path }} ·
              {{ r.pool ? '工作树池 ' + r.pool.poolSize + ' / ' + r.pool.maxSize : '沿用项目工作树策略' }}
            </p>
            <div v-for="m in data.modules.filter((m) => m.repoId === r.id)" :key="m.id" class="sys-row sys-line">
              <b>{{ m.name }}</b><code>{{ m.subPath }}</code
              ><small>{{ m.role }}</small>
              <span>{{ m.owners.join('、') || '未指定负责人' }} · {{ m.adapter || '默认 CLI' }} {{ m.model }}</span>
              <button @click="editModule(r.id, m)">编辑模块</button>
              <button
                v-if="data.modules.filter((item) => item.repoId === r.id).length > 1"
                @click="remove('removeModule', m.id)"
              >
                移除
              </button>
            </div>
            <form
              v-if="editor === 'module' && module.repoId === r.id"
              class="sys-grid"
              @submit.prevent="change('saveModule', { ...module, owners: owners.split(/[,，\s]+/).filter(Boolean) })"
            >
              <label>模块名称<input v-model="module.name" required /></label>
              <label>仓库相对目录<input v-model="module.subPath" required /></label>
              <label
                >模块角色<select v-model="module.role">
                  <option v-for="role in data.roles" :key="role">{{ role }}</option>
                </select></label
              >
              <label>负责人<input v-model="owners" placeholder="多位用逗号分隔" /></label>
              <label>执行器<input v-model="module.adapter" placeholder="默认 CLI" /></label>
              <label>模型<input v-model="module.model" placeholder="跟随执行器" /></label>
              <div class="sys-row">
                <button
                  type="button"
                  @click="
                    perform(async () => {
                      ownerOptions = await run('owners', { repoId: r.id })
                    })
                  "
                >
                  读取 CODEOWNERS
                </button>
                <button v-for="(o, i) in ownerOptions" :key="i" type="button" @click="owners = o.owners.join(', ')">
                  {{ o.pattern }} · {{ o.owners.join(' ') }}
                </button>
              </div>
              <div class="sys-row">
                <button class="sys-primary">保存模块</button><button type="button" @click="editor = ''">取消</button>
              </div>
            </form>
          </section>
          <h3>系统级资料</h3>
          <p>{{ data.directory }}</p>
          <div class="sys-row">
            <select v-model="location" aria-label="系统资料存放位置">
              <option value="primary">跟随主仓库</option>
              <option v-for="r in data.repos" :key="r.id" :value="r.id">{{ r.name }}</option>
              <option value="local">本机目录（团队无法共享）</option>
            </select>
            <button
              :disabled="location === data.location"
              @click="change('location', { location }, '资料已复制并校验，旧文件保留')"
            >
              迁移并校验
            </button>
          </div>
        </template>
        <template v-else>
          <h3>按模块拆分功能</h3>
          <label
            >待开发功能<select v-model="feature">
              <option value="">新建功能卡</option>
              <option v-for="f in features" :key="f.id" :value="f.id">#{{ f.cardNumber }} {{ f.title }}</option>
            </select></label
          >
          <template v-if="!feature"
            ><input v-model.trim="title" aria-label="功能名称" placeholder="功能名称" /><textarea
              v-model="description"
              aria-label="功能描述"
              placeholder="说明目标、涉及的接口与验收标准"
            ></textarea>
          </template>
          <div class="sys-grid">
            <label v-for="m in data.modules" :key="m.id" class="sys-check"
              ><input v-model="selected" type="checkbox" :value="m.id" />{{ repoName(m.repoId) }} / {{ m.name }} ·
              {{ m.role }}</label
            >
          </div>
          <div class="sys-row">
            <label class="sys-check"><input type="checkbox" v-model="contract" />先定义契约</label>
            <label class="sys-check"><input type="checkbox" v-model="migration" />需要数据库迁移</label>
            <select v-if="contract || migration" v-model="provider" aria-label="契约提供方">
              <option value="">自动选择提供方</option>
              <option v-for="m in data.modules.filter((m) => selected.includes(m.id))" :key="m.id" :value="m.id">
                {{ m.name }}
              </option>
            </select>
          </div>
          <div class="sys-row">
            <button v-if="!feature" :disabled="!title" @click="create()">创建功能</button>
            <button v-if="!feature" :disabled="!title || selected.length !== 1" @click="create('task')">
              创建单模块任务
            </button>
            <button
              :disabled="!selected.length"
              @click="
                perform(async () => {
                  impact = await run('impact', { modules: selected })
                })
              "
            >
              <Network :size="14" />分析影响范围
            </button>
            <button
              class="sys-primary"
              :disabled="!feature || !impact.length"
              @click="
                change(
                  'split',
                  { featureId: feature, modules: selected, contract, migration, providerId: provider },
                  '已生成任务和联调卡，尚未开始执行',
                )
              "
            >
              按影响范围拆卡
            </button>
          </div>
          <p v-if="impact.length">涉及 {{ impact.map(moduleName).join('、') }}</p>
          <section class="sys-box" v-for="p in data.plans" :key="p.featureId">
            <div class="sys-row">
              <h3>{{ card(p.featureId)?.title }}</h3>
              <button
                v-if="['ready', 'dev'].includes(card(p.featureId)?.columnKey || '')"
                @click="change('start', { cardId: p.featureId }, '已调度可执行的任务')"
              >
                启动待开发任务
              </button>
            </div>
            <details
              v-if="
                card(p.featureId)?.columnKey === 'dev' &&
                p.cardIds.every(
                  (id) =>
                    card(id)?.phase === 'merged' ||
                    (card(id)?.type === 'integration' &&
                      card(id)?.columnKey === 'dev' &&
                      ['waiting', 'blocked'].includes(card(id)?.phase || '')),
                )
              "
            >
              <summary>按模块返工并重新联调</summary>
              <div class="sys-row">
                <button
                  v-if="p.cardIds.some((id) => card(id)?.type === 'integration' && card(id)?.phase === 'blocked')"
                  @click="attribute(p.featureId)"
                >
                  分析失败归属
                </button>
                <select v-model="draft(p.featureId).moduleId" aria-label="返工模块">
                  <option value="">选择返工模块</option>
                  <option v-for="id in p.modules" :key="id" :value="id">{{ moduleName(id) }}</option>
                </select>
                <input
                  v-model.trim="draft(p.featureId).feedback"
                  placeholder="返工要求或脱敏后的报错信息"
                  aria-label="返工要求"
                />
                <button
                  :disabled="!draft(p.featureId).feedback || !p.modules.includes(draft(p.featureId).moduleId)"
                  @click="
                    change(
                      'rework',
                      { featureId: p.featureId, ...draft(p.featureId) },
                      '已生成待开发返工卡，合并后将重新联调',
                    )
                  "
                >
                  生成返工卡
                </button>
              </div>
            </details>
            <p>发布顺序 {{ p.releaseOrder.map(moduleName).join(' → ') }}</p>
            <div v-for="id in p.cardIds" :key="id" class="sys-row sys-line">
              <strong>#{{ card(id)?.cardNumber }} {{ card(id)?.title || '已归档' }}</strong
              ><span>{{ card(id)?.gitBranch }}</span
              ><small>{{
                card(id)?.phase
                  ? phaseNames[card(id)!.phase!]
                  : store.board?.columns.find((c) => c.key === card(id)?.columnKey)?.name
              }}</small>
            </div>
          </section>
        </template>
      </fieldset>
      <IntegrationPanel
        v-if="tab === 2"
        :key="projectId"
        :project-id="projectId"
        :cards="cards"
        :modules="data.modules"
        :run="run"
      />
      <RegressionPanel
        v-if="tab === 4"
        :key="projectId"
        :project-id="projectId"
        :cards="cards"
        :modules="data.modules"
        :run="run"
      />
      <RefactorPanel
        v-if="tab === 3"
        :key="projectId"
        :project-id="projectId"
        :cards="cards"
        :modules="data.modules"
        :run="run"
      />
    </div>
  </BaseDialog>
</template>
<style>
.dialog-content.system-dialog {
  display: flex;
  flex-direction: column;
  width: min(1024px, calc(100vw - 24px));
  max-height: calc(100dvh - 32px);
  overflow: hidden;
  color: var(--ink);
  font-size: 13px;
}
.system-dialog .sys-body {
  overflow: auto;
  min-height: 0;
  padding: 4px 16px 18px;
}
.system-dialog .sys-fields {
  display: grid;
  min-width: 0;
  gap: 12px;
  padding: 0;
  border: 0;
  margin: 0;
}
.system-dialog :is(.sys-row, .sys-tools, .sys-tabs, .sys-check) {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.system-dialog .sys-tools,
.system-dialog .sys-tabs {
  padding: 6px 16px;
}
.system-dialog .sys-tabs {
  border-bottom: 1px solid var(--line-strong);
  margin-bottom: 8px;
}
.system-dialog :is(.sys-row span, .sys-row h3, .sys-tools span) {
  flex: 1;
}
.system-dialog :is(.sys-fields, .sys-tools, .sys-tabs) :is(button, select, input:not([type='checkbox']), textarea) {
  border: 1px solid var(--line-strong);
  background: var(--paper);
  border-radius: 7px;
  color: inherit;
  padding: 7px 10px;
  font: inherit;
  min-width: 0;
  max-width: 100%;
}
.system-dialog :is(.sys-fields, .sys-tools, .sys-tabs) button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}
.system-dialog .sys-tabs button {
  border-color: transparent;
}
.system-dialog :is(.sys-tabs button[aria-pressed='true'], small, .sys-row .sys-primary) {
  background: var(--accent-soft);
  color: var(--accent);
}
.system-dialog button:disabled {
  opacity: 0.5;
  cursor: default;
}
.system-dialog .sys-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr));
  gap: 10px;
  margin: 8px 0;
}
.system-dialog .sys-fields label:not(.sys-check) {
  display: grid;
  gap: 5px;
}
.system-dialog .sys-box {
  border: 1px solid var(--line-strong);
  padding: 12px;
  border-radius: 10px;
  min-width: 0;
}
.system-dialog .sys-line {
  border-top: 1px solid var(--line-strong);
  padding: 9px 0;
}
.system-dialog :is(.sys-error, .sys-notice) {
  margin: 6px 16px;
  padding: 10px;
  border-radius: 8px;
  background: var(--accent-soft);
}
.system-dialog .sys-error {
  color: #ba4433;
}
.system-dialog :is(p, h3) {
  margin: 5px 0;
  overflow-wrap: anywhere;
}
.system-dialog small {
  border-radius: 5px;
  padding: 4px 7px;
}
.system-dialog :is(p, .sys-tools span, .sys-line span) {
  color: var(--ink-muted);
  overflow-wrap: anywhere;
}
</style>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Card, SystemModule } from '@zephyr-kanban/core'
const props = defineProps<{
  projectId: string
  modules: readonly SystemModule[]
  cards: readonly Card[]
  run: (action: string, input?: Record<string, unknown>) => Promise<any>
}>()
type Edge = { from: string; to: string; kind: string; detail: string; locations?: string[] }
type Impact = { id: string; depth: number; owners: string[]; locations: string[] }
type Target = { base: string; version: string; confirmed: string }
type Mode = 'local' | 'remote' | 'hybrid'
type Trial = {
  profile: { stack: string; gaps: string[] }
  fingerprint: string
  passed: boolean
  results: { command: string; duration: number; exitCode: number; message: string }[]
}
type State = {
  active: string[]
  kinds: string[]
  edges: Edge[]
  suggestions: Edge[]
  modules: {
    id: string
    revision: string
    adopted?: Trial
    tested?: Trial
    stale: boolean
    snapshot?: { revision: string }
    versions: { revision: string; version: string; createdAt: number }[]
    clients: string[]
    bindings: { clientId: string; version: string; revision: string }[]
  }[]
  config: {
    mode: Mode
    shared: Record<string, string>
    minimumMobile: string
    tagged: boolean
    runner: string
    targets: Record<string, Target>
    seed: string[]
    cleanup: string[]
    e2e: string[]
  }
  report?: { message: string; duration: number }
}
const tabs = ['技术栈', '模块关系', '契约', '联调']
const names: Record<string, string> = {
  http: 'HTTP',
  'lib-dependency': '公共库',
  rpc: 'RPC',
  message: '消息',
  'gateway-route': '网关路由',
  'mf-mount': '微前端',
  database: '数据库',
}
const modes = { local: '本地', remote: '远程测试环境', hybrid: '混合' }
const data = ref<State>(),
  tab = ref(tabs[0]),
  moduleId = ref(''),
  cardId = ref(''),
  callerId = ref(''),
  mode = ref<Mode>('local')
const selected = computed(() => props.modules.find((m) => m.id === moduleId.value))
const current = computed(() => data.value?.modules.find((m) => m.id === moduleId.value))
const choice = computed(() =>
  props.cards.filter((c) =>
    tab.value === '联调'
      ? c.type === 'integration'
      : tab.value === '契约'
        ? c.repoScope?.includes(moduleId.value)
        : true,
  ),
)
const proposals = ref<Edge[]>([])
const selectedEdge = ref<Edge>()
const impacts = ref<Impact[]>([])
const mobile = ref(''),
  mobileVersion = ref(''),
  version = ref(''),
  compared = ref('')
const activeId = ref(''),
  cancelling = ref(false)
const activeRuns = computed(() => [...new Set([...(data.value?.active ?? []), activeId.value].filter(Boolean))])
const left = computed(() => proposals.value.filter((e) => e.to === moduleId.value))
const right = computed(() => proposals.value.filter((e) => e.from === moduleId.value))
const activeLabel = (key: string) =>
  key.startsWith('trial:')
    ? name(key.slice(6)) + ' 的档案试运行'
    : '联调 #' + (props.cards.find((c) => c.id === key)?.cardNumber ?? key.slice(0, 8))
async function cancel(runId: string) {
  cancelling.value = true
  try {
    await invoke('cancel', { runId })
    if (!busy.value) await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    cancelling.value = false
  }
}
const related = computed(() => props.cards.filter((c) => c.repoScope?.includes(moduleId.value)))
const consumers = computed(() =>
  props.modules.filter((m) =>
    data.value?.edges.some((e) => e.to === moduleId.value && e.from === m.id && e.kind === 'http'),
  ),
)
const profile = ref(''),
  testOnly = ref(false),
  busy = ref(false),
  result = ref(''),
  error = ref('')
const changes = ref<{ before?: { hash: string }; after: { hash: string }; changes: { breaking: string[] } }>()
const commands = ref({ seed: '', e2e: '', cleanup: '', shared: '' })
const labels = { seed: '种子数据', e2e: '联调测试', cleanup: '清理数据', shared: '微前端共享依赖' }
const stringify = (v: unknown) => JSON.stringify(v, null, 2)
const name = (id: string) => props.modules.find((m) => m.id === id)?.name ?? '模块已移除'
async function guard(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  result.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    activeId.value = ''
    busy.value = false
  }
}
function invoke(action: string, extra: Record<string, unknown> = {}) {
  return props.run('integration.' + action, { moduleId: moduleId.value, cardId: cardId.value, ...extra })
}
function editor() {
  const m = current.value
  profile.value = stringify(m?.tested?.profile ?? m?.adopted?.profile ?? null)
  changes.value = undefined
  impacts.value = []
  selectedEdge.value = undefined
  version.value = m?.versions[0]?.revision ?? ''
  compared.value = ''
  mobile.value = m?.clients[0] ?? ''
  mobileVersion.value = data.value?.config.minimumMobile ?? ''
  callerId.value = ''
  result.value = ''
  error.value = ''
}
async function load() {
  const state: State = await invoke('state')
  data.value = state
  mode.value = state.config.mode
  proposals.value = structuredClone(state.edges)
  for (const m of props.modules) {
    state.config.targets[m.id] ??= { base: '', version: '', confirmed: '' }
  }
  for (const k of Object.keys(commands.value) as (keyof typeof commands.value)[])
    commands.value[k] = JSON.stringify(state.config[k])
  editor()
}
watch(
  () => [props.projectId, ...props.modules.map((m) => m.id)].join(':'),
  () => {
    if (!selected.value) moduleId.value = props.modules[0]?.id ?? ''
    void guard(load)
  },
  { immediate: true },
)
watch(moduleId, editor)
watch([tab, moduleId], () => {
  cardId.value = ''
  result.value = ''
  error.value = ''
  changes.value = undefined
})
watch(cardId, () => {
  changes.value = undefined
})
function act(action: string) {
  void guard(async () => {
    if (action === 'detect' || action === 'propose') {
      profile.value = stringify(await invoke(action))
      return
    }
    if (action === 'discover' || action === 'enrich') {
      selectedEdge.value = undefined
      proposals.value = await invoke(action, action === 'enrich' ? { edges: proposals.value } : {})
      result.value = '识别结果尚未生效，请检查后确认。'
      return
    }
    if (action === 'impact') {
      impacts.value = await invoke(action)
      if (!impacts.value.length) result.value = '已确认的拓扑中没有受影响的下游模块。'
      return
    }
    if (action === 'history') {
      result.value = stringify((await invoke(action, { revision: version.value, to: compared.value })).changes)
      return
    }
    if (action === 'compare') {
      changes.value = await invoke(action)
      result.value = stringify(changes.value?.changes)
      return
    }
    if (action === 'test') {
      activeId.value = cardId.value
      const response = await props.run('integrate', { cardId: cardId.value, mode: mode.value })
      await load()
      result.value = response?.message ?? '已提交联调'
      return
    }
    let extra: Record<string, unknown> = {}
    if (action === 'topology') extra = { edges: proposals.value }
    if (action === 'trial') {
      activeId.value = 'trial:' + moduleId.value
      extra = { profile: JSON.parse(profile.value) }
    }
    if (action === 'bindMobile') {
      if (!window.confirm('确认此提交包含客户端 ' + mobileVersion.value + ' 所依赖的契约？版本绑定后不可覆盖。')) return
      extra = { clientId: mobile.value, version: mobileVersion.value, revision: version.value }
    }
    if (action === 'adopt') extra = { fingerprint: current.value?.tested?.fingerprint }
    if (action === 'exception')
      extra = { confirmed: true, from: changes.value?.before?.hash, to: changes.value?.after.hash }
    if (action === 'client') extra = { callerId: callerId.value }
    if (action === 'config' && data.value) {
      const config = {
        ...data.value.config,
        targets: Object.fromEntries(
          Object.entries(data.value.config.targets).filter(
            ([id, v]) => v.base && props.modules.some((m) => m.id === id),
          ),
        ),
      }
      for (const k of Object.keys(commands.value) as (keyof typeof commands.value)[])
        config[k] = JSON.parse(commands.value[k])
      extra = { config, testOnly: testOnly.value }
    }
    const output = await invoke(action, extra)
    await load()
    result.value = ['client', 'library', 'consumers'].includes(action)
      ? stringify(output)
      : action === 'trial'
        ? '试运行结束，请查看命令结果。'
        : '已保存'
  })
}
function add() {
  const from = selected.value,
    to = props.modules.find((m) => m.id !== from?.id)
  if (from && to) proposals.value.push({ from: from.id, to: to.id, kind: 'http', detail: '' })
}
</script>
<template>
  <section class="integration-panel">
    <nav>
      <button v-for="item in tabs" :key="item" :class="{ chosen: tab === item }" :disabled="busy" @click="tab = item">
        {{ item }}
      </button>
    </nav>
    <p role="alert" v-if="error">{{ error }}</p>
    <p v-if="busy" role="status">正在处理…</p>
    <div class="row" v-if="activeRuns.length">
      <button v-for="key in activeRuns" :key="key" :disabled="cancelling" @click="cancel(key)">
        停止{{ activeLabel(key) }}
      </button>
    </div>
    <fieldset v-if="data" :disabled="busy">
      <div class="row">
        <label v-if="tab !== '联调'"
          >模块
          <select v-model="moduleId">
            <option v-for="m in modules" :key="m.id" :value="m.id">{{ m.name }} · {{ m.role }}</option>
          </select></label
        >
        <label
          >{{ tab === '联调' ? '联调卡' : '关联卡片' }}
          <select v-model="cardId">
            <option value="">{{ tab === '契约' ? '当前工作目录' : '请选择卡片' }}</option>
            <option v-for="c in choice" :key="c.id" :value="c.id">#{{ c.cardNumber }} {{ c.title }}</option>
          </select></label
        >
      </div>
      <template v-if="tab === '技术栈'">
        <p>
          当前档案 · {{ current?.adopted?.profile.stack ?? '尚未采用' }}
          {{ current?.stale ? ' · 构建文件已变化，需重新试运行' : '' }}
        </p>
        <div class="row">
          <button @click="act('detect')">从文件识别</button
          ><button :disabled="!cardId" @click="act('propose')">Agent 只读补全</button>
        </div>
        <label
          >档案（命令使用参数数组，启动端口使用 {port}）<textarea v-model="profile" rows="12" spellcheck="false" />
        </label>
        <p>请逐条检查命令。试运行会在所选模块执行这些命令，并在检查健康状态后停止服务。</p>
        <div class="row">
          <button @click="act('trial')" :disabled="!profile || profile === 'null'">试运行</button
          ><button
            class="chosen"
            :disabled="!current?.tested?.passed || profile !== stringify(current.tested.profile)"
            @click="act('adopt')"
          >
            确认采用
          </button>
        </div>
        <template v-if="current?.tested">
          <p v-for="gap in current.tested.profile.gaps" :key="gap">{{ gap }}</p>
          <details v-for="r in current.tested.results" :key="r.command" :open="r.exitCode !== 0">
            <summary>{{ r.exitCode === 0 ? '通过' : '失败' }} · {{ r.command }} · {{ r.duration }} ms</summary>
            <pre>{{ r.message }}</pre>
          </details>
        </template>
      </template>
      <template v-else-if="tab === '模块关系'">
        <p>消息关系从生产者指向消费者，其他关系从调用方指向提供方。确认后用于影响分析和发布排序。</p>
        <div class="row">
          <button @click="act('discover')">重新识别</button
          ><button @click="act('enrich')" :disabled="!cardId">Agent 补全当前模块</button
          ><button @click="add" :disabled="modules.length < 2">添加依赖</button
          ><button v-if="data.suggestions.length" @click="proposals = data.suggestions.map((e) => ({ ...e }))">
            查看合并后建议</button
          ><button class="chosen" @click="act('topology')">确认拓扑</button>
        </div>
        <p v-if="!proposals.length">尚未配置模块依赖</p>
        <div class="network" v-else>
          <div class="tree" aria-label="当前模块拓扑">
            <div class="incoming">
              <strong>调用方 / 生产者</strong>
              <button v-for="(e, i) in left" :key="i" :aria-pressed="e === selectedEdge" @click="selectedEdge = e">
                {{ name(e.from) }}<small>{{ names[e.kind] }}</small>
              </button>
              <span v-if="!left.length">无</span>
            </div>
            <div class="focus">
              <b>{{ selected?.name }}</b>
              <small>{{ selected?.role }}</small>
              <small>{{ selected?.owners.join('、') }}</small>
            </div>
            <div class="outgoing">
              <strong>提供方 / 消费者</strong>
              <button v-for="(e, i) in right" :key="i" :aria-pressed="e === selectedEdge" @click="selectedEdge = e">
                {{ name(e.to) }}<small>{{ names[e.kind] }}</small>
              </button>
              <span v-if="!right.length">无</span>
            </div>
          </div>
        </div>
        <div class="edge" v-if="selectedEdge">
          <div class="row">
            <button @click="moduleId = selectedEdge.from">{{ name(selectedEdge.from) }}</button> →
            {{ names[selectedEdge.kind] }} →
            <button @click="moduleId = selectedEdge.to">{{ name(selectedEdge.to) }}</button>
          </div>
          <p>{{ selectedEdge.detail }}</p>
          <code v-for="loc in selectedEdge.locations" :key="loc">{{ loc }}</code>
          <p
            v-for="c in cards.filter((c) =>
              c.repoScope?.some((id) => id === selectedEdge?.from || id === selectedEdge?.to),
            )"
            :key="c.id"
          >
            #{{ c.cardNumber }} {{ c.title }}
          </p>
        </div>
        <button @click="act('impact')">按已确认拓扑分析影响范围</button>
        <details v-for="item in impacts" :key="item.id" open>
          <summary>
            {{ name(item.id) }} · {{ item.depth === 1 ? '直接影响' : '间接影响 · 第 ' + item.depth + ' 层' }} ·
            {{ item.owners.join('、') }}
          </summary>
          <code v-for="location in item.locations" :key="location">{{ location }}</code>
        </details>
        <div v-for="(edge, i) in proposals" :key="i" class="link row">
          <select v-model="edge.from" :aria-label="edge.kind === 'message' ? '生产者' : '调用方'">
            <option v-for="m in modules" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select>
          <span>→</span>
          <select v-model="edge.to" :aria-label="edge.kind === 'message' ? '消费者' : '提供方'">
            <option v-for="m in modules" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select>
          <select v-model="edge.kind" aria-label="关系">
            <option v-for="kind in data.kinds" :key="kind" :value="kind">{{ names[kind] }}</option>
          </select>
          <input v-model="edge.detail" aria-label="依据" placeholder="调用位置或说明" />
          <button @click="proposals.splice(i, 1)">移除</button>
        </div>
        <h4>调用方</h4>
        <button
          v-for="e in data.edges.filter((e) => e.to === moduleId)"
          :key="e.from + e.kind"
          @click="moduleId = e.from"
        >
          {{ name(e.from) }} · {{ names[e.kind] }}
        </button>
        <h4>关联卡片</h4>
        <p v-for="c in related" :key="c.id">#{{ c.cardNumber }} {{ c.title }}</p>
      </template>
      <template v-else-if="tab === '契约'">
        <p>
          当前提交 {{ current?.revision.slice(0, 10) }} · 契约基线
          {{ current?.snapshot?.revision.slice(0, 10) ?? '尚未建立' }}
        </p>
        <div class="row">
          <button :disabled="!!current?.snapshot" @click="act('baseline')">建立契约基线</button
          ><button @click="act('compare')">对比变更</button>
        </div>
        <button v-if="changes?.before && changes.changes.breaking.length && cardId" @click="act('exception')">
          已核对调用方与客户端兼容性，批准本次变更
        </button>
        <template v-if="current?.versions.length">
          <h4>版本快照</h4>
          <div class="row">
            <select v-model="version" aria-label="基准提交">
              <option v-for="v in current.versions" :key="v.revision" :value="v.revision">
                {{ v.revision.slice(0, 10) }} · {{ new Date(v.createdAt).toLocaleDateString() }}
              </option>
            </select>
            →
            <select v-model="compared" aria-label="对比提交">
              <option value="">最新提交</option>
              <option v-for="v in current.versions" :key="v.revision" :value="v.revision">
                {{ v.revision.slice(0, 10) }}
              </option>
            </select>
            <button @click="act('history')">比较版本</button>
          </div>
          <template v-if="current.clients.length">
            <h4>客户端兼容性</h4>
            <p>将基准提交绑定到已发布的客户端版本。合并前会检查最低支持版本所依赖的契约。</p>
            <div class="row">
              <select v-model="mobile" aria-label="客户端">
                <option v-for="id in current.clients" :key="id" :value="id">{{ name(id) }}</option>
              </select>
              <input v-model="mobileVersion" placeholder="客户端版本" aria-label="客户端版本" />
              <button @click="act('bindMobile')" :disabled="!mobileVersion">绑定版本</button>
            </div>
            <p v-for="b in current.bindings" :key="b.clientId + b.version">
              {{ name(b.clientId) }} {{ b.version }} → {{ b.revision.slice(0, 10) }}
            </p>
          </template>
        </template>
        <h4>生成请求函数与 Mock</h4>
        <div class="row">
          <select v-model="callerId" aria-label="生成到调用方">
            <option value="">选择 HTTP 调用方</option>
            <option v-for="m in consumers" :key="m.id" :value="m.id">{{ m.name }}</option></select
          ><button @click="act('client')" :disabled="!callerId">写入调用方 .zephyr/generated</button>
        </div>
        <div v-if="selected?.role === 'shared-lib'" class="row">
          <button @click="act('consumers')">本地链接并检查使用方</button
          ><button @click="act('library')">检查 npm 版本并创建升级任务</button>
        </div>
      </template>
      <template v-else>
        <div class="row">
          <select v-model="mode" aria-label="本次模式">
            <option v-for="(label, key) in modes" :key="key" :value="key">{{ label }}</option></select
          ><button @click="act('test')" :disabled="!cardId">执行联调</button>
        </div>
        <p v-if="data.report">上次联调 · {{ data.report.message }}（{{ data.report.duration }} ms）</p>
        <h4>项目联调设置</h4>
        <div class="row">
          <label
            >默认模式
            <select v-model="data.config.mode">
              <option v-for="(label, key) in modes" :key="key" :value="key">{{ label }}</option>
            </select></label
          >
          <label
            >执行模块
            <select v-model="data.config.runner">
              <option value="">范围内首个模块</option>
              <option v-for="m in modules" :key="m.id" :value="m.id">{{ m.name }}</option>
            </select></label
          >
          <label>最低客户端版本 <input v-model="data.config.minimumMobile" placeholder="例如 2.3.0" /></label>
        </div>
        <p>
          命令采用 JSON 数组，例如 ["npm","run","e2e"]。脚本通过 ZEPHYR_TEST_URLS 获取模块地址，使用 ZEPHYR_TEST_PREFIX
          隔离数据。
        </p>
        <label v-for="(label, k) in labels" :key="k">{{ label }}<input v-model="commands[k]" /></label>
        <details v-for="m in modules" :key="m.id">
          <summary>{{ m.name }} · 测试环境</summary>
          <div v-if="data.config.targets[m.id]" class="row">
            <input v-model="data.config.targets[m.id]!.base" placeholder="测试环境地址" aria-label="测试环境地址" />
            <input v-model="data.config.targets[m.id]!.version" placeholder="版本查询路径" aria-label="版本查询路径" />
            <input
              v-model="data.config.targets[m.id]!.confirmed"
              placeholder="无查询接口时确认完整提交 ID"
              aria-label="部署提交"
            />
          </div>
          <small>当前提交 {{ data.modules.find((x) => x.id === m.id)?.revision }}</small>
        </details>
        <label><input type="checkbox" v-model="data.config.tagged" /> 测试环境支持标签路由</label>
        <label><input type="checkbox" v-model="testOnly" /> 以上地址仅属于测试环境，未提供生产地址或凭据</label>
        <button class="chosen" @click="act('config')">保存联调设置</button>
      </template>
      <pre v-if="result" role="status">{{ result }}</pre>
    </fieldset>
  </section>
</template>
<style scoped>
.integration-panel {
  font-size: 13px;
  min-width: 0;
}
fieldset {
  min-width: 0;
  border: 0;
  padding: 12px 0;
  margin: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}
.network {
  overflow: auto;
}
.tree {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 44px;
  align-items: center;
  min-width: 420px;
  padding: 12px 4px;
}
.tree > div {
  display: grid;
  gap: 8px;
  text-align: center;
  overflow-wrap: anywhere;
}
.tree button {
  position: relative;
  text-align: center;
  white-space: normal;
}
.tree button[aria-pressed='true'] {
  border-color: var(--accent, #2563eb);
}
.tree small {
  margin: 0;
}
.focus {
  border: 1px solid var(--accent, #2563eb);
  border-radius: 8px;
  padding: 12px;
  background: color-mix(in srgb, var(--accent, #2563eb) 8%, transparent);
}
.incoming button::after,
.outgoing button::before {
  position: absolute;
  display: block;
  width: 44px;
  top: 50%;
  transform: translateY(-50%);
  content: '⟶';
  font-size: 22px;
  color: var(--accent, #2563eb);
}
.incoming button::after {
  left: 100%;
}
.outgoing button::before {
  right: 100%;
}
.edge {
  padding: 12px;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 6px;
}
code {
  display: block;
  overflow-wrap: anywhere;
  padding: 4px;
}
nav,
.row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
button,
input,
select,
textarea {
  max-width: 100%;
  box-sizing: border-box;
  font: inherit;
  color: inherit;
  background: var(--bg, #fff);
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 6px;
  padding: 7px 9px;
}
button,
summary {
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.chosen {
  background: var(--accent, #2563eb);
  color: white;
  border-color: transparent;
}
p,
h4 {
  margin: 4px 0;
}
p {
  line-height: 1.6;
}
[role='alert'] {
  color: var(--danger, #be123c);
}
label {
  min-width: 0;
}
textarea,
input:not([type='checkbox']) {
  width: 100%;
  margin-top: 4px;
}
.row > input {
  flex: 1 1 150px;
}
textarea,
pre {
  font:
    12px/1.55 ui-monospace,
    monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
pre {
  padding: 10px;
  max-height: 320px;
  overflow: auto;
  background: var(--surface-muted, #f1f5f9);
}
.link,
details {
  padding: 9px 0;
  border-bottom: 1px solid var(--border, #cbd5e1);
}
small {
  display: block;
  overflow-wrap: anywhere;
  margin-top: 8px;
}
</style>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ArrowLeft, Check, Eye, History, RotateCcw, Save } from '@lucide/vue'
import type { Card } from '@zephyr-kanban/core'
import { cardCode } from '../../card-code.ts'
import { request } from '../../api/client.ts'

interface Version { version: number; body: string; hash: string; created_at: number }
const props = defineProps<{ project: string; templates: string[]; cards: Card[]; initialId: string }>()
const labels: Record<string, string> = {
  'solo.execute': '独立执行', 'split.feature': '拆分功能', 'lead.triage': '任务分诊', 'lead.analyze': '制定计划',
  'worker.backend': '后端开发', 'worker.frontend': '前端开发', 'worker.docs': '文档编写', 'worker.test': '测试验证',
  'lead.review': '审查变更', 'lead.rework': '问题返工', 'lead.answer': '解答实现问题',
  'lead.reject': '验收驳回', 'lead.handoff': '任务交接', 'protocol.repair': '修复输出格式',
}
const groups = computed(() => [
  { label: '任务规划', names: ['split.feature', 'lead.triage', 'lead.analyze'] },
  { label: '执行角色', names: ['solo.execute', ...props.templates.filter(key => key.startsWith('worker.'))] },
  { label: '审查与交接', names: props.templates.filter(key => !['solo.execute','split.feature','lead.triage','lead.analyze'].includes(key) && !key.startsWith('worker.')) },
])
const scope = ref('项目')
const name = ref('solo.execute')
const cardId = ref(props.initialId)
const editor = ref<HTMLTextAreaElement>()
const pane = ref<'edit' | 'history' | 'preview'>('edit')
const version = ref<Version>()
const history = ref<Version[]>([])
const policy = ref('')
const preview = ref('')
const notice = ref('')
const error = ref('')
const busy = ref(false)
const saving = ref(false)
const base = computed(() => '/api/v1/collaboration/templates/' + encodeURIComponent(name.value))
const url = computed(() => base.value + (scope.value === '项目' ? '?project=' + encodeURIComponent(props.project) : ''))
const dirty = computed(() => !!version.value && version.value.body !== policy.value)
const variables = [
  { key: '{{card.title}}', label: '卡片标题' }, { key: '{{acceptance}}', label: '验收标准' }, { key: '{{context}}', label: '上下文' },
]
const missing = computed(() => variables.filter(v => !policy.value.includes(v.key)))
const source = computed(() => history.value[0]?.body ? '版本 ' + history.value[0].version
  : version.value?.version ? '继承全局' : '内置模板')
watch(() => props.cards, cards => {
  if (!cards.some(c => c.id === cardId.value)) cardId.value = props.initialId || cards[0]?.id || ''
}, { immediate: true })

async function read() {
  const result = await request<{ current: Version; versions: Version[] }>(url.value)
  version.value = result.current
  history.value = result.versions
  policy.value = result.current.body
  pane.value = 'edit'
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = notice.value = ''
  try { await fn() }
  catch (e) { error.value = e instanceof Error ? e.message : '操作失败' }
  finally { busy.value = false }
}
function reload() {
  return run(async () => {
    version.value = undefined
    history.value = []
    await read()
  })
}
function select(key: string, level = scope.value, event?: Event) {
  if (key === name.value && level === scope.value) { pane.value = 'edit'; return }
  if (dirty.value && !window.confirm('切换后将丢弃未保存的提示词，继续吗？')) {
    if (event) (event.target as HTMLSelectElement).value = level !== scope.value ? scope.value : name.value
    return
  }
  name.value = key
  scope.value = level
  void reload()
}
function save(reset = false) {
  if (reset && !window.confirm(scope.value === '项目' ? '清除当前项目的模板，恢复继承全局提示词？' : '恢复此模板的内置提示词？')) return
  void run(async () => {
    saving.value = true
    try {
      await request(url.value, { method: 'PUT', body: JSON.stringify({ body: reset ? '' : policy.value }) })
      await read()
      notice.value = reset ? '已恢复' : '新版本已保存'
    } finally { saving.value = false }
  })
}
function showPreview() {
  void run(async () => {
    const result = await request<{ prompt: string }>(base.value + '/preview', {
      method: 'POST', body: JSON.stringify({ cardId: cardId.value }),
    })
    preview.value = result.prompt
    pane.value = 'preview'
  })
}
async function insert(key: string) {
  const el = editor.value
  if (!el) return
  const start = el.selectionStart
  const end = el.selectionEnd
  policy.value = policy.value.slice(0, start) + key + policy.value.slice(end)
  await nextTick()
  el.focus()
  el.setSelectionRange(start + key.length, start + key.length)
}
defineExpose({ dirty, saving, reload })
onMounted(reload)
</script>

<template>
  <aside class="cc-rail">
    <label class="cc-scope">模板范围
      <select :value="scope" aria-label="模板范围" :disabled="busy" @change="select(name, ($event.target as HTMLSelectElement).value, $event)">
        <option>全局</option><option>项目</option>
      </select>
    </label>
    <nav class="cc-choices template-choices" aria-label="角色模板">
      <div v-for="group in groups" :key="group.label">
        <h4>{{ group.label }}</h4>
        <button v-for="key in group.names" :key="key" :aria-current="key === name" :title="key" :disabled="busy" @click="select(key)">
          {{ labels[key] || key }}<Check v-if="key === name" :size="14" />
        </button>
      </div>
    </nav>
    <select class="cc-mobile" :value="name" aria-label="角色模板" :disabled="busy" @change="select(($event.target as HTMLSelectElement).value, scope, $event)">
      <option v-for="key in templates" :key="key" :value="key">{{ labels[key] || key }}</option>
    </select>
  </aside>
  <div class="cc-main">
    <div v-if="!version" class="cc-quiet" role="status">
      <template v-if="busy">正在加载模板…</template>
      <template v-else>{{ error }} <button @click="reload">重试</button></template>
    </div>
    <template v-else>
      <div :key="pane" class="cc-scroll prompt-pane">
        <div class="cc-heading">
          <h3>{{ labels[name] || name }}<span class="cc-badge">{{ source }}</span></h3>
          <button v-if="pane === 'edit'" class="cc-link" :disabled="busy" @click="pane = 'history'">
            <History :size="15" />版本历史<span v-if="history.length">{{ history.length }}</span>
          </button>
          <button v-else class="cc-link" @click="pane = 'edit'"><ArrowLeft :size="14" />返回编辑</button>
        </div>
        <code class="cc-caption">{{ name }}</code>
        <template v-if="pane === 'edit'">
          <label class="policy-label" for="collab-policy">提示词内容<small>{{ policy.length }} 字符</small></label>
          <textarea id="collab-policy" ref="editor" v-model="policy" spellcheck="false" class="policy" :disabled="busy" maxlength="65535" @input="notice = ''" />
          <div class="variable-row">
            <span>插入变量</span>
            <button v-for="item in variables" :key="item.key" :disabled="busy" :title="'插入 ' + item.key"
              :class="{ 'cc-warning': !policy.includes(item.key) }" @click="insert(item.key)">{{ item.label }}</button>
          </div>
          <small v-if="missing.length" class="cc-warning" role="alert">缺少必需变量，请点击上方按钮插入{{ missing.map(item => item.label).join('、') }}。</small>
          <small v-else>请保留这三个变量，输出协议会自动附加。</small>
          <section class="prompt-preview">
            <label for="prompt-card">项目预览</label>
            <div>
              <select id="prompt-card" v-model="cardId" aria-label="预览卡片" :disabled="!cards.length || busy">
                <option v-if="!cards.length" value="">暂无可预览的卡片</option>
                <option v-for="c in cards" :key="c.id" :value="c.id">{{ cardCode(c) }} · {{ c.title }}</option>
              </select>
              <button :disabled="!cardId || busy" @click="showPreview"><Eye :size="15" />预览已保存版本</button>
            </div>
          </section>
        </template>
        <template v-else-if="pane === 'preview'">
          <h4>项目预览 · {{ cards.find(c => c.id === cardId)?.title }}</h4>
          <small>使用该卡片当前生效的模板，不包含未保存的修改。</small>
          <pre>{{ preview }}</pre>
        </template>
        <template v-else>
          <h4>{{ scope }}版本历史</h4>
          <p v-if="!history.length" class="cc-quiet">尚未在此范围保存过版本。</p>
          <details v-for="item in history" :key="item.version">
            <summary>版本 {{ item.version }} · {{ new Date(item.created_at).toLocaleString('zh-CN') }}</summary>
            <pre>{{ item.body || '已恢复默认' }}</pre>
            <button v-if="item.body" @click="policy = item.body; pane = 'edit'; notice = ''">载入此版本</button>
          </details>
        </template>
      </div>
      <footer class="cc-foot">
        <button class="cc-link" :disabled="busy" @click="save(true)"><RotateCcw :size="14" />{{ scope === '项目' ? '恢复继承' : '恢复默认' }}</button>
        <span role="status" :class="{ 'cc-warning': error }">{{ error || (busy ? '处理中…' : dirty ? '有未保存的修改' : notice) }}</span>
        <button class="cc-save" :disabled="busy || !dirty || !!missing.length" @click="save()"><Save :size="15" />保存新版本</button>
      </footer>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch, onMounted } from 'vue'
import { ArrowUpRight, ArrowDownToLine, Copy, GitBranch, KeyRound, Play, Plus, RotateCw, Settings2, Square, SquareTerminal, Trash2 } from '@lucide/vue'
import type { LaunchAction, LaunchConfig, LaunchPhase, LaunchService, LaunchWorkspace } from '@zephyr-kanban/core'
import BaseDialog from '../BaseDialog.vue'
import { launcherApi, launchKey, useLauncherStore, type LaunchTarget } from '../../stores/launcher.ts'
import { uuid } from '../../uuid.ts'
import { showToast } from '../../toast.ts'
import ProjectAccounts from './ProjectAccounts.vue'
import DshLaunchHelp from './DshLaunchHelp.vue'

const props = defineProps<{ target: LaunchTarget }>()
const emit = defineEmits<{ close: []; terminal: [id:string, path:string] }>()
const launcher = useLauncherStore()
const tabs = [
  { key: 'output', label: '终端输出', icon: SquareTerminal },
  { key: 'config', label: '启动配置', icon: Settings2 },
  { key: 'accounts', label: '开发账号', icon: KeyRound },
] as const
const phases: Record<LaunchPhase, string> = {
  starting: '启动中', running: '运行中', stopping: '停止中', stopped: '已停止', exited: '已退出', failed: '启动失败',
}
const current = ref('')
const data = ref<LaunchConfig>()
const services = computed(() => data.value?.services ?? [])
const versions = ref<LaunchWorkspace[]>([])
const workspace = computed(() => data.value?.workspace ?? props.target.workspace)
const workspaceId = computed(() => workspace.value?.id ?? 'primary')
const active = computed(() => launcher.list(props.target.repoId, workspaceId.value))
const running = computed(() => active.value.filter(s => !s.endedAt))
const selected = computed(() => services.value.find(s => s.id === current.value))
const statuses = computed(() => new Map(active.value.map(s => [s.serviceId, s])))
const status = computed(() => statuses.value.get(current.value))
const setup = computed(() => statuses.value.get('@install'))
const installing = computed(() => !!setup.value && !setup.value.endedAt)
const trialServices = computed(() => running.value.filter(s => s.serviceId !== '@install' && !s.buildOnly && s.phase === 'running'))
const trialTitle = computed(() => {
  if (installing.value) return '正在安装依赖'
  if (trialServices.value.some(s => s.url)) return '打开页面试用'
  if (trialServices.value.length) return '服务已启动，请查看日志中的地址或使用方式'
  if (running.value.some(s => s.phase === 'starting')) return '正在启动验收版…'
  if (active.value.some(s => s.phase === 'failed')) return '启动失败，请查看下方日志后重试'
  return '请先启动此版本'
})
const needsInstall = computed(() => !!data.value?.install?.length && !running.value.length)
const outdated = computed(() => running.value.some(s => s.workspace && (s.workspace.head !== workspace.value?.head ||
  (props.target.expectedEdits && props.target.expectedEdits !== s.workspace.fingerprint))))
const confirmRelease = ref(false)
const wrongVersion = computed(() => !!props.target.exact && !!data.value?.workspace &&
  (workspace.value?.head !== props.target.workspace?.head || workspace.value?.branch !== props.target.workspace?.branch ||
    workspace.value?.dirty || workspace.value?.stale))
const disabled = computed(() => !!workspace.value?.blocked || !!data.value?.problem || installing.value || wrongVersion.value)
const draft = ref<LaunchService[]>([])
const saving = ref(false)
const busy = computed(() => saving.value || launcher.busy.has(launchKey(props.target)))
const error = ref('')
const configError = ref('')
const logError = ref('')
const output = ref('')
const following = ref(true)
const terminal = ref<HTMLElement | null>(null)
const suggestion = ref('')
const removeConfirm = ref(false)
const unreadable = computed(() => !selected.value && !data.value?.services.length)
function add(item?: LaunchService) {
  draft.value.push(item ? { ...item, id: uuid() } : {
    id: uuid(), name: draft.value.length ? '服务 ' + (draft.value.length + 1) : '开发服务',
    directory: '.', command: '', portMode: 'auto', port: null,
  })
}
function insertSuggestion() {
  const item = data.value?.suggestions.find(s => s.id === suggestion.value)
  if (!item) return
  if (draft.value.length === 1 && !draft.value[0]!.command) draft.value.pop()
  add(item)
  suggestion.value = ''
}
function apply(config: LaunchConfig) {
  data.value = config
  if (workspaceId.value === 'primary') launcher.counts[props.target.repoId] = config.services.length
  draft.value = config.services.map(s => ({ ...s }))
  if (!draft.value.length) add()
  const first = config.services.find(s => statuses.value.get(s.id)?.phase === 'failed') ?? config.services[0]
  if (installing.value) current.value = '@install'
  else if (!selected.value && current.value !== '@install') current.value = first?.id ?? ''
  if ((!first || config.problem) && launcher.tab === 'output') launcher.tab = 'config'
}
async function load() {
  error.value = ''
  void launcherApi.choices(props.target).then(result => { versions.value = result.workspaces }).catch(() => {
    versions.value = workspace.value ? [workspace.value] : []
  })
  try { apply(await launcherApi.load(props.target)) }
  catch (e) { error.value = e instanceof Error ? e.message : '无法读取启动配置' }
}
async function save(reset = false) {
  configError.value = ''
  saving.value = true
  try {
    const items = draft.value.map(s => ({ ...s, port: s.port ? Number(s.port) : null }))
    apply(await launcherApi.save(props.target, reset ? null : items))
    removeConfirm.value = false
    await launcher.refresh()
    showToast(reset ? '已恢复自动识别' : '已保存启动配置', 'success')
    if (!reset) launcher.tab = 'output'
  } catch (e) { configError.value = e instanceof Error ? e.message : '配置保存失败' }
  finally { saving.value = false }
}
async function run(action: LaunchAction, serviceId?: string, prepare = false) {
  const target = workspace.value && !props.target.trial ? { ...props.target, workspace:workspace.value } : props.target
  if (await launcher.operate(target, action, serviceId, prepare)) {
    if (action !== 'stop') launcher.tab = 'output'
    if (prepare && setup.value) current.value = '@install'
    else if (serviceId) current.value = serviceId
  }
}
watch(() => setup.value?.endedAt, end => {
  if (end && current.value === '@install') {
    if (setup.value?.phase === 'exited') current.value = services.value[0]?.id ?? ''
    void load()
  }
})
function switchTo(id: string) {
  const next = versions.value.find(w => w.id === id)
  if (next && id !== workspaceId.value) launcher.open({ ...props.target, workspace:next, exact:false })
}
async function release() {
  if (!workspace.value?.managed || running.value.length || busy.value) return
  saving.value = true
  try {
    await launcherApi.remove({ ...props.target, workspace:workspace.value })
    await launcher.refresh()
    showToast('已移除验收工作树，分支和主目录保持不变', 'success')
    emit('close')
  } catch (e) { error.value = e instanceof Error ? e.message : '移除失败' }
  finally { saving.value = false }
}
async function copyPath() {
  try { await navigator.clipboard.writeText(workspace.value?.path ?? props.target.path); showToast('已复制运行目录','success') }
  catch { showToast('无法复制目录','error') }
}
function versionLabel(w: LaunchWorkspace) {
  const items = [w.label, w.kind === 'primary' ? w.branch : '', w.head?.slice(0,8)]
  if (launcher.list(props.target.repoId, w.id).some(s => !s.endedAt)) items.push('运行中')
  if (w.stale) items.push('旧版')
  return items.filter(Boolean).join(' · ')
}
function scrollBottom() {
  if (terminal.value) terminal.value.scrollTop = terminal.value.scrollHeight
}
function onScroll() {
  const el = terminal.value
  if (el) following.value = el.scrollHeight - el.scrollTop - el.clientHeight < 18
}
async function copyLog() {
  try { await navigator.clipboard.writeText(output.value); showToast('已复制终端输出', 'success') }
  catch { showToast('复制失败，请检查剪贴板权限', 'error') }
}
// Poll only the selected foreground stream and use a cursor so a verbose build
// does not repeatedly transfer its entire history. A restart resets the cursor.
watch([current, () => launcher.tab, () => status.value?.startedAt, () => status.value?.endedAt], ([serviceId, tab, start, end], _, cleanup) => {
  if (tab !== 'output' || !serviceId || !start) { output.value = ''; return }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  let cursor = 0
  let startedAt = 0
  following.value = true
  output.value = ''
  async function read() {
    try {
      if (document.hidden && !end) return
      const chunk = await launcherApi.output(props.target, serviceId, cursor, startedAt, controller.signal)
      if (controller.signal.aborted) return
      if (chunk.reset || chunk.output) {
        output.value = ((chunk.reset ? '' : output.value) + chunk.output).slice(-128 * 1024)
        cursor = chunk.cursor
        startedAt = chunk.status?.startedAt ?? 0
        if (following.value) await nextTick(scrollBottom)
      }
      if (chunk.status?.phase !== status.value?.phase || chunk.status?.url !== status.value?.url) void launcher.refresh()
      logError.value = ''
    } catch {
      if (!controller.signal.aborted) logError.value = '读取终端输出失败'
    } finally {
      if (!controller.signal.aborted && (!end || logError.value)) timer = setTimeout(read, logError.value ? 3000 : 750)
    }
  }
  void read()
  cleanup(() => { clearTimeout(timer); controller.abort() })
}, { immediate: true })
onMounted(load)
</script>
<template>
  <BaseDialog :title="(target.trial ? '试运行 · ' : '项目启动器 · ') + target.name" content-class="project-launcher" body-tag="none" @close="$emit('close')">
    <div class="launcher">
      <nav aria-label="项目启动器">
        <button v-for="t in tabs" :key="t.key" type="button" :aria-pressed="launcher.tab === t.key" @click="launcher.tab = t.key">
          <component :is="t.icon" :size="15" />{{ t.label }}
        </button>
      </nav>
      <div v-if="workspace && launcher.tab !== 'accounts'" class="run-version">
        <div class="version-row">
          <label for="launch-version"><GitBranch :size="14" />运行版本</label>
          <select id="launch-version" :value="workspaceId" :disabled="target.trial || busy || launcher.tab === 'config'"
            @change="switchTo(($event.target as HTMLSelectElement).value)">
            <option v-for="w in versions.length ? versions : [workspace]" :key="w.id" :value="w.id">{{ versionLabel(w) }}</option>
          </select>
          <button type="button" class="version-link" @click="emit('terminal',target.id,workspace.path)"><SquareTerminal :size="14" />终端</button>
          <button v-if="workspace.managed && !running.length" type="button" class="version-link" :disabled="busy" @click="confirmRelease = !confirmRelease">移除检出</button>
        </div>
        <button type="button" class="version-path" @click="copyPath" :title="'复制路径 ' + workspace.path">
          <span><bdi dir="ltr">{{ workspace.path }}</bdi></span><Copy :size="12" />
        </button>
        <details v-if="workspace.selection?.sources.length">
          <summary>已组合 {{ workspace.selection.sources.length }} 个分支，仅供验收</summary>
          <code v-for="item in [workspace.selection.target, ...workspace.selection.sources]" :key="item.name">{{ item.name }} · {{ item.oid.slice(0,8) }}</code>
        </details>
        <p v-if="workspace.blocked" class="stop">{{ workspace.blocked }}</p>
        <p v-else-if="workspace.stale" class="stop">来源或目标分支已更新。此处保留原验收版本，可回合并引导重新生成。</p>
        <p v-else-if="wrongVersion" class="stop">目录内容已变化，请回到验收卡或合并引导重新选择版本。</p>
        <p v-else-if="outdated" class="stop">目录已更新，服务仍在运行旧版本。请重启以加载当前版本。</p>
        <p v-else-if="workspace.dirty">目录有未提交改动，运行时会一并加载。</p>
        <p v-if="data?.hint && (!target.trial || !data.buildOnly || data.host)">{{ data.hint }}</p>
        <DshLaunchHelp v-if="data?.host === 'dsh-web' && !workspace.blocked && !wrongVersion"
          :head="workspace.head" :primary="workspace.kind === 'primary'" @terminal="emit('terminal',target.id,workspace.path)" />
        <p v-if="target.trial && data?.buildOnly" class="stop" role="status">当前命令只负责构建。请在启动配置中添加实际运行应用的命令，再启动验收版。</p>
        <p v-if="data?.problem" class="stop" role="alert">{{ data.problem }}。请修改此版本的启动配置。</p>
        <div v-if="confirmRelease" class="release-row">
          <span>将删除此临时目录及忽略的依赖、构建产物等文件。请先备份要保留的本地文件。</span>
          <button class="button" type="button" @click="confirmRelease = false">取消</button>
          <button class="button stop" type="button" :disabled="busy" @click="release">确认移除</button>
        </div>
      </div>
      <ProjectAccounts v-if="launcher.tab === 'accounts'" :project-id="target.id" />
      <section v-else-if="error" class="launch-error" role="alert">
        {{ error }} <button type="button" class="button" @click="load">重新读取</button>
        <button v-if="running.length" type="button" class="button stop" @click="run('stop')">停止全部</button>
      </section>
      <div v-else-if="!data" class="launch-error" role="status">正在识别项目脚本…</div>
      <form v-else-if="launcher.tab === 'config'" class="launch-config" @submit.prevent="save()">
        <div class="config-scroll">
          <div class="hint">{{ workspaceId === 'primary' ? '主目录的配置也作为新工作树的默认配置。'
            : (data.inherited ? '当前沿用主目录配置。' : '') + '保存只影响当前工作树，相对目录从上方路径开始。' }}</div>
          <p v-if="running.length">请先停止运行中的服务再编辑配置。<button type="button" class="button stop" :disabled="busy" @click="run('stop')">停止全部</button></p>
          <p v-else-if="unreadable">没有找到常用开发脚本。保存启动命令后即可从总览一键启动。</p>
          <fieldset v-for="(s,i) in draft" :key="s.id" :disabled="!!running.length || busy">
            <label>服务名称<input v-model="s.name" required maxlength="60" /></label>
            <label>相对目录<input v-model="s.directory" placeholder="." /></label>
            <label class="cmd">启动命令<input v-model="s.command" autocomplete="off" required maxlength="1000" spellcheck="false" placeholder="npm run dev" /></label>
            <button class="icon-button" type="button" :disabled="draft.length <= 1" aria-label="移除服务" @click="draft.splice(i, 1)"><Trash2 :size="15" /></button>
            <label>端口策略
              <select v-model="s.portMode">
                <option value="auto">自动识别 Vite</option><option value="vite">传给 Vite</option>
                <option value="env">使用 PORT 变量</option><option value="project">沿用项目</option>
              </select>
            </label>
            <label>首选端口<input v-model.number="s.port" type="number" :disabled="s.portMode === 'project'" min="1024" max="65535" :placeholder="s.portMode === 'project' ? '项目指定' : '自动选择'" /></label>
            <small>{{ s.portMode === 'project' ? '启动命令保持原样。' : s.portMode === 'auto' ? '识别为 Vite 后从 5174 起选空闲端口，其他服务沿用项目设置。' : s.portMode === 'env' ? '仅适用于读取 PORT 环境变量的服务。' : '追加 --port 和 --strictPort，遇到占用会换用空闲端口。' }}</small>
          </fieldset>
          <div v-if="draft.length < 8 && !running.length" class="add-service">
            <button type="button" class="button" @click="add()"><Plus :size="14" /> 添加服务</button>
            <select v-if="data.suggestions.length" v-model="suggestion" aria-label="从项目脚本添加" @change="insertSuggestion">
              <option value="" disabled>从项目脚本添加</option>
              <option v-for="s in data.suggestions" :key="s.id" :value="s.id">{{ s.directory }} · {{ s.command }}</option>
            </select>
          </div>
          <p class="hint">每个服务填一条命令。只启动信任的项目，请勿在命令中填写密码或令牌。</p>
          <p v-if="configError" role="alert">{{ configError }}</p>
        </div>
        <div class="save-bar">
          <button v-if="data.custom" type="button" class="button" :disabled="busy || !!running.length" @click="removeConfirm ? save(true) : removeConfirm = true">
            {{ removeConfirm ? '确认清除自定义配置' : '恢复自动识别' }}
          </button>
          <button type="submit" class="button button-primary" :disabled="busy || !!running.length">保存配置</button>
        </div>
      </form>
      <section v-else class="launch-output">
        <div v-if="target.trial && !data?.buildOnly && !wrongVersion && !outdated && !needsInstall" class="trial-return">
          <div>
            <strong role="status">{{ trialTitle }}</strong>
            <span v-if="trialServices.length">试用后返回验收，核对并记录结果。关闭窗口会保留运行中的服务。</span>
          </div>
          <a v-for="s in trialServices.filter(s => s.url)" :key="s.serviceId" class="button button-primary"
            :href="s.url!" target="_blank" rel="noopener noreferrer"><ArrowUpRight :size="14" />{{ trialServices.length === 1 ? '打开验收页面' : '打开 ' + s.name }}</a>
          <button type="button" class="button" @click="emit('close')">返回验收</button>
        </div>
        <div v-if="needsInstall" class="install-row">
          <div>此目录缺少依赖。按锁文件安装后启动，可能执行项目安装脚本。
            <code v-for="item in data.install" :key="item.directory">{{ item.directory }} · {{ item.command }}</code>
          </div>
          <button class="button button-primary" type="button" :disabled="busy || disabled" @click="run('start',undefined,true)">安装依赖并启动</button>
        </div>
        <header v-if="services.length > 1 || setup" class="service-bar">
          <div class="service-list">
            <button v-if="setup" type="button" :aria-pressed="current === '@install'" @click="current = '@install'">
              <i :data-status="setup.phase" />安装日志
            </button>
            <button v-for="item in services" :key="item.id" type="button" :aria-pressed="item.id === current" @click="current = item.id">
              <i :data-status="statuses.get(item.id)?.phase" /> {{ item.name }}
            </button>
          </div>
          <button v-if="services.length > 1 && running.length < services.length && !needsInstall" type="button" class="button" :disabled="busy || disabled" @click="run('start')">全部启动</button>
          <button v-if="running.length && services.length > 1 && !installing" type="button" class="button" :disabled="busy || disabled" @click="run('restart')">重启全部</button>
          <button v-if="running.length && (services.length > 1 || current === '@install')" type="button" class="button stop" :disabled="busy" @click="run('stop')">{{ installing ? '停止安装' : '全部停止' }}</button>
        </header>
        <div class="runtime">
          <div class="service-info">
            <strong>{{ selected?.name ?? status?.name }}</strong>
            <span class="phase" :data-status="status?.phase"><i />{{ status ? phases[status.phase] : '未启动' }}</span>
            <a v-if="status?.url" :href="status.url" target="_blank" rel="noopener noreferrer">{{ status.url }} <ArrowUpRight :size="14" /></a>
            <code v-else-if="status?.port && !status.endedAt">:{{ status.port }}</code>
            <small :title="workspace?.path ?? target.path"><template v-if="selected?.directory && selected.directory !== '.'">{{ selected.directory }} · </template>{{ selected?.command }}<template v-if="status?.pid"> · PID {{ status.pid }}</template></small>
          </div>
          <template v-if="current !== '@install' && status && !status.endedAt">
            <button type="button" class="button" :disabled="busy || disabled" @click="run('restart', current)"><RotateCw :size="14" /> 重启</button>
            <button type="button" class="button stop" :disabled="busy" @click="run('stop', current)"><Square :size="13" /> 停止</button>
          </template>
          <button v-else-if="selected" type="button" class="button" :class="{ 'button-primary':!needsInstall }" :disabled="busy || !selected || disabled" @click="run('start', current)"><Play :size="14" /> {{ needsInstall ? '仅启动' : '启动' }}</button>
        </div>
        <div class="log">
          <div class="log-bar">
            <SquareTerminal :size="14" /> <span>{{ logError || '终端输出' }}</span>
            <button type="button" :aria-pressed="following" @click="following = !following; if (following) scrollBottom()"><ArrowDownToLine :size="13" /> 跟随</button>
            <button type="button" title="复制输出" :disabled="!output" @click="copyLog"><Copy :size="13" /> 复制</button>
            <button type="button" title="清空当前显示" @click="output = ''">清屏</button>
          </div>
          <pre ref="terminal" tabindex="0" aria-label="服务输出" @scroll="onScroll">{{ output || (!status ? '启动后将在这里显示标准输出和错误日志。' : '暂无输出') }}</pre>
        </div>
        <small class="hint">关闭窗口不会停止服务。仅保留最近的输出，重启后重置。</small>
      </section>
    </div>
  </BaseDialog>
</template>
<style scoped src="./launcher.css"></style>

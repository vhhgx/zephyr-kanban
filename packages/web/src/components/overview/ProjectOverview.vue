<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { AlertCircle, ArrowRight, Check, ChevronDown, ChevronRight, FolderGit2, FolderOpen, GitBranch, GitFork, GitMerge, KeyRound, Play, RefreshCw, Search, Settings2, Square, SquareTerminal, X } from '@lucide/vue'
import type { ProjectOverview } from '@zephyr-kanban/core'
import { request } from '../../api/client.ts'
import { cardCode } from '../../card-code.ts'
import { useLauncherStore } from '../../stores/launcher.ts'
import { useBoardStore } from '../../stores/board.ts'
import BaseDialog from '../BaseDialog.vue'
import type { GitFocus } from '../git/useGitManager.ts'
import { attention, cardIssue, deliveryLabel, files, groupCards, matchCard, needsSave, workspaceName, type DetailFocus } from './overview.ts'
import OverviewDetails from './OverviewDetails.vue'
import type { GuideDraft } from './overview.ts'

const props = defineProps<{ suspended: boolean; initialProject?: string | undefined; showTrees?: boolean }>()
const emit = defineEmits<{
  close: []; settings: []; git: [id: string, repoId: string, focus?: GitFocus]
  card: [id: string]; terminal: [id: string, path: string]; filter: [id: string]
}>()
const launcher = useLauncherStore()
const board = useBoardStore()
const data = shallowRef<ProjectOverview>()
const controller = new AbortController()
const loading = ref(false)
const error = ref('')
const search = ref('')
const query = computed(() => search.value.trim().toLowerCase())
const expanded = ref(props.initialProject ?? '')
const collapsed = ref(new Set<string>())
const order = new Map<string, number>()
const folds = ref<Record<string, boolean>>({})
const sections = ref<Record<string, DetailFocus>>({})
const guides = ref<Record<string, GuideDraft | undefined>>({})
const writing = ref(false)
const revision = ref(0)
const filter = ref<'all' | 'accept' | 'merge' | 'changes' | 'trees' | 'running' | 'issues'>(props.showTrees ? 'trees' : 'all')
const archived = ref(false)
const scroll = shallowRef<HTMLElement>()
const searchInput = shallowRef<HTMLInputElement>()
const visibleDialog = ref(!props.suspended)
let savedScroll = 0
let resumeFocus = ''
let timer: ReturnType<typeof setInterval>
let lastRead = 0
let refreshPending = false
let revealObserver: ResizeObserver | undefined
async function refresh() {
  if (loading.value || writing.value) { refreshPending = true; return }
  loading.value = true
  void launcher.refresh(true)
  try {
    const result = await request<ProjectOverview>('/api/v1/projects/overview', { signal: controller.signal })
    // Project changes update last activity. Keep rows still while the user works in the drawer.
    for (const project of result.projects) if (!order.has(project.id)) {
      order.set(project.id, project.id === props.initialProject ? -1 : order.size)
    }
    result.projects.sort((a, b) => order.get(a.id)! - order.get(b.id)!)
    data.value = result
    lastRead = Date.now()
    error.value = ''
  } catch (e) {
    if (!controller.signal.aborted) error.value = e instanceof Error ? e.message : '读取总览失败'
  } finally {
    loading.value = false
    if (refreshPending && !controller.signal.aborted && !props.suspended && !writing.value) { refreshPending = false; void refresh() }
  }
}
function setBusy(active: boolean) {
  writing.value = active
  if (!active && refreshPending) { refreshPending = false; void refresh() }
}
function changed() {
  void board.refresh()
  void refresh()
}
function reload() {
  revision.value++
  void refresh()
}
function onVisible() {
  if (!props.suspended && !document.hidden && Date.now() - lastRead > 10000) void refresh()
}
onMounted(() => {
  void refresh()
  timer = setInterval(onVisible, 30000)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('focus', onVisible)
})
onBeforeUnmount(() => {
  controller.abort()
  revealObserver?.disconnect()
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
  window.removeEventListener('focus', onVisible)
})
watch(() => props.suspended, async hidden => {
  if (hidden) {
    revealObserver?.disconnect()
    savedScroll = scroll.value?.scrollTop ?? 0
    resumeFocus = document.activeElement?.getAttribute('aria-label') ?? ''
    visibleDialog.value = false
    return
  }
  void refresh()
  // Ark restores the previous modal's document pointer lock in a microtask.
  // Mounting its replacement in the same render can leave the board inert.
  await nextTick()
  if (props.suspended || controller.signal.aborted) return
  visibleDialog.value = true
  await nextTick()
  requestAnimationFrame(() => {
    if (props.suspended || !scroll.value) return
    if (resumeFocus) scroll.value.querySelector<HTMLElement>('[aria-label="' + CSS.escape(resumeFocus) + '"]')?.focus({ preventScroll: true })
    scroll.value.scrollTop = savedScroll
  })
})
watch([query, filter], () => {
  revealObserver?.disconnect()
  if (scroll.value) scroll.value.scrollTop = 0
  expanded.value = ''
  collapsed.value.clear()
  folds.value = {}
  sections.value = {}
})
const projects = computed(() => data.value?.projects.filter(p => archived.value || p.status !== 'archived') ?? [])
const rows = computed(() => projects.value.flatMap(project => project.repos.map(repo => {
  const target = { id: project.id, repoId: repo.id, name: project.name + (repo.isPrimary ? '' : ' / ' + repo.name), path: repo.path }
  const services = launcher.list(repo.id)
  const active = services.filter(s => !s.endedAt)
  const mainActive = active.filter(s => !s.workspace || s.workspace.id === 'primary')
  const otherActive = active.find(s => s.workspace && s.workspace.id !== 'primary')
  const failed = services.some(s => s.phase === 'failed')
  const workspaces = repo.workspaces
  const primary = workspaces[0]!
  const groups = groupCards(workspaces)
  const issue = failed || repo.git === 'error' || repo.git === 'missing' ||
    groups.some(g => cardIssue(g) || needsSave(g.card, primary)) || workspaces.some(w =>
    !!w.issue || !!w.changes?.conflicts || w.slot === 'broken' || w.slot === 'dirty' || w.cards.some(attention))
  const text = [project.name, repo.name, repo.path, ...workspaces.flatMap(w =>
    [w.branch, w.base, w.head, w.path])].join(' ').toLowerCase()
  const extra = workspaces.filter(w => w.kind === 'worktree').length
  const extraFiles = workspaces.reduce((sum,w) => sum + (w.kind === 'worktree' ? w.changes?.total ?? 0 : 0), 0)
  return { project, repo, target, primary, groups, active, mainActive, otherActive, failed, issue, text, extra, extraFiles,
    accepting: groups.filter(g => g.card.acceptanceId).length,
    merging: groups.filter(g => g.card.phase === 'awaiting_merge').length,
    changes: (primary.changes?.total ?? 0) + extraFiles,
    conflicts: workspaces.reduce((sum, w) => sum + (w.changes?.conflicts ?? 0), 0),
    truncated: workspaces.some(w => w.changes?.truncated) }
})))
// A merge completes in the background. The board already receives its result
// over the event stream, so don't poll every repository while waiting for it.
watch(() => board.board?.cards, (cards, _, cleanup) => {
  if (!cards || props.suspended || document.hidden || !data.value) return
  const states = new Map(cards.map(c => [c.id, c.phase]))
  const changed = rows.value.some(r => r.groups.some(({ card }) => states.has(card.id) &&
    (states.get(card.id) ?? null) !== card.phase))
  if (!changed) return
  const update = setTimeout(() => { if (!props.suspended) void refresh() }, 350)
  cleanup(() => clearTimeout(update))
})
const totals = computed(() => {
  const all = rows.value
  return [
    { key: 'all', label: '全部', value: all.length, title: '全部仓库' },
    { key: 'accept', label: '待验收', value: all.reduce((n,r) => n + r.accepting, 0), title: '有待验收卡片的仓库，按验收卡计数' },
    { key: 'merge', label: '待合并', value: all.reduce((n,r) => n + r.merging, 0), title: '验收通过后等候合并的卡片' },
    { key: 'changes', label: '有改动', value: all.filter(r => r.changes).length, title: '主目录或工作树有未提交改动的仓库' },
    { key: 'trees', label: '工作树', value: all.reduce((n,r) => n + r.extra, 0), title: '额外工作树，不含主目录' },
    { key: 'running', label: '运行中', value: all.reduce((n,r) => n + r.active.length, 0), title: '本地运行中的服务数' },
    { key: 'issues', label: '需关注', value: all.filter(r => r.issue).length, title: '有冲突、阻塞或异常的仓库' },
  ] as const
})
// A successful merge changes card state and can remove the last match. Keep the
// active guide accessible through the final launch, until dismissed or refiltered.
function readingGuide(id:string) {
  return sections.value[id]?.tab === 'guide' && !collapsed.value.has(id) &&
    (expanded.value === id || filter.value === 'trees' || !!query.value)
}
const visible = computed(() => rows.value.filter(row => {
  if (readingGuide(row.repo.id)) return true
  switch (filter.value) {
    case 'accept': return row.accepting > 0
    case 'merge': return row.merging > 0
    case 'changes': return row.changes > 0
    case 'trees': return row.extra > 0
    case 'running': return row.active.length > 0
    case 'issues': return row.issue
    default: return true
  }
}).flatMap(row => {
  const eligible = row.groups.filter(g => filter.value === 'accept' ? g.card.acceptanceId :
    filter.value === 'merge' ? g.card.phase === 'awaiting_merge' : true)
  const matches = eligible.filter(group => matchCard(group.card, query.value) || group.children.some(c => matchCard(c, query.value)))
  const cardSearch = !!query.value && !row.text.includes(query.value)
  if (cardSearch && !matches.length && !readingGuide(row.repo.id)) return []
  const groups = cardSearch ? matches : eligible
  const section = sections.value[row.repo.id]
  const first = groups.find(g => g.card.id === section?.cardId) ??
    (filter.value === 'issues' ? groups.find(g => cardIssue(g) || attention(g.card) || needsSave(g.card, row.primary)) : null) ?? groups[0]
  const autoOpen = cardSearch || filter.value === 'trees'
  const focus = section ?? (filter.value === 'issues' && first ? { tab:'cards' as const, cardId:first.card.id } : undefined)
  const open = autoOpen ? !collapsed.value.has(row.repo.id) : expanded.value === row.repo.id
  const onlyTrees = filter.value === 'trees' && !cardSearch
  const cardsOpen = open && (focus ? focus.tab === 'cards' : !onlyTrees)
  return [{ ...row, first, groups, focus, autoOpen, onlyTrees, open, cardsOpen,
    saveBeforeMerge: first && needsSave(first.card, row.primary),
    canMerge: row.project.status !== 'archived' && row.repo.git === 'ready' && !!row.primary.head }]
}))
const count = computed(() => visible.value.reduce((n,r) => n + r.changes, 0) + (visible.value.some(r => r.truncated) ? '+' : ''))
const updated = computed(() => data.value ? new Date(data.value.checkedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '')
function toggle(id: string, autoOpen: boolean, focus?: DetailFocus) {
  if (focus) sections.value[id] = focus
  if (autoOpen) {
    if (focus || collapsed.value.has(id)) collapsed.value.delete(id)
    else collapsed.value.add(id)
  } else expanded.value = !focus && expanded.value === id ? '' : id
  void reveal(id)
}
async function reveal(id: string) {
  revealObserver?.disconnect()
  await nextTick()
  const area = scroll.value
  const row = area?.querySelector<HTMLElement>('[data-repo="' + CSS.escape(id) + '"].expanded')
  if (!area || !row) return
  // The preflight and the diff load after the accordion opens. Keep the actions
  // inside the scroll area only until the user chooses their own scroll position.
  const fit = () => {
    if (!row.isConnected) return
    const box = row.getBoundingClientRect()
    const bounds = area.getBoundingClientRect()
    const top = bounds.top + (area.querySelector<HTMLElement>('.pd-labels')?.offsetHeight ?? 0)
    if (box.bottom > bounds.bottom || box.top < top) {
      area.scrollTop += Math.min(box.top - top, Math.max(0, box.bottom - bounds.bottom + 5))
    }
  }
  fit()
  if (typeof ResizeObserver !== 'undefined') {
    revealObserver = new ResizeObserver(fit)
    revealObserver.observe(row)
  }
}
</script>

<template>
  <BaseDialog v-if="visibleDialog" title="项目总览" content-class="project-drawer" positioner-class="project-drawer-position"
    close-aria-label="关闭项目总览" :close-disabled="writing" :can-close="() => !writing" @close="emit('close')">
    <template #header-icon><FolderGit2 class="pd-brand" :size="19" /></template>
    <template #header-extra>
      <span class="pd-summary">{{ projects.length }} 个项目<span v-if="rows.length !== projects.length"> · {{ rows.length }} 个仓库</span></span>
      <div class="pd-search" :inert="writing">
        <Search :size="15" />
        <input ref="searchInput" v-model="search" aria-label="搜索项目、分支、路径或卡片" placeholder="搜索项目、分支、路径或卡片" />
        <button v-if="search" type="button" class="icon" aria-label="清除搜索" @click="search = ''; searchInput?.focus()"><X :size="14" /></button>
      </div>
      <button type="button" class="pd-settings" aria-label="合并设置" title="Git 与工作树设置" :disabled="writing" @click="emit('settings')"><Settings2 :size="15" /><span>合并设置</span></button>
      <button type="button" class="icon-button" title="刷新" aria-label="刷新项目总览" :disabled="loading || writing" @click="reload">
        <RefreshCw :size="15" :class="{ rotating: loading }" />
      </button>
    </template>
    <nav class="pd-tabs" aria-label="筛选项目" :inert="writing">
      <button v-for="m in totals" :key="m.key" type="button" :data-key="m.key" :title="m.title"
        :aria-pressed="filter === m.key" @click="filter = m.key">{{ m.label }}<span>{{ m.value }}</span></button>
    </nav>
    <div ref="scroll" class="pd-scroll" :aria-busy="loading || writing" :inert="writing"
      @wheel.passive="revealObserver?.disconnect()" @pointerdown.capture="revealObserver?.disconnect()" @keydown.capture="revealObserver?.disconnect()">
      <p v-if="error" class="pd-error" role="alert">{{ error }} <button class="pd-link" type="button" @click="refresh">重试</button></p>
      <p v-if="launcher.failure" class="pd-error" role="alert">启动器暂不可用 · {{ launcher.failure }}</p>
      <div v-if="!data && !error" class="pd-empty" role="status"><RefreshCw class="rotating" :size="18" /> 正在读取本地仓库…</div>
      <template v-if="visible.length">
        <div class="pd-columns pd-labels" aria-hidden="true">
          <span>项目与当前分支</span><span>本地改动</span><span>卡片与合并方向</span><span>启动与工具</span>
        </div>
        <article v-for="r in visible" :key="r.repo.id" class="pd-repo" :data-repo="r.repo.id" :class="{ expanded: r.open }" :aria-label="r.target.name">
          <div class="pd-columns pd-row">
            <button type="button" class="pd-identity" :aria-expanded="r.open" :aria-label="(r.open ? '收起 ' : '展开 ') + r.target.name"
              @click="toggle(r.repo.id, r.autoOpen)">
              <ChevronDown v-if="r.open" :size="15" /><ChevronRight v-else :size="15" />
              <span class="pd-name">
                <strong :title="r.target.name">{{ r.target.name }}</strong>
                <span :title="r.repo.path"><GitBranch :size="12" /> <code>{{ workspaceName(r.primary, r.repo) }}</code>
                </span>
              </span>
              <AlertCircle v-if="r.issue && !r.saveBeforeMerge" :size="14" class="pd-danger" aria-label="需关注" />
            </button>
            <div class="pd-local">
              <button type="button" class="pd-changes" :title="'主目录 · ' + files(r.primary)" :aria-label="r.target.name + ' 工作区'"
                @click="r.repo.git === 'plain' ? emit('git', r.project.id, r.repo.id, {tab:'workspace'}) : toggle(r.repo.id, r.autoOpen, { tab:'workspace' })">
                <span v-if="r.primary.changes?.conflicts" class="pd-danger">{{ r.primary.changes.conflicts }} 个冲突</span>
                <span v-else-if="r.primary.changes?.total" class="pd-dirty">未提交 {{ r.primary.changes.total }}{{ r.primary.changes.truncated ? '+' : '' }} 个文件</span>
                <span v-else-if="r.primary.changes"><Check :size="13" />主目录干净</span>
                <span v-else>{{ r.repo.git === 'plain' ? '初始化 Git' : '检查目录' }}</span>
                <small v-if="r.saveBeforeMerge">合并前需保存</small>
              </button>
              <button v-if="r.extra" class="pd-trees-link" type="button" :aria-label="r.target.name + ' 工作树'"
                @click="toggle(r.repo.id, r.autoOpen, {tab:'trees'})"><GitFork :size="12" />{{ r.extra }} 个工作树<span v-if="r.extraFiles"> · 未提交 {{ r.extraFiles }}</span></button>
            </div>
            <div v-if="r.first" class="pd-progress">
              <button class="pd-card-link" type="button" :title="r.first.card.title" :aria-expanded="r.cardsOpen" @click="toggle(r.repo.id, r.autoOpen, r.cardsOpen ? undefined : { tab:'cards', cardId:r.first.card.id })">
                <span><code>{{ cardCode(r.first.card) }}</code>
                  <span v-if="r.first.children.length"> · {{ r.first.children.length }} 项</span>
                  <small v-if="r.groups.length > 1">另 {{ r.groups.length - 1 }} 张</small>
                </span>
                <span class="pd-destination" v-if="r.first.card.directBranch">直接修改 {{ r.first.card.directBranch }} · 无需合并</span>
                <span class="pd-destination" v-else-if="r.first.card.mergedSource && r.first.card.target">已合入 <code>{{ r.first.card.target }}</code> · 来源已移除</span>
                <span class="pd-destination" v-else-if="r.first.workspace.branch && r.first.workspace.base"
                  :title="r.first.workspace.branch + ' → ' + r.first.workspace.base">
                  <code>{{ r.first.workspace.branch }}</code><ArrowRight :size="12" /><code>{{ r.first.workspace.base }}</code>
                </span>
                <span v-else class="pd-destination">{{ r.first.card.title }}</span>
              </button>
              <button type="button" class="pd-next" :data-phase="r.first.card.phase" :class="{ accept: r.first.card.acceptanceId }"
                :aria-label="r.target.name + ' ' + cardCode(r.first.card) + ' ' + deliveryLabel(r.first)"
                :aria-expanded="r.first.card.acceptanceId || r.first.card.phase === 'awaiting_merge' ? r.cardsOpen : undefined"
                @click="r.first.card.acceptanceId || r.first.card.phase === 'awaiting_merge'
                  ? toggle(r.repo.id, r.autoOpen, r.cardsOpen ? undefined : { tab:'cards', cardId:r.first.card.id }) : emit('card', r.first.card.id)">
                {{ deliveryLabel(r.first) }}<ChevronDown v-if="r.cardsOpen" :size="13" /><ChevronRight v-else :size="13" />
              </button>
            </div>
            <div v-else class="pd-progress pd-muted">
              {{ r.primary.issue || (r.repo.git === 'plain' ? '未初始化 Git' : '暂无关联卡片') }}
              <button v-if="r.canMerge" type="button" class="pd-next" @click="toggle(r.repo.id, r.autoOpen, {tab:'guide'})"><GitMerge :size="14" />合并引导</button>
            </div>
            <div class="pd-operations">
              <button v-if="r.otherActive?.workspace" type="button" class="pd-running pd-tree-live" :title="r.otherActive.workspace.path"
                @click="launcher.open({...r.target,workspace:r.otherActive.workspace})">
                <i />{{ r.otherActive.workspace.kind === 'preview' ? '验收' : '工作树' }}
                {{ r.active.length-r.mainActive.length > 1 ? '×'+(r.active.length-r.mainActive.length) : r.otherActive.port ? ':'+r.otherActive.port : '' }}
              </button>
              <template v-if="r.mainActive.length">
                <button type="button" class="pd-running" :title="'查看 ' + r.target.name + ' 主目录服务'" @click="launcher.open(r.target)">
                  <i />主目录{{ r.mainActive.length > 1 ? ' ×' + r.mainActive.length : r.mainActive[0]?.port ? ':' + r.mainActive[0].port : '' }}
                </button>
                <button class="icon stop" :disabled="launcher.busy.has(r.repo.id)" type="button" :aria-label="'停止 ' + r.target.name + ' 主目录服务'" title="仅停止主目录服务" @click="launcher.operate(r.target, 'stop')"><Square :size="13" /></button>
              </template>
              <button v-else-if="launcher.counts[r.repo.id] === 0 && r.repo.git !== 'missing'" type="button" class="pd-start setup"
                :aria-label="'配置启动 ' + r.target.name" title="设置一键启动命令" @click="launcher.open(r.target, 'config')"><Settings2 :size="13" />配置</button>
              <button v-else type="button" class="pd-start" :disabled="launcher.busy.has(r.repo.id) || r.project.status === 'archived' || r.repo.git === 'missing' || !!launcher.failure"
                :aria-label="'启动 ' + r.target.name + ' 主目录'" :title="'使用主目录现有代码，包含本地改动 · ' + r.repo.path"
                @click="launcher.operate(r.target, 'start')"><Play :size="13" />{{ launcher.busy.has(r.repo.id) ? '启动中' : '启动主目录' }}</button>
              <button class="icon" :class="{ 'pd-danger': r.failed }" type="button" :title="r.failed ? '启动失败，查看日志' : '项目启动器与日志'" :aria-label="r.target.name + ' 启动器与日志'" @click="launcher.open(r.target)"><SquareTerminal :size="16" /></button>
              <button class="icon" type="button" title="开发账号" :aria-label="r.target.name + ' 开发账号'" @click="launcher.open(r.target, 'accounts')"><KeyRound :size="15" /></button>
              <button v-if="r.canMerge && r.first" class="icon" type="button" title="合并引导 · 多个需求联合验收、逐项合并与启动" :aria-label="r.target.name + ' 合并引导'"
                @click="toggle(r.repo.id, r.autoOpen, {tab:'guide',cardId:r.first.card.id})"><GitMerge :size="16" /></button>
              <button class="icon" type="button" title="Git 管理" :aria-label="r.target.name + ' Git 管理'" @click="emit('git', r.project.id, r.repo.id)"><FolderGit2 :size="16" /></button>
            </div>
          </div>
          <OverviewDetails v-if="r.open" v-model:guide="guides[r.repo.id]" v-model:folds="folds" :repo="r.repo" :project-id="r.project.id" :archived="r.project.status === 'archived'"
            :groups="r.groups" :query="query" :only-trees="r.onlyTrees" :focus="r.focus" :revision="revision"
            @focus="view => toggle(r.repo.id, r.autoOpen, view)" @changed="changed" @busy="setBusy"
            @card="emit('card', $event)" @terminal="emit('terminal', r.project.id, $event)"
            @git="focus => emit('git', r.project.id, r.repo.id, focus)" @filter="emit('filter', r.project.id)"
            @config="launcher.open(r.target, 'config')" />
        </article>
      </template>
      <div v-else-if="data" class="pd-empty">
        <FolderOpen :size="25" />
        <p>{{ !data.projects.length ? '在看板引入项目后，即可查看仓库和启动服务。' : query ? '没有匹配的项目或卡片' : filter === 'merge' ? '暂无待合并的卡片。独立分支验收通过后，可选择稍后合并。' : '当前筛选下没有项目' }}</p>
        <button v-if="query || filter !== 'all'" type="button" class="pd-link" @click="search = ''; filter = 'all'">查看全部</button>
      </div>
    </div>
    <footer v-if="data" class="pd-footer" :inert="writing">
      <span>{{ visible.length }} 个仓库 · {{ count }} 个未提交文件</span>
      <label v-if="data.projects.some(p=>p.status === 'archived')"><input v-model="archived" type="checkbox" /> 包含已归档</label>
      <span class="pd-updated" title="可见时每 30 秒刷新一次">{{ updated }} 更新</span>
    </footer>
  </BaseDialog>
</template>

<style src="./overview.css"></style>

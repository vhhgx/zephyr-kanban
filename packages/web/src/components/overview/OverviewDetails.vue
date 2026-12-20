<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, ChevronDown, ChevronRight, Copy, FolderOpen, GitFork, GitMerge, Play, SquareTerminal } from '@lucide/vue'
import type { OverviewRepository, OverviewWorkspace } from '@zephyr-kanban/core'
import { cardCode } from '../../card-code.ts'
import { showToast } from '../../toast.ts'
import type { GitFocus } from '../git/useGitManager.ts'
import { cardState, deliveryAdvice, files, matchCard, mergeFocus, slotNames, workspaceName, type DetailFocus, type Group } from './overview.ts'
import OverviewDelivery from './OverviewDelivery.vue'
import OverviewGit from './OverviewGit.vue'
import MergeGuide from './MergeGuide.vue'
import type { GuideDraft } from './overview.ts'
import { launcherApi, useLauncherStore } from '../../stores/launcher.ts'

const props = defineProps<{
  projectId: string
  repo: OverviewRepository
  groups: Group[]
  query: string
  onlyTrees: boolean
  focus?: DetailFocus | undefined
  revision: number
  archived: boolean
}>()
const emit = defineEmits<{
  card: [id: string]; git: [focus: GitFocus]; terminal: [path: string]; filter: []; config: []
  focus: [value: DetailFocus]; changed: []; busy: [value: boolean]
}>()
const primary = computed(() => props.repo.workspaces[0]!)
const launcher = useLauncherStore()
const guide = defineModel<GuideDraft | undefined>('guide')
const trees = computed(() => props.repo.workspaces.filter(w => w.kind === 'worktree'))
const toggles = defineModel<Record<string, boolean>>('folds', { required: true })
const group = computed(() => props.groups.find(g => g.card.id === props.focus?.cardId) ?? props.groups[0])
const hasGit = computed(() => props.repo.git === 'ready')
const canApprove = computed(() => !props.archived && (group.value?.card.acceptanceId || group.value?.card.phase === 'awaiting_merge'))
const tabs = computed(() => [
  { tab:'cards', name:canApprove.value ? '卡片验收' : '关联卡片', count:props.groups.length, show:!!group.value },
  { tab:'guide', name:'合并引导', show:hasGit.value && !!primary.value.head && !props.archived },
  { tab:'workspace', name:'主目录改动', count:primary.value.changes?.total, show:true },
  { tab:'trees', name:'工作树', count:trees.value.length, show:trees.value.length > 0 },
  { tab:'merge', name:'合并分支', show:hasGit.value && !!primary.value.head && !props.archived },
] as const)
const focus = computed<DetailFocus>(() => {
  if (props.focus && tabs.value.some(t => t.show && t.tab === props.focus?.tab)) return props.focus
  return { tab: props.onlyTrees && trees.value.length ? 'trees' : group.value ? 'cards' : 'workspace' }
})
function select(value: DetailFocus) {
  if (value.tab === 'workspace' && !hasGit.value && props.repo.git === 'plain') return emit('git', { tab: 'workspace' })
  emit('focus', group.value ? { cardId:group.value.card.id, ...value } : value)
}
function selectDelivery(id: string) {
  const item = props.groups.find(g => g.card.id === id || g.card.acceptanceId === id)
  if (item) select({ tab:'cards', cardId:item.card.id })
  else emit('card', id)
}
function owner(w: OverviewWorkspace) {
  return props.groups.find(g => g.workspace === w && (g.card.acceptanceId || g.card.phase === 'awaiting_merge'))
}
const children = computed(() => {
  const all = group.value?.children ?? []
  const matches = all.filter(c => matchCard(c, props.query))
  return matches.length ? matches : all
})
const expanded = computed(() => group.value && (toggles.value[group.value.card.id] ??
  group.value.children.some(c => matchCard(c, props.query))))
function treeSummary(tree: OverviewWorkspace) {
  if (tree.issue) return tree.issue
  if (tree.slot === 'preview') return tree.changes?.total ? '验收目录有改动，仅在此处生效' : '仅供验收，无需合并'
  if (tree.slot === 'dirty' || tree.changes?.total) return files(tree) + ' · 请在该工作树保存改动后再合并'
  if (tree.locked) return '工作树已锁定，请先在 Git 管理中检查'
  if (tree.slot === 'idle' && !tree.branch) return '可自动复用，无需合并'
  if (tree.slot === 'leased') return '正在使用，请等待执行结束'
  if (!tree.branch) return '游离提交，请在 Git 管理中确认是否保留'
  if (tree.ahead === 0) return '目标分支已包含这些提交，无需合并'
  if (tree.ahead && tree.base) return '相对 ' + tree.base + ' 领先 ' + tree.ahead + ' 个提交 · 改动 ' + tree.committed + ' 个文件'
  return '请在 Git 管理中检查分支'
}
async function copy(path: string) {
  try { await navigator.clipboard.writeText(path); showToast('路径已复制', 'success') }
  catch { showToast('当前浏览器无法写入剪贴板', 'error') }
}
function running(w: OverviewWorkspace) {
  return !!w.workspaceId && launcher.list(props.repo.id, w.workspaceId).some(s => !s.endedAt)
}
async function openTree(w: OverviewWorkspace) {
  const project = { id:props.projectId, repoId:props.repo.id, name:props.repo.name, path:props.repo.path }
  try {
    const { workspaces } = await launcherApi.choices(project)
    const workspace = workspaces.find(item => item.id === w.workspaceId && item.path === w.path)
    if (!workspace || workspace.head !== w.head) {
      emit('changed')
      return showToast('工作树已变化，请重新选择','error')
    }
    const selected = { ...project, workspace }
    launcher.open(selected)
    if (!running(w) && !workspace.blocked && workspace.kind !== 'preview') {
      const config = await launcherApi.load(selected)
      if (config.services.length && !config.problem && !config.install?.length) await launcher.operate(selected,'start')
    }
  } catch (e) { showToast(e instanceof Error ? e.message : '无法打开工作树','error') }
}
</script>

<template>
  <div class="pd-detail">
    <div class="pd-section-bar">
      <nav class="pd-sections" :aria-label="repo.name + ' 详情'">
        <template v-for="t in tabs" :key="t.tab">
          <button v-if="t.show" type="button" :data-section="t.tab" :aria-pressed="focus.tab === t.tab"
            @click="focus.tab !== t.tab && select({ tab:t.tab })">
            <GitMerge v-if="t.tab === 'guide'" :size="14" />
            {{ t.name }}<small v-if="'count' in t && t.count">{{ t.count }}</small>
          </button>
        </template>
      </nav>
      <div class="pd-shortcuts">
        <button type="button" class="pd-link" @click="$emit('filter')">在看板中筛选<ArrowUpRight :size="13" /></button>
        <button type="button" class="pd-link" @click="$emit('config')">启动配置<ArrowUpRight :size="13" /></button>
      </div>
    </div>
    <MergeGuide v-if="focus.tab === 'guide'" v-model="guide" :repo="repo" :project-id="projectId" :initial-card="focus.cardId"
      :revision="revision" @busy="emit('busy',$event)" @changed="emit('changed')" @trees="select({tab:'trees'})"
      @terminal="emit('terminal',$event)" @git="emit('git',$event)" @card="emit('card',$event)" />
    <div v-else-if="focus.tab === 'cards' && group" class="pd-group">
      <div v-if="groups.length > 1" class="pd-group-picker" aria-label="切换关联卡片">
        <button v-for="g in groups" :key="g.card.id" type="button" :title="g.card.title" :aria-pressed="group.card.id === g.card.id"
          @click="select({ tab:'cards', cardId:g.card.id })">
          <code>{{ cardCode(g.card) }}</code>{{ cardState(g.card) }}
        </button>
      </div>
      <OverviewDelivery v-if="canApprove" :key="[group.card.id, group.card.acceptanceId, group.card.phase, group.card.verifiedHead, revision].join('/')"
        :repo="repo" :project-id="projectId" :group="group" @busy="emit('busy', $event)" @changed="emit('changed')"
        @card="emit('card', $event)" @workspace="select({ tab:'workspace' })" @trees="select({ tab:'trees' })">
        <template #guide>
          <button type="button" class="pd-link" @click="select({tab:'guide'})"><GitMerge :size="14" />合并引导</button>
        </template>
        <template #tasks>
          <button v-if="group.children.length" type="button" class="pd-fold" :aria-expanded="!!expanded"
            @click="toggles[group.card.id] = !expanded">
            <ChevronDown v-if="expanded" :size="13" /><ChevronRight v-else :size="13" />
            {{ group.children.length }} 项子任务
          </button>
        </template>
      </OverviewDelivery>
      <template v-else>
        <div class="pd-inactive">
          <button type="button" class="pd-card-title" :title="group.card.title" @click="emit('card', group.card.id)">
            <code>{{ cardCode(group.card) }}</code><strong>{{ group.card.title }}</strong><ArrowUpRight :size="13" />
          </button>
          <button v-if="group.children.length" class="pd-fold" type="button" :aria-expanded="!!expanded"
            @click="toggles[group.card.id] = !expanded">{{ expanded ? '收起' : '展开' }} {{ group.children.length }} 项子任务</button>
          <span>{{ cardState(group.card) }}</span>
        </div>
        <p>{{ deliveryAdvice(group, primary, repo.workspaces) }}</p>
        <button v-if="group.card.phase === 'merged' && group.card.target && !archived" type="button" class="pd-link"
          @click="guide = {target:group.card.target, sources:[]}; select({tab:'guide'})">运行目标分支 {{ group.card.target }}<ArrowUpRight :size="13" /></button>
      </template>
      <div v-if="group.children.length && expanded" class="pd-children">
        <button type="button" v-for="c in children" :key="c.id" :title="c.title" @click="emit('card', c.id)">
          <code>{{ cardCode(c) }}</code><span>{{ c.title }}</span>
          <small v-if="c.manualChecks || c.phase !== group.card.phase" :data-phase="c.phase">{{ cardState(c) }}</small>
        </button>
      </div>
    </div>
    <div v-else-if="focus.tab === 'trees'" class="pd-trees">
      <div v-for="w in trees" :key="w.path!" class="pd-tree">
        <div class="pd-tree-info">
          <strong><GitFork :size="14" /><code>{{ w.previewLabel || workspaceName(w, repo) }}</code>
            <small v-if="w.slot">{{ slotNames[w.slot] }}</small>
          </strong>
          <span>{{ treeSummary(w) }}</span>
        </div>
        <div v-if="w.path" class="pd-path">
          <button class="path" type="button" :title="'复制路径 ' + w.path" @click="copy(w.path)">
            <code dir="rtl"><bdi>{{ w.path }}</bdi></code><Copy :size="12" />
          </button>
          <button v-if="!w.issue" class="icon" title="在工作树打开终端" type="button" :aria-label="'在工作树打开终端 ' + w.path"
            @click="emit('terminal', w.path)"><SquareTerminal :size="15" /></button>
          <button v-if="!archived && w.workspaceId && !w.issue && !w.locked && (!w.slot || w.slot === 'preview')" class="pd-link"
            type="button" :aria-label="'打开工作树启动器 ' + w.path" @click="openTree(w)">
            <Play :size="13" />{{ running(w) ? '运行中 · 查看日志' : w.slot === 'preview' ? '验收启动器' : '从此处启动' }}
          </button>
        </div>
        <button v-if="!archived && owner(w)" class="pd-link" type="button"
          @click="select({ tab:'cards', cardId:owner(w)!.card.id })">查看关联验收</button>
        <button v-else-if="!archived && w.branch && w.base && !w.issue && !w.slot && !w.locked && w.ahead && !w.changes?.total"
          type="button" class="button button-secondary" @click="select(mergeFocus(w))">
          <GitMerge :size="14" />合并到 {{ w.base }}
        </button>
      </div>
      <button class="pd-link" type="button" @click="emit('git', { tab:'trees' })">管理工作树<ArrowUpRight :size="13" /></button>
    </div>
    <template v-else>
      <div v-if="focus.tab === 'workspace'" class="pd-path">
        <FolderOpen :size="15" />
        <button class="path" type="button" :title="'复制路径 ' + repo.path" @click="copy(repo.path)"><code>{{ repo.path }}</code><Copy :size="12" /></button>
        <button v-if="repo.git !== 'missing'" class="icon" type="button" title="在主目录打开终端" aria-label="在主目录打开终端"
          @click="emit('terminal', repo.path)"><SquareTerminal :size="15" /></button>
      </div>
      <OverviewGit v-if="hasGit && !archived" :key="[focus.tab, focus.source, focus.target, revision].join('/')"
        :repo="repo" :project-id="projectId" :focus="focus" :can-return="!!group"
        @busy="emit('busy', $event)" @changed="emit('changed')" @git="emit('git', $event)" @delivery="selectDelivery"
        @workspace="select({ tab:'workspace' })" @back="select({tab:'cards'})" @terminal="emit('terminal', $event)" />
      <p v-else>{{ primary.issue || files(primary) }}
        <button v-if="repo.git !== 'missing'" class="pd-link" type="button" @click="emit('git', { tab:'workspace' })">
          {{ hasGit ? '查看工作区' : '打开 Git 管理并初始化' }}<ArrowUpRight :size="13" />
        </button>
      </p>
    </template>
  </div>
</template>

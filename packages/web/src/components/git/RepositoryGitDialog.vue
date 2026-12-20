<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import {
  Archive, Check, ChevronUp, CircleAlert, FileDiff, GitBranch,
  Network, RefreshCw, Server, X,
} from '@lucide/vue'
import type { Project } from '@zephyr-kanban/core'
import DiffViewerDialog from '../DiffViewerDialog.vue'
import GitBranches from './GitBranches.vue'
import GitToolbar from './GitToolbar.vue'
import GitWorkspace from './GitWorkspace.vue'
import GitTrees from './GitTrees.vue'
import GitReferences from './GitReferences.vue'
import GitSheets from './GitSheets.vue'
import { provideGit, dateText, type GitFocus } from './useGitManager.ts'
import './git.css'

const props = defineProps<{ project: Project; toolbar: HTMLElement | null; focus?: GitFocus | undefined }>()
const emit = defineEmits<{ changed: []; openCard: [id: string]; terminal: [projectId: string, cwd: string] }>()
const { snapshot, tab, sheet, load, initialize, busy, cancel, cancellable, elapsed, loading, error, notice, log, draft } =
  provideGit(props.project.id, () => emit('changed'), props.project.repoId)
if (props.focus) {
  const { tab: initial, compare } = props.focus
  tab.value = initial
  if (compare) watch(snapshot, state => {
    const source = 'refs/heads/' + compare.source
    if (state?.refs.some(r => r.ref === source) && state.refs.some(r => r.ref === 'refs/heads/' + compare.target))
      sheet.value = { kind: 'merge', source, target: compare.target, compare: true }
    else notice.value = '分支已变化，请重新选择要比较的分支'
  }, { once: true })
}
const logs = shallowRef(false)
const diff = shallowRef<string | null>(null)
const nav = computed(() => [
  { key: 'branches', title: '分支与历史', icon: GitBranch },
  { key: 'workspace', title: '工作区', icon: FileDiff, count: snapshot.value?.files.length },
  { key: 'trees', title: '工作树', icon: Network, count: snapshot.value?.trees.length },
  { key: 'stash', title: 'Stash', icon: Archive, count: snapshot.value?.stashes.length },
  { key: 'remotes', title: '远程仓库', icon: Server, count: snapshot.value?.remotes.length },
] as const)

function canClose() {
  return !busy.value && !sheet.value && diff.value === null && (!draft.value.trim() || window.confirm('关闭后将丢弃尚未提交的信息草稿，确定关闭？'))
}
defineExpose({ canClose, busy, locked: computed(() => !!busy.value || !!sheet.value || diff.value !== null) })
</script>

<template>
    <template v-if="snapshot">
      <Teleport v-if="toolbar" :to="toolbar"><GitToolbar /></Teleport>
      <GitToolbar v-else />
      <section class="gm-main" :aria-busy="!!busy || loading">
        <nav aria-label="Git 管理功能" class="gm-nav">
          <button v-for="item in nav" :key="item.key" :aria-current="tab === item.key ? 'page' : undefined" @click="tab = item.key">
            <component :is="item.icon" :size="16" />{{ item.title }}
            <small v-if="'count' in item && item.count">{{ item.count }}</small>
          </button>
        </nav>
        <div class="gm-page" :data-tab="tab">
          <div v-if="error || (notice && !busy)" :class="['gm-message', { 'is-error': error }]" :role="error ? 'alert' : 'status'">
            <CircleAlert v-if="error" :size="16" /><Check v-else :size="16" />
            <span>{{ error || notice }}</span>
            <button aria-label="关闭提示" @click="error = ''; notice = ''"><X :size="15" /></button>
          </div>
          <div v-if="snapshot.active" class="gm-hint">当前仓库有 {{ snapshot.active }} 个 Agent 任务正在执行，完成后刷新即可操作。</div>
          <div v-if="!snapshot.head && tab === 'workspace'" class="gm-hint">尚无提交。请先检查 .gitignore，暂存需要管理的文件并完成首次提交，再创建分支或工作树。</div>
          <GitBranches v-if="tab === 'branches'" @card="emit('openCard', $event)" />
          <GitWorkspace v-else-if="tab === 'workspace'" @diff="diff = ''" />
          <GitTrees v-else-if="tab === 'trees'" @card="emit('openCard', $event)" @terminal="emit('terminal', project.id, $event)" @diff="diff = $event" />
          <GitReferences v-else :key="tab" :tab="tab" />
        </div>
      </section>
      <footer class="gm-footer">
        <RefreshCw v-if="busy || loading" :size="13" class="gm-spin" />
        <span v-if="busy || loading" role="status">{{ busy || '读取仓库' }}中…{{ elapsed ? ' ' + elapsed + 's' : '' }}</span>
        <button v-if="cancellable" @click="cancel">取消操作</button>
        <template v-if="!busy && !loading">
          <span class="gm-indicator" :class="{ changed: snapshot.files.length }" />
          <button @click="tab = 'workspace'">{{ snapshot.files.length ? snapshot.files.length + ' 个文件变更' : '工作区干净' }}</button>
          <span class="gm-fetch-time">{{ snapshot.fetchedAt ? '最近获取 ' + dateText(snapshot.fetchedAt) : '尚未获取远程更新' }}</span>
        </template>
        <button class="gm-logs-toggle" :aria-expanded="logs" @click="logs = !logs">操作日志 <ChevronUp :size="13" /></button>
      </footer>
      <div v-if="logs" class="gm-logs">
        <span v-if="!log.length">本次打开后还没有操作</span>
        <div v-for="(entry, i) in log" :key="i" :class="{ 'gm-danger': entry.failed }">{{ entry.time }}　{{ entry.message }}</div>
      </div>
      <GitSheets v-if="sheet" :key="sheet.kind" :sheet="sheet" @terminal="emit('terminal', project.id, project.path)" @card="emit('openCard', $event)" />
    </template>
    <div v-else-if="loading" class="gm-empty" role="status">
      <RefreshCw :size="20" class="gm-spin" />正在读取仓库…
    </div>
    <div v-else class="gm-setup" :aria-busy="!!busy">
      <h3>{{ error ? '无法打开 Git 仓库' : '此目录还不是 Git 仓库' }}</h3>
      <code>{{ project.path }}</code>
      <p v-if="error" role="alert" class="gm-danger">{{ error }}</p>
      <p v-else>将在此目录创建本地仓库，初始分支为 <strong>main</strong>。<br>不会自动暂存、提交或推送文件。</p>
      <div class="gm-buttons">
        <button class="button button-secondary" :disabled="!!busy" @click="load">重新读取</button>
        <button v-if="!error" class="button button-primary" :disabled="!!busy" @click="initialize">
          <RefreshCw v-if="busy" class="gm-spin" :size="15" /><GitBranch v-else :size="15" />
          {{ busy ? '初始化中…' : '初始化仓库' }}
        </button>
      </div>
    </div>
  <DiffViewerDialog v-if="diff !== null" :project-id="project.id" :repo-id="project.repoId" v-bind="diff ? { cardId: diff } : {}" :title="'代码差异 · ' + project.name" @close="diff = null" />
</template>

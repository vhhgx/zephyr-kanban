<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Archive, ArrowUpRight, Check, RefreshCw } from '@lucide/vue'
import type { GitPatchQuery, OverviewRepository } from '@zephyr-kanban/core'
import GitMerge from '../git/GitMerge.vue'
import GitPatchQueryView from '../git/GitPatchQuery.vue'
import { provideGit, type GitFocus, type PinnedMerge, type Sheet } from '../git/useGitManager.ts'
import type { DetailFocus } from './overview.ts'
import '../git/git.css'

const props = defineProps<{
  projectId: string
  repo: OverviewRepository
  focus: DetailFocus
  canReturn: boolean
  guided?: PinnedMerge | undefined
}>()
const emit = defineEmits<{
  git: [focus: GitFocus]; terminal: [path: string]; delivery: [id: string]; workspace: []; back: []
  busy: [busy: boolean]; changed: []
}>()
// Use the same snapshot, version lock, comparison and merge request as Git management.
const { snapshot, loading, busy, load, error, notice, run, locals } = provideGit(props.projectId, () => {
  if (!error.value) emit('changed')
}, props.repo.id)
watch(busy, value => emit('busy', !!value), { flush: 'sync' })
const isMerge = computed(() => props.focus.tab === 'merge')
const selected = shallowRef<GitPatchQuery>()
const confirmStash = ref(false)
const version = ref(0)
watch(snapshot, () => {
  version.value++
  selected.value = undefined
  confirmStash.value = false
})
const files = computed(() => snapshot.value?.files.filter(f => f.unstaged !== '?' || !f.path.startsWith('.zephyr/')) ?? [])
const tracked = computed(() => files.value.filter(f => f.unstaged !== '?'))
const blocked = computed(() => !!(snapshot.value?.active || snapshot.value?.operation || tracked.value.some(file => file.conflict)))
const sheet = computed<Extract<Sheet, {kind: 'merge'}>>(() => {
  const { source, target } = props.focus
  const base = target || snapshot.value?.base
  return {
    kind: 'merge',
    ...(source ? { source: 'refs/heads/' + source } : {}),
    ...(base && base !== source ? { target: base } : {}),
  }
})
async function stash() {
  if (!confirmStash.value || busy.value || blocked.value || !tracked.value.length) return
  await run({ type: 'stash', untracked: false, message: 'Zephyr · ' + (snapshot.value?.current ?? 'HEAD') + ' · 合并前保存' })
}
</script>

<template>
  <section class="gm pd-git">
    <div class="pd-git-head">
      <strong v-if="isMerge">合并到本地分支</strong>
      <template v-else>
        <strong>主目录</strong><code>{{ snapshot?.current ?? repo.workspaces[0]?.branch ?? 'HEAD' }}</code>
        <span v-if="snapshot">{{ new Set(files.map(f => f.path)).size }} 个未提交文件</span>
      </template>
      <button type="button" class="pd-link" @click="emit('git', { tab: isMerge ? 'branches' : 'workspace' })">
        {{ isMerge ? '分支与历史' : '查看与提交' }}<ArrowUpRight :size="13" />
      </button>
      <button class="icon" type="button" :disabled="loading || !!busy" aria-label="重新读取仓库" title="重新读取仓库" @click="load">
        <RefreshCw :size="14" :class="{ rotating: loading }" />
      </button>
    </div>
    <p v-if="error" role="alert" class="gm-hint gm-danger">{{ error }}</p>
    <div v-else-if="notice" role="status" class="pd-feedback">
      <Check :size="15" />{{ notice }}
      <button v-if="!isMerge" type="button" class="pd-link" @click="emit('git', { tab: 'stash' })">查看 Stash</button>
      <button v-if="canReturn" type="button" class="pd-link" @click="emit('back')">返回卡片</button>
    </div>
    <p v-if="loading" role="status">正在读取仓库…</p>
    <template v-else-if="snapshot">
      <template v-if="isMerge">
        <p v-if="!snapshot.head">当前仓库还没有提交，请先在工作区完成首次提交。</p>
        <p v-else-if="locals.length < 2">当前只有一个本地分支，无需合并。</p>
        <GitMerge v-else :key="version" :sheet="sheet" inline :guided="guided" @terminal="emit('terminal', repo.path)"
          @card="emit('delivery', $event)" @workspace="emit('workspace')" />
      </template>
      <template v-else>
        <div v-if="confirmStash" class="pd-stash">
          <p>将主目录中 {{ tracked.length }} 个已跟踪文件的修改保存到 Stash，并清空这些文件的暂存和工作区改动。未跟踪文件会保留。之后可在 Git 管理中恢复。</p>
          <div class="pd-buttons">
            <button type="button" class="button button-secondary" @click="confirmStash = false">取消</button>
            <button type="button" class="button button-primary" :disabled="!!busy || blocked" @click="stash">确认保存到 Stash</button>
          </div>
        </div>
        <div v-else-if="tracked.length && snapshot.head" class="pd-buttons">
          <span>{{ blocked ? '请先结束运行任务或处理未完成的 Git 操作。' : '只保存主目录中已跟踪的改动，不会自动合并。' }}</span>
          <button class="button button-secondary" type="button" :disabled="!!busy || blocked" @click="confirmStash = true">
            <Archive :size="14" />保存到 Stash
          </button>
        </div>
        <div v-if="files.length" class="pd-files">
          <div v-for="(file, index) in files" :key="index">
            <code :title="file.path">{{ file.path }}</code>
            <span v-if="file.conflict" class="pd-danger">冲突</span>
            <button v-if="file.staged && !file.conflict" type="button" class="pd-link"
              :aria-pressed="selected?.kind === 'staged' && selected.path === file.path"
              @click="selected = { kind:'staged', path:file.path }">已暂存</button>
            <button v-if="file.unstaged" type="button" class="pd-link"
              :aria-pressed="selected?.kind === 'unstaged' && selected.path === file.path"
              @click="selected = { kind:'unstaged', path:file.path }">{{ file.unstaged === '?' ? '未跟踪' : '未暂存' }}</button>
          </div>
        </div>
        <p v-else>主目录干净，没有待提交的项目文件。</p>
        <GitPatchQueryView v-if="selected" :query="selected" />
        <p v-if="snapshot.files.length > files.length" class="pd-muted">已单独排除 {{ snapshot.files.length - files.length }} 个未跟踪的 .zephyr 内部文件。</p>
      </template>
    </template>
    <p v-else-if="!error">当前目录不是 Git 仓库，请先打开 Git 管理进行初始化。</p>
  </section>
</template>

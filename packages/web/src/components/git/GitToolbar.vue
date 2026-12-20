<script setup lang="ts">
import { Archive, ArrowDown, ArrowUp, ChevronDown, CloudDownload, GitBranch, GitMerge, Plus, RefreshCw } from '@lucide/vue'
import { computed } from 'vue'
import { useGit, shortRef } from './useGitManager.ts'

const { repo, current, locals, tab, historyFilter, loading, busy, load, run, open, confirm, history } = useGit()
const disabled = computed(() => !!busy.value || loading.value || !!repo.value.active)
function select(event: Event) {
  const el = event.target as HTMLSelectElement
  const name = el.value
  el.value = repo.value.current ?? ''
  if (name && name !== repo.value.current) confirm({ type: 'switch', name }, '切换分支', '将项目工作区切换到 ' + name + '，开发主分支设置保持不变。')
}
function sync(kind: 'pull' | 'push') {
  if (!repo.value.remotes.length) { tab.value = 'remotes'; return }
  if (current.value) open({ kind, name: current.value.name })
}
</script>

<template>
  <div class="gm-toolbar">
    <label class="gm-current" :title="'当前分支 · ' + (repo.current || repo.head)">
      <GitBranch :size="16" /><code>{{ repo.current || repo.head?.slice(0, 8) || '暂无提交' }}</code><ChevronDown :size="14" />
      <select aria-label="切换当前分支" :disabled="disabled" :value="repo.current || ''" @change="select">
        <option v-if="!current" :value="repo.current || ''" disabled>{{ repo.current || '游离 HEAD' }}</option>
        <option v-for="b in locals" :key="b.ref" :disabled="repo.trees.some(t => !t.main && t.branch === b.name)" :value="b.name">{{ b.name }}</option>
      </select>
    </label>
    <div v-if="current?.upstream" class="gm-tracking" :title="shortRef(current.upstream)">
      <button v-if="current.ahead" :aria-label="'查看 ' + current.ahead + ' 个未推送提交'" @click="history(current.ref, current.upstream)"><ArrowUp :size="13" />{{ current.ahead }}</button>
      <button v-if="current.behind" :aria-label="'查看 ' + current.behind + ' 个待拉取提交'" @click="history(current.upstream, current.ref)"><ArrowDown :size="13" />{{ current.behind }}</button>
    </div>
    <div class="gm-buttons gm-sync">
      <button :disabled="disabled" title="获取所有远程更新" @click="repo.remotes.length ? run({ type: 'fetch', remote: null }) : tab = 'remotes'"><CloudDownload :size="15" /><span>获取</span></button>
      <button :disabled="disabled || !current" title="拉取当前分支" @click="sync('pull')"><ArrowDown :size="15" /><span>拉取</span></button>
      <button :disabled="disabled || !current" title="推送当前分支" @click="sync('push')"><ArrowUp :size="15" /><span>推送</span></button>
    </div>
    <div class="gm-buttons gm-right">
      <button title="刷新仓库" aria-label="刷新仓库" :disabled="loading || !!busy" @click="load"><RefreshCw :size="15" :class="{ 'gm-spin': loading }" /></button>
      <button :disabled="disabled || !locals.length" @click="open({ kind: 'merge' })"><GitMerge :size="15" />合并分支</button>
      <button v-if="tab === 'branches'" class="button button-primary" :disabled="disabled || !repo.refs.length" @click="open({ kind: 'create', base: historyFilter.ref || current?.ref || repo.refs[0]!.ref })"><Plus :size="15" />新建分支</button>
      <button v-else-if="tab === 'trees'" class="button button-primary" :disabled="disabled || !repo.refs.length" @click="open({ kind: 'create', tree: true })"><Plus :size="15" />新建工作树</button>
      <button v-else-if="tab === 'remotes'" class="button button-primary" :disabled="disabled" @click="open({ kind: 'remote' })"><Plus :size="15" />添加远程仓库</button>
      <button v-else class="button button-primary" :disabled="disabled || !repo.files.length || !repo.head" @click="open({ kind: 'stash' })"><Archive :size="15" />保存到 Stash</button>
    </div>
  </div>
</template>

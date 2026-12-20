<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ArchiveRestore, CloudDownload, FileDiff, GitBranch, Pencil, Server, Trash2 } from '@lucide/vue'
import GitPatchQuery from './GitPatchQuery.vue'
import { dateText, useGit, useQuery } from './useGitManager.ts'
import MergeImpact from './MergeImpact.vue'

const props = defineProps<{ tab: 'stash' | 'remotes' }>()
const { repo, api, open, confirm, run, busy } = useGit()
const selected = shallowRef('')
const stash = computed(() => repo.value.stashes.find(s => s.oid === selected.value) ?? repo.value.stashes[0])
const { data: impact, loading, error } = useQuery(
  () => props.tab === 'stash' && stash.value ? { oid:stash.value.oid, version:repo.value.version } : null,
  ({ oid }, signal) => api.checkStash(oid, signal),
)
const preventPop = computed(() => loading.value || !!error.value || impact.value?.warning ||
  !!impact.value?.collisions.length || impact.value?.checks.some(c => c.conflicts.length || c.error))
</script>

<template>
  <template v-if="tab === 'remotes'">
    <div class="gm-title"><h3>远程仓库</h3></div>
    <div class="gm-scroll">
      <div v-for="r in repo.remotes" :key="r.name" class="gm-row gm-ref-row">
        <Server class="gm-row-icon" :size="17" />
        <div class="gm-grow">
          <strong>{{ r.name }}</strong>
          <code class="gm-subtitle" :title="r.url">{{ r.url }}</code>
          <code v-if="r.url !== r.pushUrl" class="gm-subtitle" :title="r.pushUrl">推送至 {{ r.pushUrl }}</code>
        </div>
        <div class="gm-buttons">
          <button :disabled="!!busy" @click="run({ type: 'fetch', remote: r.name })"><CloudDownload :size="15" />获取</button>
          <button @click="open({ kind: 'remote', name: r.name })"><Pencil :size="14" />修改</button>
          <button class="gm-danger" @click="confirm({ type: 'remove-remote', name: r.name }, '移除远程仓库', '将移除 ' + r.name + ' 的本地配置和相关跟踪引用，服务器上的仓库将保留。', true)"><Trash2 :size="15" />移除</button>
        </div>
      </div>
      <div v-if="!repo.remotes.length" class="gm-empty">添加远程仓库后即可获取分支、拉取和推送</div>
    </div>
  </template>
  <div v-else-if="stash" class="gm-split gm-stashes">
    <div class="gm-index">
      <div class="gm-title"><h3>已保存的修改</h3></div>
      <div class="gm-scroll">
        <button v-for="s in repo.stashes" :key="s.oid" class="gm-stash" :aria-pressed="stash.oid === s.oid" @click="selected = s.oid">
          <code>{{ s.ref }}</code><time>{{ dateText(s.date) }}</time>
          <strong>{{ s.subject }}</strong>
        </button>
      </div>
    </div>
    <div class="gm-preview">
      <div class="gm-title">
        <span class="gm-line"><GitBranch :size="15" />{{ stash.ref }}</span>
        <div class="gm-buttons">
          <button @click="open({ kind: 'patch', title: stash.ref, query: { kind: 'stash', oid: stash.oid } })"><FileDiff :size="14" />完整 Diff</button>
          <button class="gm-link" :disabled="loading || !!impact?.collisions.length" @click="confirm({ type: 'apply', oid: stash.oid }, '应用 Stash', '将 ' + stash.ref + ' 恢复到当前工作区，保留存档。' + (preventPop ? '恢复可能产生冲突，请逐个核对。' : ''))"><ArchiveRestore :size="14" />应用</button>
          <button :disabled="!!preventPop" @click="confirm({ type: 'pop', oid: stash.oid }, '恢复并移除 Stash', '将 ' + stash.ref + ' 恢复到当前工作区，成功后移除存档。')">恢复并移除</button>
          <button class="gm-danger" @click="confirm({ type: 'drop', oid: stash.oid }, '删除 Stash', '将丢弃 ' + stash.ref + ' 中保存的修改。' + stash.subject, true)"><Trash2 :size="14" />删除</button>
        </div>
      </div>
      <p v-if="loading" class="gm-hint">正在检查恢复到当前分支的影响…</p>
      <p v-else-if="error" class="gm-hint gm-danger">{{ error }}</p>
      <MergeImpact v-else-if="impact" :impact="impact" restoring />
      <GitPatchQuery :query="{ kind: 'stash', oid: stash.oid }" />
    </div>
  </div>
  <div v-else class="gm-empty">暂无保存的修改</div>
</template>

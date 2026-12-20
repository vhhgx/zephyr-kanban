<script setup lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, Cloud, Copy, GitBranch, GitBranchPlus, PanelLeft, Search, Tag, X } from '@lucide/vue'
import type { GitRef } from '@zephyr-kanban/core'
import GitPatchQuery from './GitPatchQuery.vue'
import { dateText, shortRef, useGit, useQuery } from './useGitManager.ts'
import { commitGraph } from './gitGraph.ts'

defineEmits<{ toggle: [] }>()
const { api, repo, historyFilter, history, copy, open } = useGit()
const search = shallowRef('')
const author = shallowRef('')
const page = shallowRef(0)
const selected = shallowRef('')
watch([search, author, historyFilter], () => { page.value = 0 })
watch([search, author, historyFilter, page], () => { selected.value = '' })
const { data, error, loading } = useQuery(
  () => ({ ...historyFilter.value, search: search.value.trim(), author: author.value.trim(), offset: String(page.value * 50), version: repo.value.version }),
  ({ version: _, ...params }, signal) => api.history(params, signal), 220,
)
const commit = computed(() => data.value?.commits.find(c => c.oid === selected.value))
const graph = computed(() => commitGraph(data.value?.commits ?? []))
const badges = computed(() => {
  const labels = new Map<string, GitRef[]>()
  for (const ref of repo.value.refs) {
    const key = ref.commitOid || ref.oid
    const group = labels.get(key) ?? []
    if (ref.ref === historyFilter.value.ref || (ref.kind === 'tag' && group[0]?.ref !== historyFilter.value.ref)) group.unshift(ref)
    else group.push(ref)
    labels.set(key, group)
  }
  return labels
})
const colors = ['#37986f', '#7774ca', '#cc8839', '#5089c8', '#be6399']
function pick(oid: string, event: MouseEvent) {
  const line = event.currentTarget as HTMLElement
  selected.value = selected.value === oid ? '' : oid
  void nextTick(() => line.scrollIntoView?.({ block: 'nearest' }))
}
function shade(i: number) { return colors[i % colors.length] }
function x(index: number) { return (index + 1) * graph.value.width / (graph.value.lanes + 1) }
</script>

<template>
  <section class="gm-history">
    <div class="gm-title">
      <button class="gm-icon gm-side-toggle" aria-label="打开分支列表" @click="$emit('toggle')"><PanelLeft :size="17" /></button>
      <h3>提交记录</h3>
      <button v-if="historyFilter.ref" class="gm-scope" title="清除分支或标签筛选" @click="history()"><span>{{ shortRef(historyFilter.ref) }}</span><X :size="13" /></button>
      <label class="gm-search"><Search :size="15" /><input v-model="search" aria-label="搜索提交信息" placeholder="搜索提交信息" type="search" /></label>
      <input v-model="author" class="gm-author-filter" aria-label="按作者筛选" placeholder="所有作者" type="search" />
      <div v-if="page || data?.more" class="gm-buttons gm-pagination">
        <button aria-label="上一页" :disabled="!page || loading" @click="page--"><ChevronLeft :size="15" /></button>
        {{ page + 1 }}
        <button aria-label="下一页" :disabled="!data?.more" @click="page++"><ChevronRight :size="15" /></button>
      </div>
    </div>
    <div v-if="historyFilter.exclude" class="gm-hint">
      仅展示 {{ shortRef(historyFilter.ref) }} 相对 {{ shortRef(historyFilter.exclude) }} 新增的提交
      <button class="gm-link" @click="history(historyFilter.ref)">显示全部</button>
    </div>
    <div v-if="error || loading || !graph.lines.length" class="gm-empty">{{ error || (loading ? '读取历史…' : '没有匹配的提交') }}</div>
    <div v-else class="gm-scroll gm-log" :style="{ '--graph-width': graph.width + 'px' }">
      <div class="gm-log-row gm-columns"><span>分支图</span><span>提交信息</span><span>作者</span><span class="gm-oid">哈希</span><span>提交时间</span></div>
      <button v-for="{ commit: c, lane, incoming, edges } in graph.lines" :key="c.oid" class="gm-log-row" :aria-pressed="selected === c.oid"
        :title="c.subject + ' · ' + c.author + ' · ' + c.oid" @click="pick(c.oid, $event)">
        <svg :width="graph.width" height="46" aria-hidden="true" fill="none" stroke-width="1.8">
          <path v-if="incoming" :d="'M'+x(lane)+' 0V23'" :stroke="shade(lane)" />
          <path v-for="e in edges" :key="e.from + ':' + e.to" :stroke="shade(Math.max(e.from,e.to))"
            :d="e.from === lane ? 'M'+x(lane)+' 23C'+x(lane)+' 36 '+x(e.to)+' 33 '+x(e.to)+' 46' : 'M'+x(e.from)+' 0V46'" />
          <circle :cx="x(lane)" cy="23" :r="repo.head === c.oid ? 6 : 4.5" :fill="shade(lane)" />
          <circle v-if="repo.head === c.oid || (c.parents?.length ?? 0) > 1" :cx="x(lane)" cy="23" r="2.5" fill="var(--paper)" />
        </svg>
        <span class="gm-subject">
          <span>{{ c.subject || '无提交说明' }}</span>
          <span v-for="r in badges.get(c.oid)?.slice(0, 1)" :key="r.ref" class="gm-chip" :class="'gm-kind-' + r.kind"
            :title="badges.get(c.oid)?.map(item => item.name).join(' · ')">
            <component :is="r.kind === 'tag' ? Tag : r.kind === 'remote' ? Cloud : GitBranch" :size="13" /><span>{{ r.name }}</span>
          </span>
        </span>
        <span class="gm-author"><i>{{ Array.from(c.author)[0]?.toUpperCase() }}</i><span>{{ c.author }}</span></span>
        <code class="gm-oid">{{ c.oid.slice(0,7) }}</code><time>{{ dateText(c.date) }}</time>
      </button>
    </div>
    <div v-if="commit" class="gm-inspector">
      <div class="gm-line">
        <button class="gm-link" title="复制提交 ID" @click="copy(commit.oid)"><Copy :size="14" />{{ commit.oid.slice(0,7) }}</button>
        <strong class="gm-grow">{{ commit.subject }}</strong>
        <div class="gm-buttons">
          <button @click="open({ kind: 'create', base: commit.oid })"><GitBranchPlus :size="14" />新建分支</button>
          <button @click="open({ kind: 'tag', base: commit.oid })"><Tag :size="14" />创建标签</button>
          <button aria-label="关闭提交详情" @click="selected = ''"><X :size="16" /></button>
        </div>
      </div>
      <GitPatchQuery :key="commit.oid" :query="{ kind: 'commit', oid: commit.oid }" />
    </div>
  </section>
</template>

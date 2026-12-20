<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Cloud, Ellipsis, GitBranch, GitFork, Network, Plus, Search, Tag } from '@lucide/vue'
import type { GitRef } from '@zephyr-kanban/core'
import GitBranchMenu from './GitBranchMenu.vue'
import GitHistory from './GitHistory.vue'
import { dateText, shortRef, useGit } from './useGitManager.ts'

const emit = defineEmits<{ card: [id: string] }>()
const { repo, locals, remotes, tags, current, history, historyFilter, open, tab, busy, confirm } = useGit()
const query = shallowRef('')
const menu = shallowRef<{ branch: GitRef; x: number; y: number } | null>(null)
const drawer = shallowRef(false)
const closed = shallowRef<string[]>(['tag'])
const rows = computed(() => {
  const match = (r: GitRef) => (r.name + ' ' + r.subject).toLowerCase().includes(query.value.trim().toLowerCase())
  const local = locals.value.filter(match).sort((a, b) => Number(b.name === repo.value.current) - Number(a.name === repo.value.current))
  return [
    { key: 'local', label: '本地分支', icon: GitBranch, list: local },
    { key: 'remote', label: '远程分支', icon: Cloud, list: remotes.value.filter(match) },
    { key: 'tag', label: '标签', icon: Tag, list: tags.value.filter(match) },
  ]
})
const linked = computed(() => {
  const map = new Map<string, typeof repo.value.cards>()
  for (const card of repo.value.cards) map.set(card.branch, [...map.get(card.branch) ?? [], card])
  return map
})
const occupied = computed(() => new Set(repo.value.trees.filter(t => !t.main).map(t => t.branch)))
function toggle(key: string) {
  closed.value = closed.value.includes(key) ? closed.value.filter(k => k !== key) : [...closed.value, key]
}
function show(b: GitRef, event: MouseEvent) {
  if (busy.value) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  menu.value = { branch: b, x: event.clientX || rect.left, y: event.clientY || rect.bottom }
}
watch(historyFilter, ({ ref }) => {
  drawer.value = false
  const target = repo.value.refs.find(b => b.ref === ref)
  if (!target) return
  closed.value = closed.value.filter(k => k !== target.kind)
  if (!rows.value.some(g => g.list.includes(target))) query.value = ''
}, { immediate: true })
</script>

<template>
  <div class="gm-explorer">
    <button v-if="drawer" class="gm-shade" aria-label="关闭分支列表" @click="drawer = false" />
    <aside class="gm-sidebar" :class="{ 'is-open': drawer }" aria-label="分支与标签" @keydown.esc.stop="drawer = false">
      <label class="gm-search"><Search :size="15" /><input v-model="query" type="search" aria-label="搜索分支或标签" placeholder="搜索分支或标签" /></label>
      <div class="gm-scroll gm-branches">
        <button class="gm-all" :aria-pressed="!historyFilter.ref" @click="history()"><GitFork :size="16" />全部分支</button>
        <section v-for="group in rows" :key="group.key">
          <div class="gm-subhead">
            <button class="gm-grow" :aria-expanded="!!query || !closed.includes(group.key)" @click="toggle(group.key)">
              <component :is="!query && closed.includes(group.key) ? ChevronRight : ChevronDown" :size="14" />{{ group.label }} <span>{{ group.list.length }}</span>
            </button>
            <button v-if="group.key === 'tag'" class="gm-icon" title="创建标签" aria-label="创建标签" :disabled="!!busy || !repo.refs.length"
              @click="open({ kind: 'tag', base: historyFilter.ref || current?.ref || repo.refs[0]!.ref })"><Plus :size="16" /></button>
          </div>
          <template v-if="query || !closed.includes(group.key)">
            <div v-if="!group.list.length" class="gm-empty">
              <template v-if="query">没有匹配的{{ group.label }}</template>
              <template v-else-if="group.key === 'tag'">还没有标签</template>
              <template v-else-if="group.key === 'local'">暂无本地分支 <button class="gm-link" @click="tab = 'workspace'">前往工作区</button></template>
              <template v-else-if="repo.remotes.length">暂无远程分支，请先获取更新</template>
              <template v-else><button class="gm-link" @click="open({ kind: 'remote' })">添加远程仓库</button></template>
            </div>
            <div v-for="b in group.list" :key="b.ref" class="gm-branch" :class="{ 'is-selected': historyFilter.ref === b.ref }" @contextmenu.prevent="show(b, $event)">
              <button class="gm-ref-name gm-grow" :title="[b.name, b.oid.slice(0,7), b.subject, dateText(b.date), shortRef(b.upstream)].filter(Boolean).join(' · ')" @click="history(b.ref)">
                <component :is="group.icon" :class="'gm-kind-' + b.kind" :size="15" /><span>{{ b.name }}</span>
                <span v-if="b === current" class="gm-badge gm-ok">当前</span>
              </button>
              <template v-if="b.kind === 'local'">
                <button v-if="occupied.has(b.name)" class="gm-icon" aria-label="查看工作树" title="查看工作树" @click="tab = 'trees'"><Network :size="14" /></button>
                <button v-if="b.upstream && b.ahead" class="gm-link" title="查看未推送提交" @click="history(b.ref, b.upstream)"><ArrowUp :size="12" />{{ b.ahead }}</button>
                <button v-if="b.upstream && b.behind" class="gm-link" title="查看待拉取提交" @click="history(b.upstream, b.ref)"><ArrowDown :size="12" />{{ b.behind }}</button>
              </template>
              <button v-if="b.kind === 'remote'" class="gm-link gm-track" :disabled="!!busy" @click="open({ kind: 'create', base: b.ref, track: true })">拉到本地</button>
              <button class="gm-icon gm-more" :aria-label="b.name + (b.kind === 'tag' ? ' 标签' : '') + ' 更多操作'" title="更多操作" :disabled="!!busy" @click="show(b, $event)"><Ellipsis :size="16" /></button>
              <div v-if="b.kind === 'local' && linked.has(b.name)" class="gm-linked">
                <button v-for="card in linked.get(b.name)" :key="card.id" class="gm-link" :title="card.title" @click="emit('card', card.id)">#{{ card.number }}{{ card.running ? ' 执行中' : '' }}</button>
              </div>
            </div>
          </template>
        </section>
      </div>
      <div class="gm-base">
        <div class="gm-line">开发主分支 <code class="gm-grow" :title="repo.base ?? ''">{{ repo.base || '未设置' }}</code>
          <button v-if="repo.devBranch" class="gm-link" @click="confirm({ type: 'dev', name: null }, '恢复自动探测', '之后将根据远程默认分支、main、master 或当前分支选择任务基线。')">恢复自动探测</button>
        </div>
        <button v-if="current" class="gm-link" @click="open({ kind: 'upstream', branch: current })">
          {{ current.gone ? '上游已失效' : current.upstream ? '跟踪 ' + shortRef(current.upstream) : '设置上游分支' }}
        </button>
      </div>
    </aside>
    <GitHistory @toggle="drawer = !drawer" />
    <GitBranchMenu v-if="menu" v-bind="menu" @close="menu = null" />
  </div>
</template>

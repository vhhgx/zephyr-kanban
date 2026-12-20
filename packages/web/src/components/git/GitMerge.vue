<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ArrowRight, CheckCircle2, CircleAlert } from '@lucide/vue'
import type { GitAction } from '@zephyr-kanban/core'
import GitForm from './GitForm.vue'
import GitPatch from './GitPatch.vue'
import MergeImpact from './MergeImpact.vue'
import { useGit, useQuery, shortRef, type PinnedMerge, type Sheet } from './useGitManager.ts'

const props = defineProps<{ sheet: Extract<Sheet, { kind: 'merge' }>; inline?: boolean; guided?: PinnedMerge | undefined }>()
const emit = defineEmits<{ terminal: []; card: [id: string]; workspace: [] }>()
const { repo, api, locals, remotes, run, open, draft } = useGit()
const refs = computed(() => props.inline ? locals.value : [...locals.value, ...remotes.value])
const first = props.sheet.source
const current = repo.value.current
const target = shallowRef(props.sheet.target ?? locals.value.find(r => r.name === current && r.ref !== first)?.name
  ?? locals.value.find(r => r.name === repo.value.base && r.ref !== first)?.name ?? locals.value.find(r => r.ref !== first)?.name ?? '')
const source = shallowRef(first ?? (props.inline ? '' : refs.value.find(b => b.ref !== 'refs/heads/' + target.value)?.ref) ?? '')
const strategy = shallowRef<'ff-only' | 'no-ff' | 'squash'>('no-ff')
const view = shallowRef(props.sheet.compare ? 'patch' : 'commits')
const drop = shallowRef(false)
const push = shallowRef(false)
const same = computed(() => source.value === 'refs/heads/' + target.value)
const selected = computed(() => refs.value.find(b => b.ref === source.value))
const fromTree = computed(() => selected.value?.kind === 'local' ? repo.value.trees.find(t => t.branch === selected.value?.name) : null)
const managed = computed(() => repo.value.cards.find(c => c.collaboration && 'refs/heads/' + c.branch === source.value)
  ?? repo.value.cards.find(c => c.collaboration && c.branch === target.value))
function openDelivery() {
  const id = managed.value?.delivery?.cardId
  if (!id || (draft.value.trim() && !window.confirm('打开卡片会关闭 Git 管理并丢弃未保存的提交信息，继续吗？'))) return
  emit('card', id)
}
const occupied = computed(() => repo.value.trees.some(t => !t.main && t.branch === target.value))
function location(name: string) {
  if (name === current) return ' · 主目录'
  if (repo.value.trees.some(t => t.branch === name)) return ' · 工作树'
  return ''
}
const dirty = computed(() => {
  const changes = repo.value.files.some(f => f.unstaged !== '?')
  if (target.value === current && changes) return true
  if (selected.value?.kind !== 'local') return false
  const tree = fromTree.value
  return tree?.main ? changes : tree?.dirty
})
const canDrop = computed(() => selected.value?.kind === 'local' && strategy.value !== 'squash'
  && selected.value.name !== repo.value.base && !repo.value.trees.some(t => t.branch === selected.value?.name)
  && !repo.value.cards.some(c => c.branch === selected.value?.name))
const { data, loading, error } = useQuery(
  () => !source.value || !target.value || same.value ? null : [source.value, 'refs/heads/' + target.value] as const,
  ([from, to], signal) => api.compare(from, to, signal), 100,
)
const problem = computed(() => {
  if (same.value) return '来源和目标不能是同一个分支'
  if ((source.value && !selected.value) || (target.value && !locals.value.some(r => r.name === target.value)))
    return '分支已变化，请重新选择来源和目标'
  if (repo.value.operation || repo.value.files.some(f => f.conflict)) return '请先在工作区处理冲突或完成当前 Git 操作'
  if (!data.value) return ''
  if (props.guided && (props.guided.source.name !== selected.value?.name || props.guided.target.name !== target.value ||
    props.guided.source.oid !== data.value.sourceOid || props.guided.target.oid !== data.value.targetOid))
    return '分支版本与合并引导不一致，请回到上方重新预检。'
  if (selected.value?.oid !== data.value.sourceOid || locals.value.find(r => r.name === target.value)?.oid !== data.value.targetOid)
    return '分支在预检期间发生变化，请刷新仓库'
  if (managed.value) return managed.value.delivery
    ? '此分支由卡片管理，合并目标为 ' + managed.value.delivery.target + '。'
    : '此分支由卡片管理，暂时只能查看差异。'
  if (occupied.value) return '目标分支已在其他工作树中检出'
  const tree = fromTree.value
  if (tree && !tree.main && (tree.slot || tree.locked || tree.dirty === null)) return '来源工作树被锁定、正在使用或不可读'
  if (tree && !tree.main && tree.dirty) return '来源工作树有未提交的改动，请在该目录提交或保存后再合并'
  if (data.value.impact?.collisions.length) return '请先处理主目录中会被覆盖的未跟踪文件'
  if (dirty.value) return '主目录有未提交改动，请先提交或用 Stash 保存'
  if (!data.value.count) return '目标分支已包含全部提交'
  if (strategy.value === 'ff-only' && !data.value.fastForward) return '分支已分叉，无法仅快进'
  return ''
})
async function merge() {
  if (!data.value || !!problem.value || data.value.conflicts.length || repo.value.active) return
  const { sourceOid, targetOid } = data.value
  const actions: GitAction[] = [{ type: 'merge', strategy: strategy.value, source: source.value, target: target.value, sourceOid, targetOid }]
  if (canDrop.value && drop.value) actions.push({ type: 'delete', name: shortRef(source.value) })
  if (await run(...actions) && push.value) open({ kind: 'push', name: target.value })
}
</script>

<template>
  <GitForm :title="sheet.compare ? '分支比较' : '合并分支'" :submit="managed ? '' : '确认合并'" wide :inline="inline"
    :disabled="!data || !!problem || !!data.conflicts.length" @submit="merge">
    <template #hint>
      <span v-if="!source">从本地分支或工作树中选择要合入的提交。</span>
      <span v-else>只合并已提交的内容，保留来源分支和工作树，不推送。
        <template v-if="target && target !== current">主目录保持在 {{ current || '原提交' }}。</template>
      </span>
    </template>
    <div v-if="!guided" class="gm-pair">
      <label>{{ inline ? '来源分支或工作树' : '来源分支' }}<select v-model="source" required @change="drop = false">
        <option v-if="inline" value="" disabled>选择要合并的分支</option>
        <option v-for="r in refs" :key="r.ref" :value="r.ref">{{ r.name }}{{ inline ? location(r.name) : r.kind === 'remote' ? ' · 远程' : '' }}</option>
      </select></label>
      <ArrowRight :size="17" />
      <label>合入本地分支<select v-model="target" required @change="push = false">
        <option v-for="r in locals" :key="r.ref" :value="r.name">{{ r.name }}{{ inline ? location(r.name) : r.name === current ? ' · 当前' : '' }}</option>
      </select></label>
    </div>
    <div v-if="loading" class="gm-empty">正在检查差异与冲突…</div>
    <p v-if="error || problem" class="gm-hint" role="status">{{ error || problem }}
      <button v-if="managed?.delivery" class="gm-link" type="button" @click="openDelivery">{{ managed.delivery.action === 'accept' ? '去验收' : '检查并合并' }}</button>
      <button v-else-if="inline && dirty && (!fromTree || fromTree.main || !fromTree.dirty)" class="gm-link" type="button" @click="emit('workspace')">查看主目录改动</button>
    </p>
    <template v-if="data">
      <div class="gm-line gm-summary">
        <span>{{ data.count }} 个提交</span><span>{{ data.files }} 个文件</span>
        <code class="gm-positive">+{{ data.additions }}</code><code class="gm-danger">−{{ data.deletions }}</code>
        <span v-if="data.conflicts.length" class="gm-line gm-danger"><CircleAlert :size="15" />存在冲突</span>
        <span v-else class="gm-line gm-positive"><CheckCircle2 :size="15" />两个分支间未发现冲突</span>
      </div>
      <MergeImpact v-if="data.impact" :impact="data.impact" />
      <div v-if="data.conflicts.length" class="gm-hint gm-danger">
        预检发现冲突，工作区未改动。<button type="button" class="gm-link" @click="emit('terminal')">打开项目终端</button>
        <div v-for="file in data.conflicts" :key="file"><code>{{ file }}</code></div>
      </div>
      <div class="gm-buttons gm-tabs">
        <button type="button" :aria-pressed="view === 'commits'" @click="view = 'commits'">待合并提交</button>
        <button type="button" :aria-pressed="view === 'patch'" @click="view = 'patch'">代码差异</button>
      </div>
      <GitPatch v-if="view === 'patch'" :value="data" :load="api.patch" />
      <div v-else class="gm-scroll gm-summaries">
        <div v-for="commit in data.commits" :key="commit.oid"><code>{{ commit.oid.slice(0, 8) }}</code>{{ commit.subject }}</div>
        <small v-if="data.count > data.commits.length">仅显示前 {{ data.commits.length }} 个提交</small>
      </div>
      <label v-if="!managed">合并方式
        <select v-model="strategy">
          <option value="no-ff">普通合并 · 保留合并提交</option>
          <option v-if="!guided" value="squash">压缩合并 · 合成单个提交</option>
          <option value="ff-only">仅快进 · 不生成合并提交</option>
        </select>
      </label>
      <div v-if="!managed && !inline" class="gm-line gm-options">
        <label v-if="canDrop" class="gm-check"><input v-model="drop" type="checkbox" />合并后安全删除来源分支</label>
        <label v-if="repo.remotes.length" class="gm-check"><input v-model="push" type="checkbox" />合并后打开推送确认</label>
      </div>
    </template>
  </GitForm>
</template>

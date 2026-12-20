<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, Check, ChevronRight, GitBranch, GitMerge, Play, RefreshCw, X } from '@lucide/vue'
import type { GitRef, IntegrationSelection, OverviewRepository } from '@zephyr-kanban/core'
import { projectGit } from '../../api/git.ts'
import { cardCode } from '../../card-code.ts'
import { useLauncherStore } from '../../stores/launcher.ts'
import { runningTrial } from '@zephyr-kanban/core/contracts/trial'
import JointTrial from './JointTrial.vue'
import { useQuery, type GitFocus } from '../git/useGitManager.ts'
import MergeImpact from '../git/MergeImpact.vue'
import { cardState, groupCards, type GuideDraft } from './overview.ts'
import OverviewDelivery from './OverviewDelivery.vue'
import OverviewGit from './OverviewGit.vue'

const props = defineProps<{ repo:OverviewRepository; projectId:string; initialCard?:string | undefined; revision:number }>()
const draft = defineModel<GuideDraft | undefined>()
const emit = defineEmits<{
  card:[id:string]; git:[focus:GitFocus]; terminal:[path:string]; trees:[]; busy:[value:boolean]; changed:[]
}>()
const api = projectGit(props.projectId, props.repo.id)
const launcher = useLauncherStore()
const revision = ref(0)
const tested = ref(0)
const panel = ref<'workspace' | 'next' | ''>('')
const primary = computed(() => props.repo.workspaces[0]!)
const groups = computed(() => groupCards(props.repo.workspaces))
const fingerprint = computed(() => JSON.stringify(props.repo.workspaces.map(w => [
  w.branch, w.head, w.changes, w.slot, w.cards.map(c => [c.id, c.phase, c.acceptanceId]),
])))
const { data: repoState, loading, error } = useQuery(
  () => props.revision + ':' + revision.value + ':' + fingerprint.value, () => api.load(),
)
const locals = computed(() => repoState.value?.refs.filter(r => r.kind === 'local') ?? [])
const local = (name:string) => locals.value.find(r => r.name === name)
const waiting = computed(() => groups.value.filter(g => g.workspace.branch && g.card.target &&
  !g.card.directBranch && (g.card.acceptanceId || ['awaiting_merge','merging'].includes(g.card.phase ?? ''))))
const cleaned = computed(() => draft.value?.cleaned ?? [])
function defaults(target:string) {
  const sources = new Set<string>()
  for (const g of waiting.value) if (g.card.target === target && g.workspace.branch && local(g.workspace.branch))
    sources.add(g.workspace.branch)
  for (const w of props.repo.workspaces) {
    if (w.kind === 'worktree' && w.branch && w.base === target && w.ahead && !w.slot && !w.locked &&
      !w.changes?.total && !w.issue && local(w.branch)) sources.add(w.branch)
  }
  sources.delete(target)
  return { target, sources:[...sources].slice(0,32) }
}
watch(repoState, s => {
  if (!s) return
  if (draft.value) {
    // A successful card merge may have deleted its source by explicit choice.
    // Other missing refs must be confirmed by the user, never silently skipped.
    const done = draft.value.sources.filter(name => !local(name) && groups.value.some(g =>
      g.card.mergedSource === name && g.card.target === draft.value?.target && g.card.phase === 'merged') &&
      !waiting.value.some(g => g.workspace.branch === name))
    if (done.length) {
      panel.value = ''
      draft.value = { ...draft.value, cleaned:[...cleaned.value,...done], sources:draft.value.sources.filter(name => !done.includes(name)) }
    }
    return
  }
  const wanted = waiting.value.find(g => g.card.id === props.initialCard) ?? waiting.value[0]
  const target = [wanted?.card.target, s.base, s.current].find(name => name && local(name)) ?? locals.value[0]?.name
  if (target) draft.value = defaults(target)
})
const sources = computed(() => draft.value?.sources ?? [])
const target = computed(() => local(draft.value?.target ?? ''))
const otherTargets = computed(() => [...new Set(waiting.value.map(g => g.card.target)
  .filter((name):name is string => !!name && name !== target.value?.name))])
const available = computed(() => locals.value.filter(r => r !== target.value && !sources.value.includes(r.name)))
const version = (r:GitRef) => ({ name:r.name, oid:r.oid })
const selection = computed<IntegrationSelection | null>(() => {
  if (!target.value) return null
  const refs = sources.value.map(local)
  if (refs.some(r => !r)) return null
  return { target:version(target.value), sources:refs.map(r => version(r!)) }
})
const { data:plan, loading:checking, error:checkError } = useQuery(
  () => selection.value, (value, signal) => api.rehearse(value, signal), 100,
)
const joint = computed(() => {
  const current = selection.value
  if (!current?.sources.length) return
  const live = launcher.list(props.repo.id).filter(s => runningTrial(s) && s.workspace?.managed &&
    !s.workspace.stale && !s.workspace.dirty && JSON.stringify(s.workspace.selection) === JSON.stringify(current))
  return live.find(s => s.url) ?? live[0]
})
const trialCards = computed(() => waiting.value.filter(g => g.card.acceptanceId && g.card.target === target.value?.name &&
  g.workspace.branch && sources.value.includes(g.workspace.branch)).map(g => g.card))
const rows = computed(() => sources.value.map((name, i) => {
  const pending = waiting.value.filter(g => g.workspace.branch === name)
  const owner = pending.find(g => g.card.acceptanceId) ?? pending[0]
  const owners = owner ? pending : groups.value.filter(g => g.workspace.branch === name && g.card.phase === 'merged')
  const tree = props.repo.workspaces.find(w => w.branch === name && w.path)
  const step = plan.value?.steps[i]
  const mismatch = owner && owner.card.target !== target.value?.name
  const problem = !local(name) ? '本地分支已移除，请移出列表' : mismatch ? '卡片指定合入 ' + owner.card.target :
    tree?.changes?.total ? '工作树有未提交改动，仅预演已提交版本' :
    owner?.card.phase === 'merging' ? '正在验证与合并' : ''
  return { name, ref:local(name), tree, step, owner, owners, problem, mismatch }
}))
const total = computed(() => sources.value.length + cleaned.value.length)
const included = computed(() => rows.value.filter(r => r.step?.state === 'included').length + cleaned.value.length)
const next = computed(() => rows.value.find(r => r.owner || r.step?.state !== 'included'))
const pin = computed(() => next.value?.ref && target.value
  ? { source:version(next.value.ref), target:version(target.value) } : undefined)
const conflict = computed(() => rows.value.find(r => r.step?.state === 'conflict'))
const targetTree = computed(() => props.repo.workspaces.find(w => w.path && w.branch === target.value?.name))
const tracked = computed(() => repoState.value?.files.filter(f => f.unstaged !== '?').length ?? 0)
const savingNeeded = computed(() => target.value?.name === primary.value.branch &&
  (!!tracked.value || !!plan.value?.impact?.collisions.length))
const merging = computed(() => waiting.value.some(g => g.card.phase === 'merging' && g.card.target === target.value?.name))
const targetBusy = computed(() => launcher.preparing.has(props.repo.id) || merging.value)
const label = computed(() => {
  const row = next.value
  if (!row) return ''
  if (row.owner?.card.acceptanceId) return '验收 ' + cardCode(row.owner.card)
  return row.owner ? '合并 ' + cardCode(row.owner.card) : '检查并合并'
})
const complete = computed(() => !!plan.value && !next.value && !merging.value)
const buttonLabel = computed(() => {
  const w = targetTree.value
  const live = w && !w.changes?.total && launcher.list(props.repo.id,w.workspaceId ?? 'primary').some(s => !s.endedAt)
  return (live ? '重启' : '启动') + (total.value ? '最新 ' : '当前 ') + target.value?.name
})
const stepNames = { included:'已包含', covered:'随前项合入', ready:'分支无冲突', conflict:'分支冲突', skipped:'尚未检查' }
function update(items:string[]) {
  if (!draft.value) return
  panel.value = ''
  draft.value = { ...draft.value, sources:items, cleaned:cleaned.value.filter(name => !items.includes(name)) }
}
function add(el:HTMLSelectElement) {
  if (el.value && !sources.value.includes(el.value)) update([...sources.value,el.value])
  el.value = ''
}
function move(index:number, offset:number) {
  const copy = [...sources.value]
  const [item] = copy.splice(index,1)
  if (item) copy.splice(index+offset,0,item)
  update(copy)
}
function changed() {
  panel.value = ''
  revision.value++
  emit('changed')
}
function run(combined:boolean) {
  if (!selection.value || !plan.value || targetBusy.value) return
  const repo = props.repo
  const chosen = combined ? selection.value : { target:selection.value.target, sources:[] }
  void launcher.launchVersion({ id:props.projectId, repoId:repo.id, name:repo.name, path:repo.path }, chosen, !combined)
}
watch(() => next.value?.name, () => { if (panel.value === 'next') panel.value = '' })
</script>

<template>
  <section class="merge-guide" aria-label="合并引导">
    <div class="guide-header">
      <label>合入目标
        <select aria-label="合入目标分支" :value="draft?.target" :disabled="loading || merging"
          @change="panel = ''; draft = defaults(($event.target as HTMLSelectElement).value)">
          <option v-for="r in locals" :key="r.ref" :value="r.name">{{ r.name }}{{ r.name === primary.branch ? ' · 主目录' : '' }}</option>
        </select>
      </label>
      <code v-if="target">{{ target.oid.slice(0,8) }}</code>
      <span v-if="plan && total" class="guide-count">已包含 {{ included }} / {{ total }}</span>
      <button class="pd-link" type="button" :disabled="loading || checking" @click="changed">
        <RefreshCw :size="13" :class="{rotating:loading || checking}" />重新预检
      </button>
    </div>
    <p v-if="loading" role="status">正在核对分支和工作树…</p>
    <p v-else-if="error || !repoState || !target" role="alert" class="pd-danger">{{ error || '本地目标已变化，请重新选择合入目标。' }}</p>
    <template v-else>
      <div class="guide-phase">
        <div class="guide-line">
          <h4>选择需求与合入顺序</h4>
          <select v-if="available.length" class="add-source" aria-label="添加来源分支或工作树" :disabled="sources.length >= 32 || merging"
            @change="add($event.target as HTMLSelectElement)">
            <option value="">＋ 添加分支或工作树</option>
            <option v-for="r in available" :key="r.ref" :value="r.name">{{ r.name }}{{ repoState.trees.some(t=>t.branch===r.name) ? ' · 已检出' : '' }}</option>
          </select>
        </div>
        <p v-if="otherTargets.length" class="notice">还有需求指定合入 <code>{{ otherTargets.join('、') }}</code>。请先切换目标完成对应验收，再将这些目标分支加入最终合并计划。</p>
        <p v-if="cleaned.length">已按卡片设置合并并删除本地来源分支 <code>{{ cleaned.join('、') }}</code></p>
        <p v-if="!total">未选择合入项。可以直接运行目标分支，或添加其他需求的本地分支。</p>
        <ol v-if="rows.length" class="guide-sources">
          <li v-for="(row,i) in rows" :key="row.name" :data-state="row.step?.state">
            <span class="guide-number"><Check v-if="row.step?.state==='included'" :size="13" /><template v-else>{{ i + 1 }}</template></span>
            <div class="source-name">
              <div><GitBranch :size="13" /><code>{{ row.name }}</code><small>{{ row.ref?.oid.slice(0,8) }}</small></div>
              <div v-if="row.owners.length">
                <button v-for="g in row.owners" :key="g.card.id" class="pd-link" type="button" :title="g.card.title"
                  @click="emit('card',g.card.id)">{{ cardCode(g.card) }} · {{ cardState(g.card) }}</button>
                <span class="source-title" :title="row.owners[0]?.card.title">{{ row.owners[0]?.card.title }}</span>
              </div>
              <span v-else-if="row.tree" class="tree-location" :title="row.tree.path ?? ''">{{ row.tree.path }}</span>
              <span v-if="row.problem" class="notice">{{ row.problem }}</span>
              <code v-for="file in row.step?.conflicts" :key="file" class="pd-danger">{{ file }}</code>
            </div>
            <span class="guide-state">{{ row.step?.fastForward ? '分支可快进' : row.step ? stepNames[row.step.state] : checking ? '预检中' : '待检查' }}</span>
            <div class="order-buttons">
              <button v-if="rows.length>1" type="button" :disabled="i===0 || merging" :aria-label="'上移 '+row.name" @click="move(i,-1)"><ArrowUp :size="14" /></button>
              <button v-if="rows.length>1" type="button" :disabled="i===rows.length-1 || merging" :aria-label="'下移 '+row.name" @click="move(i,1)"><ArrowDown :size="14" /></button>
              <button type="button" :disabled="merging" title="仅从此次计划移出，保留分支" :aria-label="'从计划移出 '+row.name" @click="update(sources.filter(s=>s!==row.name))"><X :size="14" /></button>
            </div>
          </li>
        </ol>
        <p v-if="checkError" role="alert" class="pd-danger">{{ checkError }}</p>
        <div v-if="next" class="guide-line">
          <p v-if="conflict" class="pd-danger">请先解决 {{ conflict.name }} 的冲突，或将其移出本次计划，再重新预检。</p>
          <p v-else-if="joint">联合版本运行中 · {{ joint.name }}<template v-if="joint.port"> · 端口 {{ joint.port }}</template></p>
          <p v-else>临时合并到 {{ target.name }} 的独立副本中试运行。仅含已提交代码，不更新分支。</p>
          <template v-if="joint && !conflict">
            <a v-if="joint.url" class="button button-secondary" :href="joint.url" target="_blank" rel="noopener noreferrer">打开联合验收页面 ↗</a>
            <button type="button" class="button button-secondary" @click="run(true)">查看启动器</button>
          </template>
          <button v-else type="button" class="button button-secondary" :disabled="!plan || !!conflict || targetBusy" @click="run(true)">
            <Play :size="13" />{{ launcher.preparing.has(repo.id) ? '准备中…' : '启动联合验收版' }}
          </button>
        </div>
        <JointTrial v-if="joint && next && !conflict && trialCards.length && plan"
          :key="joint.startedAt" :service="joint" :cards="trialCards" @tested="tested++" />
      </div>
      <div class="guide-phase">
        <div class="guide-line">
          <h4>{{ next ? '逐项验收与合并' : '核对合并结果' }}</h4>
          <button v-if="repoState.stashes.length" type="button" class="pd-link" @click="emit('git',{tab:'stash'})">查看 Stash · {{ repoState.stashes.length }}</button>
          <button v-if="primary.changes?.total || panel === 'workspace'" type="button" class="pd-link" @click="panel = panel === 'workspace' ? '' : 'workspace'">
            {{ panel === 'workspace' ? '收起主目录' : '查看主目录改动' }}</button>
        </div>
        <MergeImpact v-if="plan?.impact && panel !== 'next'" :impact="plan.impact" :restoring="complete" />
        <p v-if="savingNeeded && next" class="notice">可先试运行。合并前，请点「查看主目录改动」提交或保存到 Stash。</p>
        <p v-if="targetTree?.kind === 'worktree' && next">目标已在另一个工作树检出，请先在该目录保存改动并切换分支。</p>
        <div v-if="panel === 'workspace'" class="guide-action">
          <OverviewGit :project-id="projectId" :repo="repo" :focus="{tab:'workspace'}" :can-return="false"
            @busy="emit('busy',$event)" @changed="changed" @git="emit('git',$event)" @terminal="emit('terminal',$event)" />
        </div>
        <p v-if="merging" role="status">正在复验并合并，完成后会按新的目标提交重新预检。</p>
        <template v-else-if="next">
          <div class="guide-line next-merge">
            <p>下一项 <code>{{ next.name }}</code> → <code>{{ target.name }}</code> · {{ next.owner?.card.acceptanceId ? '核对本卡试用结果和合并方式' : '确认后只处理这一项' }}</p>
            <button type="button" class="button button-primary" :disabled="!plan || !!next.mismatch || !pin ||
              (next.step?.state !== 'ready' && !(next.owner && next.step?.state === 'included'))"
              @click="panel = panel === 'next' ? '' : 'next'">
              <GitMerge :size="14" />{{ panel === 'next' ? '收起确认' : label }}<ChevronRight :size="13" />
            </button>
          </div>
          <div v-if="panel === 'next' && plan && pin" class="guide-action">
            <p v-if="next.owner" class="guide-tip">下方只检查当前项。变基会逐个应用提交，结果可能与联合预检不同。合并后会重新检查剩余分支。</p>
            <OverviewDelivery v-if="next.owner" :key="next.owner.card.id + ':' + tested" :project-id="projectId" :repo="repo" :group="next.owner" :guided="pin"
              @card="emit('card',$event)" @trees="emit('trees')" @workspace="panel='workspace'" @changed="changed" @busy="emit('busy',$event)" />
            <OverviewGit v-else :key="next.name" :project-id="projectId" :repo="repo" :guided="pin" :can-return="false"
              :focus="{tab:'merge',source:next.name,target:target.name}" @git="emit('git',$event)" @workspace="panel='workspace'"
              @busy="emit('busy',$event)" @changed="changed" @delivery="emit('card',$event)" @terminal="emit('terminal',$event)" />
          </div>
        </template>
        <p v-else-if="total && complete" role="status">目标已包含全部所选提交。<template v-if="repoState.stashes.length">已保存的 Stash 需要单独处理。</template></p>
        <p v-else-if="!total">主目录和其他工作树仍相互独立。仅运行下方目标提交。</p>
      </div>
      <div class="guide-line guide-finish">
        <div>
          <h4>{{ total ? '运行已合并版本' : '运行目标分支' }} <code>{{ target.name }} · {{ target.oid.slice(0,8) }}</code></h4>
          <p v-if="next">完成所选分支合并后再启动。合并前可先运行上方联合验收版。</p>
          <p v-else-if="!targetTree || targetTree.changes?.total || targetTree.slot">将独立检出目标提交，不加载其他目录中的未提交改动。</p>
          <p v-else>从{{ targetTree.kind === 'primary' ? '主目录' : '目标工作树' }}启动，已在运行的同版本目录服务将重启。</p>
        </div>
        <button type="button" class="button button-primary" :disabled="!complete || targetBusy" @click="run(false)"><Play :size="14" />{{ buttonLabel }}</button>
      </div>
    </template>
  </section>
</template>

<style scoped src="./merge-guide.css"></style>

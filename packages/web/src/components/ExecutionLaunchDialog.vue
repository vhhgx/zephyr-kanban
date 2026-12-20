<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Bot, GitBranch, Play } from '@lucide/vue'
import { suggestBranchName, WORKTREES_DISPLAY, type GitSplitGranularity } from '@zephyr-kanban/core/domain/git'
import type { AgentRunOptions, Card, GitInfo, Project, ReviewFixMode, ReviewFixRequest } from '@zephyr-kanban/core'
import { api, request, type RuntimeInfo } from '../api/client.ts'
import { invalidateSettings, loadRuntime, loadSettings } from '../runtime-cache.ts'
import { useAgentSelection } from '../agent-selection.ts'
import { cardCode } from '../card-code.ts'
import { reviewFixRestriction } from './board/presentation.ts'
import BaseDialog from './BaseDialog.vue'
import AppSelect from './AppSelect.vue'

const GRANULARITY_OPTIONS: readonly { value: GitSplitGranularity; label: string; hint: string }[] = [
  { value: 'task', label: '按任务卡', hint: '每个任务独立工作树' },
  { value: 'feature', label: '按功能卡', hint: '同功能的任务共享一树' },
  { value: 'document', label: '按文档', hint: '同文档拆出的功能与任务共享一树' },
]

const props = defineProps<{
  card: Card; project: Project; findings?: readonly Card[]; submitting?: boolean; submitError?: string
}>()
const emit = defineEmits<{
  cancel: []; confirm: [options: AgentRunOptions]; batch: [input: Omit<ReviewFixRequest, 'requestId'>]; switchScope: [id: string]
}>()
const batchMode = ref<ReviewFixMode>('shared')
const failurePolicy = ref<string>()
const batchModes = [
  { mode: 'direct', label: '当前分支' },
  { mode: 'shared', label: '整批隔离（推荐）' },
  { mode: 'independent', label: '独立隔离' },
] as const
const eligible = computed(() => props.findings?.filter(c => !reviewFixRestriction(c, props.card)) ?? [])
const selected = ref(eligible.value.map(card => card.id))
const selection = computed(() => eligible.value.filter(c => selected.value.includes(c.id)))
const runtime = ref<RuntimeInfo | null>(null)
const batchBase = ref('')
const startFrom = ref<'target'|'review'>('target')
const review = computed(() => {
  const source = selection.value[0]?.reviewFixCheck?.review
  return source && selection.value.every(card => {
    const candidate = card.reviewFixCheck?.review
    return candidate?.head === source.head && candidate.branch === source.branch && candidate.dirty === source.dirty
  }) ? source : undefined
})
const pinned = computed(() => !!review.value?.head && !review.value.dirty)
const reviewLabel = computed(() => {
  const info = review.value
  if (!info?.head) return selection.value.some(card => card.reviewFixCheck?.review?.head)
    ? '所选问题的审查版本不同' : '未记录原审查提交'
  return '审查时 ' + (info.branch ?? 'HEAD') + ' · ' + info.head.slice(0, 8) +
    (info.dirty ? ' · 含未提交改动或审查期间有变更' : '')
})
const baseOptions = computed(() => {
  const info = gitInfo.value
  const branches = [info?.currentBranch, info?.defaultBase, review.value?.branch].filter((name): name is string => !!name)
  return [...new Set(branches)].map(value => ({ value, label: value,
    hint: value === info?.currentBranch ? '当前分支' : value === info?.defaultBase ? '默认分支' : '原审查分支' }))
})
const gitInfo = ref<(GitInfo & { systemPlan?: boolean }) | null>(null)
watch(baseOptions, options => {
  if (!options.some(option => option.value === batchBase.value)) batchBase.value = options[0]?.value ?? ''
})
// git 仓库项目默认隔离开发
const gitIsolation = ref<'none' | 'worktree'>('none')
const gitGranularity = ref<GitSplitGranularity>('feature')
const gitBranch = ref(suggestBranchName(props.card))
const showGuide = ref(false)
const error = ref<string | null>(null)
const { adapterType, permissionMode, adapter, adapterOptions, permissionOptions } = useAgentSelection(runtime, 'write')
const lastSelectionKey = 'zephyr-kanban.development-agent'

function lastSelection(): { adapterType: string; permissionMode: string } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(lastSelectionKey) ?? 'null')
    if (typeof saved?.adapterType === 'string' && typeof saved.permissionMode === 'string') return saved
  } catch { /* 浏览器禁用存储时沿用原有默认值 */ }
  return null
}

onMounted(async () => {
  if (props.findings) {
    void request<{ batchFailure: string; reviewBase: 'target'|'review' }>('/api/v1/collaboration/config?project=' + encodeURIComponent(props.project.id))
      .then(policy => { failurePolicy.value = policy.batchFailure; startFrom.value = policy.reviewBase })
      .catch(() => { /* 提交时由服务端读取最新项目策略。 */ })
  }
  void api.gitInfo(props.project.id, props.project.repoId, props.card.id)
    .then(info => {
      gitInfo.value = info
      batchBase.value = info.devBranch ?? info.currentBranch ?? info.defaultBase ?? ''
      if (!info.isRepo || info.unborn) batchMode.value = 'direct'
      if (info.isRepo && !info.unborn && props.card.gitBranch === null) gitIsolation.value = 'worktree'
    })
    .catch(() => { error.value = '无法读取项目 Git 状态，请重新打开弹窗' })
  // 运行时与设置走全局缓存：首次可能仍要探测 CLI，但之后打开浮窗是**同步命中**，
  // 不会再出现「下拉空白一会儿才出现选项」。
  try {
    runtime.value = await loadRuntime()
    const saved = lastSelection()
    const available = runtime.value.adapters.filter(item => item.available)
    const selected = available.find(item => item.type === saved?.adapterType)
      ?? available.find(item => item.type === props.card.sessionAdapterType)
      ?? available.find(item => item.type === runtime.value?.defaultAdapter)
      ?? available[0]
    adapterType.value = selected?.type ?? ''
    if (saved && selected?.type === saved.adapterType && selected.permissionModes.includes(saved.permissionMode)) {
      permissionMode.value = saved.permissionMode
    }
  } catch (cause) { error.value = cause instanceof Error ? cause.message : '无法读取 Agent 配置' }
  try {
    const settings = await loadSettings()
    gitGranularity.value = settings.gitSplitGranularity
    // 首次使用时在隔离区块顶部展示说明，可永久关闭（设置里可再开启）
    showGuide.value = !settings.gitGuideDismissed
  } catch { /* 读取失败时用默认 feature */ }
})

async function dismissGuide(): Promise<void> {
  showGuide.value = false
  try {
    const updated = await api.updateSettings({ gitGuideDismissed: true })
    invalidateSettings(updated)
  } catch { /* ignore */ }
}

function confirm(): void {
  const chooseIsolation = props.card.gitBranch === null && gitInfo.value?.isRepo === true
  const wantsWorktree = chooseIsolation && gitIsolation.value === 'worktree'
  const branch = gitBranch.value.trim()
  if (props.submitting || !gitInfo.value) return
  if (!props.findings && wantsWorktree && branch === '') {
    error.value = '请填写分支名'
    return
  }
  error.value = null
  try {
    localStorage.setItem(lastSelectionKey, JSON.stringify({ adapterType: adapterType.value, permissionMode: permissionMode.value }))
  } catch { /* 存储不可用不影响本次执行 */ }
  if (props.findings) {
    if (!selection.value.length) return
    emit('batch', {
      mode: batchMode.value, members: selection.value.map(({ id, updatedAt }) => ({ id, updatedAt })),
      adapterType: adapterType.value,
      ...(permissionMode.value ? { permissionMode: permissionMode.value } : {}),
      ...(batchMode.value !== 'direct' && batchBase.value ? { gitBase: batchBase.value } : {}),
      ...(batchMode.value !== 'direct' && pinned.value ? { startFrom: startFrom.value } : {}),
      ...(batchMode.value === 'direct' && gitInfo.value.currentBranch ? { currentBranch: gitInfo.value.currentBranch } : {}),
    })
    return
  }
  emit('confirm', {
    ...(adapterType.value ? { adapterType: adapterType.value } : {}),
    ...(permissionMode.value ? { permissionMode: permissionMode.value } : {}),
    ...(chooseIsolation ? { gitIsolation: gitIsolation.value } : {}),
    ...(wantsWorktree ? { gitBranch: branch, gitGranularity: gitGranularity.value } : {}),
  })
}
</script>

<template>
  <BaseDialog
    :open="true"
    eyebrow="EXECUTION AUTHORIZATION"
    :title="findings ? '批量修复审查问题' : '选择 Agent 并开始开发'"
    content-class="execution-launch-dialog"
    positioner-class="execution-launch-positioner"
    body-tag="div"
    close-mode="button"
    close-aria-label="取消执行"
    @close="!submitting && emit('cancel')"
  >
          <div class="execution-target"><Bot :size="19" /><span><strong>{{ findings ? project.name + ' · 审查问题' : card.title }}</strong><small>{{ project.name }} · {{ project.path }}</small></span></div>
          <p v-if="error || submitError" class="inline-error" role="alert">{{ error || submitError }}</p>
          <section v-if="findings" class="batch-selection">
            <header>
              <strong>已选 {{ selection.length }} / {{ findings.length }} 项</strong>
              <button type="button" @click="selected = eligible.map(c => c.id)">全选可修复项</button>
              <button type="button" @click="selected = []">清空</button>
            </header>
            <div class="batch-issues">
              <div v-for="item in findings" :key="item.id" class="batch-row">
                <label :title="item.title">
                  <input v-model="selected" type="checkbox" :value="item.id" :disabled="!!reviewFixRestriction(item, card)" />
                  <span class="member-code">{{ cardCode(item) }}</span>
                  <span class="issue-name">{{ item.title }}</span>
                  <span v-if="item.priority !== 'none'" class="priority-chip" :data-priority="item.priority">{{ { high: '高', medium: '中', low: '低' }[item.priority] }}</span>
                </label>
                <small v-if="reviewFixRestriction(item, card)">
                  {{ reviewFixRestriction(item, card) }}
                  <button v-if="!reviewFixRestriction(item)" type="button" @click="emit('switchScope', item.id)">切换到此组</button>
                </small>
                <small v-else-if="item.reviewFixCheck?.subtaskCount">保留 {{ item.reviewFixCheck.subtaskCount }} 个子任务，随缺陷一起流转</small>
              </div>
            </div>
          </section>
          <div class="form-grid">
            <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="CLI Agent" /></label>
            <label>权限模式<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限模式" /></label>
          </div>
          <small v-if="permissionMode === 'danger-full-access'" class="batch-hint">完全访问只控制 Agent 执行权限。看板仍按协同设置审批计划。</small>
          <div v-if="gitInfo?.unborn" class="git-isolation">
            <p class="section-kicker">执行方式</p>
            <p class="git-reuse-note" v-if="gitInfo.systemPlan || card.gitBranch">此任务需要已有分支，请先在 Git 管理中完成首次提交。</p>
            <p class="git-reuse-note" v-else>直接在当前分支 <code>{{ gitInfo.currentBranch }}</code> {{ findings ? '串行修复' : '开发' }}。完成首次提交后可使用独立工作树。</p>
          </div>
          <div v-else-if="findings && gitInfo" class="git-isolation">
            <p class="section-kicker">执行方式</p>
            <div v-if="gitInfo.isRepo" class="segmented segmented-three" role="radiogroup" aria-label="批量修复方式">
              <button v-for="option in batchModes" :key="option.mode" type="button" role="radio"
                :disabled="option.mode === 'direct' && !gitInfo.currentBranch"
                :aria-checked="batchMode === option.mode" :class="{ active: batchMode === option.mode }"
                @click="batchMode = option.mode">{{ option.label }}</button>
            </div>
            <p v-if="batchMode === 'direct'" class="git-reuse-note">直接在当前目录 {{ gitInfo.currentBranch }} 串行修复，不创建分支或工作树。</p>
            <template v-else>
              <label v-if="baseOptions.length > 1">修复基线及合并目标
                <AppSelect v-model="batchBase" :options="baseOptions" aria-label="修复基线及合并目标" />
              </label>
              <label v-if="pinned" class="review-start">修复起点
                <select v-model="startFrom" aria-label="修复起点">
                  <option value="target">目标分支当前提交</option>
                  <option value="review">审查提交 {{ review?.head?.slice(0, 8) }}</option>
                </select>
              </label>
              <p v-if="selection.length" class="git-reuse-note">{{ reviewLabel }}</p>
              <p class="git-reuse-note">从 <code>{{ pinned && startFrom === 'review' ? review?.head?.slice(0, 8) : batchBase }}</code> 开始，{{ batchMode === 'shared' ? '共用一个工作树，串行修复' : '为每项创建独立工作树，并行修复' }}。验收后合并到 <code>{{ batchBase }}</code>。不包含本地未提交的修改。</p>
            </template>
            <small class="batch-hint">{{ failurePolicy === 'pause' ? '单项暂停后，整批不再启动新任务。' : failurePolicy === 'continue' ? '单项暂停后，继续处理无依赖且文件不冲突的任务。' : '单项暂停时遵循项目的批次设置。' }}整批完成后统一验收。</small>
          </div>
          <div v-else-if="gitInfo?.isRepo" class="git-isolation">
            <p class="section-kicker">Git 隔离</p>
            <p v-if="showGuide && !card.gitBranch && gitIsolation === 'worktree'" class="git-guide-note">
              <GitBranch :size="14" />
              <span>开发会在项目下创建新的 Git 工作树（{{ WORKTREES_DISPLAY }}）并在独立分支上执行，Agent 的改动不影响你当前的工作区。<button type="button" class="git-guide-dismiss" @click="dismissGuide">不再显示</button></span>
            </p>
            <p v-if="card.gitBranch" class="git-reuse-note"><GitBranch :size="14" /> 沿用卡片已绑定的分支 <code>{{ card.gitBranch }}</code></p>
            <template v-else>
              <p v-if="gitInfo.systemPlan" class="git-reuse-note">跨仓库计划按任务使用独立工作树，验收后记录联调版本。</p>
              <div v-else class="segmented" role="radiogroup" aria-label="Git 隔离">
                <button type="button" role="radio" :disabled="!gitInfo.currentBranch" :aria-checked="gitIsolation === 'none'" :class="{ active: gitIsolation === 'none' }" @click="gitIsolation = 'none'">直接在当前分支</button>
                <button type="button" role="radio" :aria-checked="gitIsolation === 'worktree'" :class="{ active: gitIsolation === 'worktree' }" @click="gitIsolation = 'worktree'">新分支 + 新工作树（推荐）</button>
              </div>
              <p v-if="gitIsolation === 'none'" class="git-reuse-note">
                <GitBranch :size="14" /> <span>直接修改当前目录的 <code>{{ gitInfo.currentBranch }}</code> 分支，不创建分支或工作树。</span>
              </p>
              <div v-if="gitIsolation === 'worktree'" class="segmented segmented-three" role="radiogroup" aria-label="拆分维度">
                <button
                  v-for="option in GRANULARITY_OPTIONS"
                  :key="option.value"
                  type="button"
                  role="radio"
                  :aria-checked="gitGranularity === option.value"
                  :title="option.hint"
                  :class="{ active: gitGranularity === option.value }"
                  @click="gitGranularity = option.value"
                >{{ option.label }}</button>
              </div>
              <label v-if="gitIsolation === 'worktree'" class="git-branch-field">
                分支名
                <input v-model="gitBranch" spellcheck="false" />
                <small>基于 {{ gitInfo.defaultBase ?? gitInfo.currentBranch ?? '当前分支' }} 创建；工作树位于项目 {{ WORKTREES_DISPLAY }} 下</small>
              </label>
            </template>
          </div>
    <template #actions>
      <footer class="dialog-actions"><button class="button button-secondary" type="button" :disabled="submitting" @click="emit('cancel')">取消</button><button class="button button-primary" type="button" :disabled="submitting || !adapter?.available || !gitInfo || !!(gitInfo.unborn && (gitInfo.systemPlan || card.gitBranch)) || (!!findings && !selection.length)" @click="confirm"><Play :size="16" /> {{ submitting ? '启动中…' : findings ? '开始修复 ' + selection.length + ' 项' : '确认并启动' }}</button></footer>
    </template>
  </BaseDialog>
</template>

<style scoped>
.batch-hint { color: var(--ink-muted); font-size: 11px; }
.review-start select { width:100%; height:34px; border:1px solid var(--line); background:var(--paper); padding-inline:9px; border-radius:8px; color:var(--ink); font-size:13px }
.batch-selection { min-width: 0; margin: 0; font-size: 12px; }
.batch-selection header, .batch-row label { display: flex; align-items: center; gap: 8px; }
.batch-selection header { margin-bottom: 8px; }
.batch-selection header strong { margin-right: auto; }
.batch-selection button { color: var(--accent-dark); background: none; border: none; cursor: pointer; padding: 2px; font-size: 11px; }
.batch-issues { border: 1px solid var(--line); border-radius: 8px; max-height: min(24vh, 210px); overflow-y: auto; }
.batch-row { padding: 8px 10px; }
.batch-row + .batch-row { border-top: 1px solid var(--line); }
.batch-row label { cursor: pointer; color: var(--ink); font-size: 12px; font-weight: 400; }
.batch-row input[type=checkbox] { flex: none; width: 15px; height: 15px; min-height: 0; margin: 0; accent-color: var(--accent); }
.batch-row small { display: block; color: var(--ink-muted); margin-left: 23px; overflow-wrap: anywhere; }
.batch-row .priority-chip { border-radius: 4px; font-size: 11px; padding: 1px 5px; }
.issue-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
</style>

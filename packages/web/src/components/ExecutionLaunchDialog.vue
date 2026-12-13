<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Bot, GitBranch, Play } from '@lucide/vue'
import { suggestBranchName, WORKTREES_DISPLAY, type GitSplitGranularity } from '@zephyr-kanban/core/domain/git'
import type { AgentRunOptions, Card, GitInfo, Project } from '@zephyr-kanban/core'
import { api, type RuntimeInfo } from '../api/client.ts'
import { invalidateSettings, loadRuntime, loadSettings } from '../runtime-cache.ts'
import { useAgentSelection } from '../agent-selection.ts'
import BaseDialog from './BaseDialog.vue'
import AppSelect from './AppSelect.vue'

const GRANULARITY_OPTIONS: readonly { value: GitSplitGranularity; label: string; hint: string }[] = [
  { value: 'task', label: '按任务卡', hint: '每个任务独立工作树' },
  { value: 'feature', label: '按功能卡', hint: '同功能的任务共享一树' },
  { value: 'document', label: '按文档', hint: '同文档拆出的功能与任务共享一树' },
]

const props = defineProps<{ card: Card; project: Project }>()
const emit = defineEmits<{ cancel: []; confirm: [options: AgentRunOptions] }>()
const runtime = ref<RuntimeInfo | null>(null)
const gitInfo = ref<GitInfo | null>(null)
// git 仓库项目默认隔离开发
const gitIsolation = ref<'none' | 'worktree'>('none')
const gitGranularity = ref<GitSplitGranularity>('feature')
const gitBranch = ref(suggestBranchName(props.card))
const showGuide = ref(false)
const error = ref<string | null>(null)
const { adapterType, permissionMode, adapter, adapterOptions, permissionOptions } = useAgentSelection(runtime, 'write')

onMounted(async () => {
  // 运行时与设置走全局缓存：首次可能仍要探测 CLI，但之后打开浮窗是**同步命中**，
  // 不会再出现「下拉空白一会儿才出现选项」。
  try {
    runtime.value = await loadRuntime()
    adapterType.value = runtime.value.adapters.find(item => item.available && item.type === props.card.sessionAdapterType)?.type
      ?? runtime.value.adapters.find(item => item.available && item.type === runtime.value?.defaultAdapter)?.type
      ?? runtime.value.adapters.find(item => item.available)?.type
      ?? ''
  } catch (cause) { error.value = cause instanceof Error ? cause.message : '无法读取 Agent 配置' }
  // git 探测依赖具体项目，无法全局缓存；但它与 CLI 下拉无关，可以并行发出。
  void api.gitInfo(props.project.id)
    .then(info => {
      gitInfo.value = info
      if (info.isRepo && props.card.gitBranch === null) gitIsolation.value = 'worktree'
    })
    .catch(() => { /* git 探测失败时隐藏隔离选项 */ })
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
  const wantsWorktree = props.card.gitBranch === null && gitInfo.value?.isRepo === true && gitIsolation.value === 'worktree'
  const branch = gitBranch.value.trim()
  if (wantsWorktree && branch === '') {
    error.value = '请填写分支名'
    return
  }
  error.value = null
  emit('confirm', {
    ...(adapterType.value ? { adapterType: adapterType.value } : {}),
    ...(permissionMode.value && permissionMode.value !== 'default' ? { permissionMode: permissionMode.value } : {}),
    ...(wantsWorktree ? { gitIsolation: 'worktree' as const, gitBranch: branch, gitGranularity: gitGranularity.value } : {}),
  })
}
</script>

<template>
  <BaseDialog
    :open="true"
    eyebrow="EXECUTION AUTHORIZATION"
    title="选择 Agent 并开始开发"
    content-class="execution-launch-dialog"
    positioner-class="execution-launch-positioner"
    body-tag="div"
    close-mode="button"
    close-aria-label="取消执行"
    @close="emit('cancel')"
  >
          <div class="execution-target"><Bot :size="19" /><span><strong>{{ card.title }}</strong><small>{{ project.name }} · {{ project.path }}</small></span></div>
          <p v-if="error" class="inline-error">{{ error }}</p>
          <div class="form-grid">
            <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="CLI Agent" /></label>
            <label>权限模式<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限模式" /></label>
          </div>
          <div v-if="gitInfo?.isRepo" class="git-isolation">
            <p class="section-kicker">Git 隔离</p>
            <p v-if="showGuide" class="git-guide-note">
              <GitBranch :size="14" />
              <span>开发会在项目下创建新的 Git 工作树（{{ WORKTREES_DISPLAY }}）并在独立分支上执行，Agent 的改动不影响你当前的工作区。<button type="button" class="git-guide-dismiss" @click="dismissGuide">不再显示</button></span>
            </p>
            <p v-if="card.gitBranch" class="git-reuse-note"><GitBranch :size="14" /> 沿用卡片现有工作树：<code>{{ card.gitBranch }}</code></p>
            <template v-else>
              <div class="segmented" role="radiogroup" aria-label="Git 隔离">
                <button type="button" role="radio" :aria-checked="gitIsolation === 'none'" :class="{ active: gitIsolation === 'none' }" @click="gitIsolation = 'none'">直接在当前目录</button>
                <button type="button" role="radio" :aria-checked="gitIsolation === 'worktree'" :class="{ active: gitIsolation === 'worktree' }" @click="gitIsolation = 'worktree'">新分支 + 新工作树（推荐）</button>
              </div>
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
      <footer class="dialog-actions"><button class="button button-secondary" type="button" @click="emit('cancel')">取消</button><button class="button button-primary" type="button" :disabled="!adapter?.available" @click="confirm"><Play :size="16" /> 确认并启动</button></footer>
    </template>
  </BaseDialog>
</template>

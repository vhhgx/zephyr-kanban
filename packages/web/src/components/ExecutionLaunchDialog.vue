<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Bot, GitBranch, Play, X } from '@lucide/vue'
import { suggestBranchName, WORKTREES_DISPLAY, type GitSplitGranularity } from '@zephyr-kanban/core/domain/git'
import type { AgentRunOptions, Card, GitInfo, Project } from '@zephyr-kanban/core'
import { api, type RuntimeInfo } from '../api/client.ts'
import { adapterSelectOptions, permissionSelectOptions, preferredPermissionMode } from '../agent-options.ts'
import AppSelect from './AppSelect.vue'

const GRANULARITY_OPTIONS: readonly { value: GitSplitGranularity; label: string; hint: string }[] = [
  { value: 'task', label: '按任务卡', hint: '每个任务独立工作树' },
  { value: 'feature', label: '按功能卡', hint: '同功能的任务共享一树' },
  { value: 'document', label: '按文档', hint: '同文档拆出的功能与任务共享一树' },
]

const props = defineProps<{ card: Card; project: Project }>()
const emit = defineEmits<{ cancel: []; confirm: [options: AgentRunOptions] }>()
const runtime = ref<RuntimeInfo | null>(null)
const adapterType = ref('')
const permissionMode = ref('')
const gitInfo = ref<GitInfo | null>(null)
// git 仓库项目默认隔离开发
const gitIsolation = ref<'none' | 'worktree'>('none')
const gitGranularity = ref<GitSplitGranularity>('task')
const gitBranch = ref(suggestBranchName(props.card))
const showGuide = ref(false)
const error = ref<string | null>(null)
const adapter = computed(() => runtime.value?.adapters.find(item => item.type === adapterType.value) ?? null)
const adapterOptions = computed(() => adapterSelectOptions(runtime.value))
const permissionOptions = computed(() => permissionSelectOptions(adapter.value))

watch(adapter, value => {
  if (value !== null && !value.permissionModes.includes(permissionMode.value)) permissionMode.value = preferredPermissionMode(value, 'write')
})

onMounted(async () => {
  try {
    runtime.value = await api.runtime()
    adapterType.value = runtime.value.adapters.find(item => item.available && item.type === props.card.sessionAdapterType)?.type
      ?? runtime.value.adapters.find(item => item.available && item.type === runtime.value?.defaultAdapter)?.type
      ?? runtime.value.adapters.find(item => item.available)?.type
      ?? ''
  } catch (cause) { error.value = cause instanceof Error ? cause.message : '无法读取 Agent 配置' }
  try {
    gitInfo.value = await api.gitInfo(props.project.id)
    if (gitInfo.value.isRepo && props.card.gitBranch === null) gitIsolation.value = 'worktree'
  } catch { /* git 探测失败时隐藏隔离选项 */ }
  try {
    const settings = await api.settings()
    gitGranularity.value = settings.gitSplitGranularity
    // 首次使用时在隔离区块顶部展示说明，可永久关闭（设置里可再开启）
    showGuide.value = !settings.gitGuideDismissed
  } catch { /* 读取失败时用默认 task */ }
})

async function dismissGuide(): Promise<void> {
  showGuide.value = false
  await api.updateSettings({ gitGuideDismissed: true }).catch(() => {})
}

function confirm(): void {
  const wantsWorktree = props.card.gitBranch === null && gitInfo.value?.isRepo === true && gitIsolation.value === 'worktree'
  emit('confirm', {
    ...(adapterType.value ? { adapterType: adapterType.value } : {}),
    ...(permissionMode.value && permissionMode.value !== 'default' ? { permissionMode: permissionMode.value } : {}),
    ...(wantsWorktree ? { gitIsolation: 'worktree' as const, gitBranch: gitBranch.value.trim(), gitGranularity: gitGranularity.value } : {}),
  })
}
</script>

<template>
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('cancel') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner execution-launch-positioner" @click.self="emit('cancel')">
        <Dialog.Content class="dialog-content execution-launch-dialog">
          <header class="dialog-header"><div><span class="eyebrow">EXECUTION AUTHORIZATION</span><Dialog.Title>选择 Agent 并开始开发</Dialog.Title></div><button class="icon-button" type="button" aria-label="取消执行" title="关闭" @click="emit('cancel')"><X :size="18" /></button></header>
          <div class="dialog-body">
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
          </div>
          <footer class="dialog-actions"><button class="button button-secondary" type="button" @click="emit('cancel')">取消</button><button class="button button-primary" type="button" :disabled="!adapter?.available" @click="confirm"><Play :size="16" /> 确认并启动</button></footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

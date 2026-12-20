<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { FolderGit2, Maximize2, Minimize2, TerminalSquare } from '@lucide/vue'
import type { Project, ProjectRepository } from '@zephyr-kanban/core'
import { repositories } from '../api/git.ts'
import BaseDialog from './BaseDialog.vue'
import RepositoryGitDialog from './git/RepositoryGitDialog.vue'
import type { GitFocus } from './git/useGitManager.ts'

const props = defineProps<{ project: Project; focus?: GitFocus | undefined }>()
const emit = defineEmits<{ close: []; changed: []; openCard: [id: string]; terminal: [projectId: string, cwd: string] }>()
const manager = ref<InstanceType<typeof RepositoryGitDialog> | null>(null)
const toolbar = shallowRef<HTMLElement | null>(null)
const maximized = ref(false)
function switchRepo(event: Event) {
  const el = event.target as HTMLSelectElement
  const next = el.value
  el.value = selected.value ?? ''
  if (manager.value?.canClose()) selected.value = next
}
const repos = shallowRef<ProjectRepository[]>([])
const selected = ref(props.project.repoId)
const error = ref('')
const controller = new AbortController()
const target = computed(() => {
  const repo = repos.value.find(r => r.id === selected.value)
  return repo && { ...props.project, repoId: repo.id, path: repo.path, devBranch: repo.devBranch }
})

async function load() {
  error.value = ''
  try {
    repos.value = await repositories(props.project.id, false, controller.signal)
    selected.value ??= repos.value.find(r => r.isPrimary)?.id ?? props.project.id
    if (!target.value) error.value = '该仓库已移除，请重新打开项目设置'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取项目仓库'
  }
}
onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <BaseDialog :open="true" :title="'Git 管理 · ' + project.name" :content-class="'project-git-dialog gm' + (maximized ? ' gm-max' : '')"
    positioner-class="gm-positioner" :can-close="() => manager?.canClose() ?? true" :close-disabled="!!manager?.busy" @close="emit('close')">
    <template #header-icon><FolderGit2 class="gm-brand" :size="21" /></template>
    <template #header-extra>
      <select v-if="repos.length > 1" aria-label="选择 Git 仓库" class="gm-repo-select" :title="target?.path"
        :value="selected" :disabled="!manager || !!manager.locked" @change="switchRepo">
        <option v-for="r in repos" :key="r.id" :value="r.id">{{ r.name }}{{ r.isPrimary ? ' · 主仓库' : '' }}</option>
      </select>
      <div ref="toolbar" class="gm-toolbar-slot"></div>
      <button type="button" class="icon-button gm-header-tool" aria-label="打开项目终端" title="打开项目终端" :disabled="!target || !!manager?.locked" @click="target && manager?.canClose() && emit('terminal', project.id, target.path)"><TerminalSquare :size="17" /></button>
      <button type="button" class="icon-button" :aria-label="maximized ? '还原窗口' : '最大化'" :title="maximized ? '还原窗口' : '最大化'" @click="maximized = !maximized">
        <Minimize2 v-if="maximized" :size="16" /><Maximize2 v-else :size="16" />
      </button>
    </template>
    <RepositoryGitDialog v-if="target" ref="manager" :toolbar="toolbar" :key="target.repoId" :project="target"
      :focus="target.repoId === project.repoId ? focus : undefined" @changed="emit('changed')"
      @open-card="emit('openCard', $event)" @terminal="(id, path) => emit('terminal', id, path)" />
    <div v-else class="gm-empty">
      {{ error || '正在读取项目仓库…' }}
      <button v-if="error" class="button" type="button" @click="load">重新读取</button>
    </div>
  </BaseDialog>
</template>

<style>
.gm-repo-select { appearance: auto; cursor: pointer; max-width: min(30vw, 240px); min-width: 80px; height: 30px; border-radius: 7px; padding: 0 6px; font-size: 13px; color: var(--ink); background: var(--canvas); border: 1px solid var(--line-strong); }
</style>

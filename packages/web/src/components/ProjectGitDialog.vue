<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Check, FileDiff, GitBranch, Plus } from '@lucide/vue'
import type { Project } from '@zephyr-kanban/core'
import { api, type GitBranch as BranchInfo } from '../api/client.ts'
import BaseDialog from './BaseDialog.vue'
import AppSelect from './AppSelect.vue'
import DiffViewerDialog from './DiffViewerDialog.vue'

const props = defineProps<{ project: Project }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const branches = ref<readonly BranchInfo[]>([])
const devBranch = ref<string | null>(null)
const isRepo = ref(true)
const loading = ref(true)
const busy = ref(false)
const error = ref<string | null>(null)
const newBranch = ref('')
const newBranchBase = ref('')
const diffOpen = ref(false)

const baseOptions = computed(() => branches.value.map(branch => ({ value: branch.name, label: branch.name, hint: branch.subject.slice(0, 40) })))

async function load(): Promise<void> {
  try {
    const info = await api.gitInfo(props.project.id)
    isRepo.value = info.isRepo
    if (!info.isRepo) return
    const result = await api.projectBranches(props.project.id)
    branches.value = result.branches
    devBranch.value = result.devBranch
    if (newBranchBase.value === '') newBranchBase.value = info.defaultBase ?? result.branches[0]?.name ?? ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取分支列表'
  } finally {
    loading.value = false
  }
}

onMounted(load)

async function setDev(branch: string | null): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    const project = await api.setDevBranch(props.project.id, branch)
    devBranch.value = project.devBranch
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '设置开发主分支失败'
  } finally {
    busy.value = false
  }
}

async function create(): Promise<void> {
  const name = newBranch.value.trim()
  if (busy.value || name === '') return
  busy.value = true
  error.value = null
  try {
    branches.value = await api.createBranch(props.project.id, name, newBranchBase.value || undefined)
    newBranch.value = ''
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '创建分支失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <BaseDialog
    :open="true"
    eyebrow="GIT BRANCHES"
    :title="`${project.name} 的分支`"
    content-class="project-git-dialog"
    @close="emit('close')"
  >
          <section class="git-panel-body">
            <p class="git-panel-hint">开发主分支决定工作树从哪个分支拉出、验收通过后合回哪里；未设置时自动探测（origin/HEAD → main → master）。</p>
            <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
            <p v-else-if="loading" class="picker-empty">正在读取分支…</p>
            <p v-else-if="!isRepo" class="picker-empty">该项目目录不是 Git 仓库，无法管理分支。</p>
            <template v-else>
              <ol class="branch-list">
                <li v-for="branch in branches" :key="branch.name" :class="{ 'is-dev': branch.name === devBranch }">
                  <span>
                    <strong><GitBranch :size="14" /> {{ branch.name }}<em v-if="branch.name === devBranch">开发主分支</em></strong>
                    <small>{{ branch.subject || '（无提交说明）' }}</small>
                  </span>
                  <button
                    v-if="branch.name !== devBranch"
                    class="button button-secondary"
                    type="button"
                    :disabled="busy"
                    @click="setDev(branch.name)"
                  >设为开发主分支</button>
                  <span v-else class="branch-current"><Check :size="14" /> 已设为基线</span>
                </li>
              </ol>
              <div class="branch-create">
                <label>基于<AppSelect v-model="newBranchBase" :options="baseOptions" aria-label="基线分支" /></label>
                <label>新建分支<input v-model="newBranch" placeholder="如 dev_0918" spellcheck="false" /></label>
                <button class="button button-primary" type="button" :disabled="busy || newBranch.trim() === ''" @click="create"><Plus :size="15" /> 创建</button>
              </div>
              <button v-if="devBranch !== null" class="button button-secondary branch-reset" type="button" :disabled="busy" @click="setDev(null)">恢复自动探测</button>
            </template>
          </section>
    <template #actions>
      <footer class="dialog-actions">
        <button v-if="isRepo" class="button button-secondary" type="button" @click="diffOpen = true"><FileDiff :size="14" /> 查看代码 Diff</button>
        <Dialog.CloseTrigger class="button button-secondary">关闭</Dialog.CloseTrigger>
      </footer>
    </template>
  </BaseDialog>
  <DiffViewerDialog
    v-if="diffOpen"
    :project-id="project.id"
    :title="`项目变更 · ${project.name}`"
    @close="diffOpen = false"
  />
</template>

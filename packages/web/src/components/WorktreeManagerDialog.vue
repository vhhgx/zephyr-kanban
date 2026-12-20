<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { FileDiff, GitBranch, GitMerge, Maximize2, RefreshCw, Trash2 } from '@lucide/vue'
import { api, type ManagedWorktree } from '../api/client.ts'
import BaseDialog from './BaseDialog.vue'
import DiffViewerDialog from './DiffViewerDialog.vue'

const props = defineProps<{ projectId?: string | null }>()
const emit = defineEmits<{ close: []; openCard: [cardId: string]; changed: [] }>()
const worktrees = ref<readonly ManagedWorktree[]>([])
const loading = ref(true)
const busyKey = ref<string | null>(null)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const diffItem = ref<ManagedWorktree | null>(null)

const grouped = computed(() => {
  const map = new Map<string, { label: string; path: string; items: ManagedWorktree[] }>()
  for (const item of worktrees.value) {
    const key = JSON.stringify([item.projectId, item.repoId])
    const label = item.repoName === item.projectName ? item.projectName : [item.projectName, item.repoName].join(' · ')
    const entry = map.get(key) ?? { label, path: item.projectPath, items: [] }
    entry.items.push(item)
    map.set(key, entry)
  }
  return [...map.entries()].map(([key, value]) => ({ key, ...value }))
})

async function load(): Promise<void> {
  loading.value = true
  try {
    const result = await api.worktrees()
    worktrees.value = props.projectId ? result.filter(item => item.projectId === props.projectId) : result
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取工作树列表'
  } finally {
    loading.value = false
  }
}

onMounted(load)

async function run(item: ManagedWorktree, action: 'merge' | 'remove'): Promise<void> {
  const key = `${item.cardId}:${action}`
  if (busyKey.value !== null) return
  busyKey.value = key
  error.value = null
  notice.value = null
  try {
    if (action === 'merge') {
      const result = await api.mergeWorktree(item.cardId)
      notice.value = `已把 ${result.branch} 合并到 ${result.target}`
    } else {
      await api.removeWorktree(item.cardId)
      notice.value = `已删除 ${item.branch} 的工作树（分支保留）`
    }
    await load()
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '操作失败'
  } finally {
    busyKey.value = null
  }
}
</script>

<template>
  <BaseDialog
    :open="true"
    eyebrow="WORKTREE MANAGER"
    title="工作树管理"
    content-class="worktree-manager-dialog"
    body-tag="section"
    @close="emit('close')"
  >
    <template #header-extra>
      <button class="icon-button" type="button" aria-label="刷新" title="刷新" :disabled="loading" @click="load"><RefreshCw :size="17" /></button>
    </template>
            <p class="git-panel-hint">按项目与仓库列出卡片关联的工作树。合并会先干跑检查冲突（有冲突则不落地），删除只移除工作树目录、保留分支。</p>
            <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
            <p v-else-if="notice" class="settings-saved">{{ notice }}</p>
            <p v-if="loading" class="picker-empty">正在读取工作树…</p>
            <p v-else-if="worktrees.length === 0" class="picker-empty">当前没有已开启的工作树。</p>
            <div v-for="group in grouped" :key="group.key" class="worktree-group">
              <p class="section-kicker" :title="group.path">{{ group.label }}</p>
              <ul class="worktree-manage-list">
                <li v-for="item in group.items" :key="item.cardId">
                  <div class="worktree-manage-main">
                    <strong><GitBranch :size="14" /> {{ item.branch }}</strong>
                    <small>{{ item.cardTitle }}</small>
                    <code v-if="item.exists">{{ item.worktreePath }}</code>
                    <small v-else class="worktree-missing">工作树目录不存在</small>
                  </div>
                  <div class="worktree-manage-tags">
                    <span v-if="item.dirty" class="worktree-tag is-warn">未提交改动</span>
                    <span v-else-if="item.exists" class="worktree-tag is-ok">干净</span>
                    <span v-if="item.ahead > 0" class="worktree-tag">领先 {{ item.target }} {{ item.ahead }} 个提交</span>
                  </div>
                  <div class="worktree-manage-actions">
                    <button class="button button-secondary" type="button" :disabled="!item.exists" @click="diffItem = item"><FileDiff :size="14" /> 查看 Diff</button>
                    <button class="button button-secondary" type="button" @click="emit('openCard', item.cardId)"><Maximize2 :size="14" /> 打开卡片</button>
                    <button
                      class="button button-secondary"
                      type="button"
                      :disabled="busyKey !== null || !item.exists"
                      @click="run(item, 'merge')"
                    ><GitMerge :size="14" /> 合并到 {{ item.target ?? '主分支' }}</button>
                    <button
                      class="button button-secondary worktree-danger"
                      type="button"
                      :disabled="busyKey !== null || !item.exists || item.dirty"
                      :title="item.dirty ? '存在未提交改动，先提交或清理后再删除' : '删除工作树目录'"
                      @click="run(item, 'remove')"
                    ><Trash2 :size="14" /> 删除工作树</button>
                  </div>
                </li>
              </ul>
            </div>
    <template #actions>
      <footer class="dialog-actions">
        <Dialog.CloseTrigger class="button button-secondary">关闭</Dialog.CloseTrigger>
      </footer>
    </template>
  </BaseDialog>
  <DiffViewerDialog
    v-if="diffItem !== null"
    :card-id="diffItem.cardId"
    :title="`工作树变更 · ${diffItem.repoName} · ${diffItem.branch}`"
    @close="diffItem = null"
  />
</template>

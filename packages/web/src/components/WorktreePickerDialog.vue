<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { GitBranch } from '@lucide/vue'
import type { Card } from '@zephyr-kanban/core'
import { api, type ProjectWorktree } from '../api/client.ts'
import BaseDialog from './BaseDialog.vue'

const props = defineProps<{ card: Card; projectId: string; projectName: string }>()
const emit = defineEmits<{ close: []; attached: [card: Card] }>()
const worktrees = ref<readonly ProjectWorktree[]>([])
const loading = ref(true)
const busyBranch = ref<string | null>(null)
const error = ref<string | null>(null)

onMounted(async () => {
  try {
    worktrees.value = await api.projectWorktrees(props.projectId, props.card.id)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取工作树列表'
  } finally {
    loading.value = false
  }
})

async function attach(item: ProjectWorktree): Promise<void> {
  if (busyBranch.value !== null || !item.available) return
  busyBranch.value = item.branch
  error.value = null
  try {
    const card = await api.attachWorktree(props.card.id, item.branch)
    emit('attached', card)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '加入工作树失败'
  } finally {
    busyBranch.value = null
  }
}
</script>

<template>
  <BaseDialog
    :open="true"
    eyebrow="REUSE WORKTREE"
    title="使用现有工作树"
    content-class="worktree-picker-dialog"
    @close="emit('close')"
  >
          <section class="picker-body">
            <p class="picker-target"><GitBranch :size="15" /><span>卡片「{{ card.title }}」将加入所选工作树并在其中执行开发</span></p>
            <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
            <p v-else-if="loading" class="picker-empty">正在读取 {{ projectName }} 的工作树…</p>
            <ol v-else-if="worktrees.length" class="worktree-list">
              <li v-for="item in worktrees" :key="item.branch">
                <button type="button" :disabled="busyBranch !== null || !item.available" @click="attach(item)">
                  <strong><GitBranch :size="14" /> {{ item.branch }}</strong>
                  <small>{{ item.cardTitle }} · {{ item.available ? item.worktreePath : '工作树目录不存在' }}</small>
                </button>
              </li>
            </ol>
            <p v-else class="picker-empty">当前项目还没有已开启的工作树，可在项目的「Git 管理」中新建工作树，或在卡片上发起隔离开发。</p>
          </section>
    <template #actions>
      <footer class="dialog-actions">
        <Dialog.CloseTrigger class="button button-secondary">关闭</Dialog.CloseTrigger>
      </footer>
    </template>
  </BaseDialog>
</template>

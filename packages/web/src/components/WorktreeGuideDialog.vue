<script setup lang="ts">
import { ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { GitBranch, X } from '@lucide/vue'
import type { GitSplitGranularity } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'

const emit = defineEmits<{ confirm: [granularity: GitSplitGranularity | 'none', dismiss: boolean]; cancel: [] }>()
const granularity = ref<GitSplitGranularity | 'none'>('task')
const busy = ref(false)
const error = ref<string | null>(null)

const OPTIONS: readonly { value: GitSplitGranularity | 'none'; label: string; description: string }[] = [
  { value: 'task', label: '按任务卡拆分', description: '每个任务在独立工作树中开发，互不影响；关联紧密的任务需要自行串行合并。' },
  { value: 'feature', label: '按功能卡拆分', description: '同一功能卡下的所有任务共享一个工作树，适合接口/实现相互依赖的关联任务。' },
  { value: 'document', label: '按文档拆分', description: '一份需求文档拆出的所有功能卡和任务共享一个工作树，整体验收后一次合并。' },
  { value: 'none', label: '不拆分', description: '不创建分支与工作树，直接在当前项目目录中开发；改动会落在你的工作区里。' },
]

async function confirm(dismiss: boolean): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    await api.updateSettings({
      // 选「不拆分」时不覆盖拆分维度的既有设置，只记不再弹出
      ...(granularity.value === 'none' ? {} : { gitSplitGranularity: granularity.value }),
      ...(dismiss ? { gitGuideDismissed: true } : {}),
    })
    emit('confirm', granularity.value, dismiss)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存设置失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('cancel') }">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner">
        <Dialog.Content class="dialog-content worktree-guide-dialog">
          <header class="dialog-header">
            <div><span class="eyebrow">GIT WORKTREE</span><Dialog.Title>工作树隔离开发</Dialog.Title></div>
            <Dialog.CloseTrigger class="icon-button" aria-label="关闭" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
          </header>
          <section class="guide-body">
            <p class="guide-intro">
              <GitBranch :size="15" />
              开发任务会在项目下创建新的 Git 工作树（.kanflow/worktrees/）并在独立分支上执行，Agent 的改动不会影响你当前的工作区；验收通过后再由你决定何时合并。
            </p>
            <p class="guide-question">默认按什么维度拆分工作树？</p>
            <div class="guide-options" role="radiogroup" aria-label="工作树拆分维度">
              <button
                v-for="option in OPTIONS"
                :key="option.value"
                type="button"
                role="radio"
                :aria-checked="granularity === option.value"
                class="guide-option"
                :class="{ active: granularity === option.value }"
                @click="granularity = option.value"
              >
                <strong>{{ option.label }}</strong>
                <small>{{ option.description }}</small>
              </button>
            </div>
            <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
          </section>
          <footer class="dialog-actions">
            <button class="button button-secondary" type="button" :disabled="busy" @click="confirm(true)">保存选择，之后不再弹出</button>
            <button class="button button-primary" type="button" :disabled="busy" @click="confirm(false)">确认并开始</button>
          </footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

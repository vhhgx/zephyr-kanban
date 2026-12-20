<script setup lang="ts">
import type { BranchMerge } from '@zephyr-kanban/core'

const model = defineModel<BranchMerge>({ required: true })
defineProps<{ confirmed?: boolean; disabled?: boolean; compact?: boolean }>()
function set(key: keyof BranchMerge, event: Event) {
  model.value = { ...model.value, [key]: (event.target as HTMLSelectElement).value }
}
</script>

<template>
  <div class="merge-options" :class="{ compact }">
    <label v-if="!confirmed">
      <span>合并时机</span>
      <select aria-label="合并时机" :disabled="disabled" :value="model.timing" @change="set('timing', $event)">
        <option value="on-acceptance">验收通过后合并</option>
        <option value="manual">稍后手动合并</option>
      </select>
    </label>
    <label>
      <span>合并方式</span>
      <select aria-label="合并方式" :disabled="disabled" :value="model.method" @change="set('method', $event)">
        <option value="rebase-merge">变基后合并</option>
        <option value="ff-only">仅快进</option>
      </select>
    </label>
    <label>
      <span>合并成功后</span>
      <select aria-label="合并成功后" :disabled="disabled" :value="model.cleanup" @change="set('cleanup', $event)">
        <option value="keep">保留源分支</option>
        <option value="delete">删除本地源分支</option>
      </select>
    </label>
    <p v-if="!compact" class="merge-help">{{ model.method === 'ff-only' ? '仅在目标分支可以直接前进时合并。分叉时停下，保留两边的提交。' : '把源分支的提交移到目标分支最新提交之后，再生成一条合并记录。分叉时会改写源分支的提交。' }}</p>
  </div>
</template>

<style scoped>
.merge-options { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(146px, 100%), 1fr)); gap: 10px; min-width: 0; }
.merge-options.compact { grid-template-columns: repeat(auto-fit, minmax(min(128px, 100%), 1fr)); gap: 8px; }
@container (max-width: 440px) {
  .merge-options.compact label:first-child:nth-last-child(3) { grid-column: 1 / -1; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 12px; }
}
.merge-options label { display: grid; gap: 5px; color: var(--ink-muted); min-width: 0; font-size: 12px; font-weight: 500; }
.merge-options label select { appearance: auto; padding: 0 6px; width: 100%; height: 33px; min-width: 0; background: var(--paper); color: var(--ink); font: inherit; border: 1px solid var(--line-strong); border-radius: 7px; cursor: pointer; }
.merge-options label select:focus-visible { outline: 2px solid var(--accent); }
.merge-help { grid-column: 1 / -1; margin: 0; font-size: 12px; color: var(--ink-muted); font-weight: 400; line-height: 1.6; }
</style>

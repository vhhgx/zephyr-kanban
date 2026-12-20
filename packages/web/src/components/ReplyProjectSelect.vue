<script setup lang="ts">
import { computed } from 'vue'
import { Folder } from '@lucide/vue'
import type { Project } from '@zephyr-kanban/core'
import AppSelect from './AppSelect.vue'

const props = defineProps<{ projects: readonly Project[]; disabled?: boolean }>()
const value = defineModel<string>({ required: true })
const options = computed(() => [
  { value: '', label: '未分配' },
  ...props.projects.filter(p => p.status === 'active').map(p => ({ value: p.id, label: p.name })),
])
const selected = computed(() => options.value.find(p => p.value === value.value)?.label ?? '项目不可用')
</script>

<template>
  <div class="reply-project" :title="selected + ' · 仅更改本条回复的建卡和备忘归属'">
    <Folder :size="14" aria-hidden="true" />
    <AppSelect v-model="value" :aria-label="'本条回复的归属项目，' + selected" :options="options"
      placeholder="项目不可用" :disabled="disabled === true" />
  </div>
</template>

<style scoped>
.reply-project {
  display: inline-flex;
  position: relative;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  color: var(--ink-muted);
}
.reply-project > svg { position: absolute; left: 8px; pointer-events: none; z-index: 1; }
.reply-project :deep(.app-select) { width: auto; max-width: 100%; }
.reply-project :deep(.app-select-trigger) {
  display: flex;
  align-items: center;
  width: auto;
  max-width: 100%;
  min-height: 28px;
  height: 28px;
  gap: 6px;
  padding: 0 7px 0 28px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: var(--wash);
  color: inherit;
  font-size: 12px;
  line-height: 1.3;
}
.reply-project :deep(.app-select-value) { display: block; max-width: 17ch; }
.reply-project :deep(.app-select-caret) { width: 12px; height: 12px; }
.reply-project:hover, .reply-project:focus-within { color: var(--accent-dark); }
.reply-project :deep(.app-select-trigger:hover), .reply-project :deep(.open .app-select-trigger) {
  border-color: var(--line-strong);
  background: var(--accent-soft);
}
</style>

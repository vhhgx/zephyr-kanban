<script setup lang="ts">
import { computed } from 'vue'
import type { Project } from '@zephyr-kanban/core'

const props = defineProps<{ project?: Project | undefined; disabled?: boolean }>()
const selected = defineModel<string>({ required: true })
const options = computed(() => props.project?.moduleOptions ?? [])
const rootName = computed(() => options.value.find((m) => m.repoId === props.project?.id)?.repo)
</script>

<template>
  <label v-if="options.length > 1" class="module-picker">
    仓库与模块
    <select v-model="selected" aria-label="仓库与模块" :disabled="disabled">
      <option value="">不限定模块 · {{ rootName ?? '接入目录' }}</option>
      <option v-for="m in options" :key="m.id" :value="m.id">
        {{ m.repo }} · {{ m.subPath === '.' ? '根目录' : m.name + ' (' + m.subPath + ')' }} · {{ m.role }}
      </option>
    </select>
  </label>
</template>

<style scoped>
.module-picker {
  display: grid;
  gap: 5px;
  flex: 1 1 165px;
  min-width: 0;
  font-size: 12px;
}
.module-picker select {
  appearance: auto;
  cursor: pointer;
  width: 100%;
  min-width: 0;
  padding: 6px;
  border-radius: 6px;
  border: 1px solid var(--line-strong);
  background: white;
  color: var(--ink);
  font: inherit;
  font-weight: 400;
}
</style>

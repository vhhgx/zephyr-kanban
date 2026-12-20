<script setup lang="ts">
import { ArrowRight, Folder } from '@lucide/vue'
import type { Project } from '@zephyr-kanban/core'
import BaseDialog from '../BaseDialog.vue'

defineProps<{ title: string; projects: readonly Project[] }>()
const emit = defineEmits<{ select: [project: Project]; close: [] }>()
</script>

<template>
  <BaseDialog :title="title" eyebrow="选择项目" @close="emit('close')">
    <div class="project-options">
      <button v-for="project in projects" :key="project.id" type="button" @click="emit('select', project)">
        <Folder :size="17" />
        <span
          ><strong>{{ project.name }}</strong
          ><small :title="project.path">{{ project.path }}</small></span
        >
        <ArrowRight :size="16" />
      </button>
      <p v-if="!projects.length">暂无可选项目</p>
    </div>
  </BaseDialog>
</template>

<style scoped>
.project-options {
  display: grid;
  gap: 5px;
  padding: 12px 16px 18px;
  overflow-y: auto;
}
.project-options button {
  display: flex;
  text-align: left;
  align-items: center;
  gap: 12px;
  color: var(--ink-muted);
  background: transparent;
  padding: 10px;
  border: 0;
  border-radius: 8px;
  cursor: pointer;
  min-width: 0;
}
.project-options button:hover,
.project-options button:focus-visible {
  background: var(--canvas);
  color: var(--ink);
}
.project-options span {
  flex: 1;
  display: grid;
  min-width: 0;
  gap: 4px;
}
.project-options strong,
.project-options small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.project-options strong {
  font-size: 14px;
  color: var(--ink);
}
.project-options small {
  font-family: var(--font-mono);
  font-size: 11px;
}
</style>

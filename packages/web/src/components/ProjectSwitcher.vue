<script setup lang="ts">
import { ChevronDown, FolderKanban } from '@lucide/vue'
import type { Project } from '@zephyr-kanban/core'

defineProps<{
  projects: readonly Project[]
  currentProjectId: string | null
}>()

const emit = defineEmits<{
  select: [projectId: string]
}>()
</script>

<template>
  <label class="project-switcher">
    <FolderKanban :size="15" aria-hidden="true" />
    <select
      aria-label="选择项目"
      :value="currentProjectId ?? ''"
      @change="emit('select', ($event.target as HTMLSelectElement).value)"
    >
      <option v-if="projects.length === 0" value="">暂无项目</option>
      <option v-for="project in projects" :key="project.id" :value="project.id">
        {{ project.name }}
      </option>
    </select>
    <ChevronDown :size="14" aria-hidden="true" />
  </label>
</template>

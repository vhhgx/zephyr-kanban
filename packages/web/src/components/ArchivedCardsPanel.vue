<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ArchiveRestore, RotateCcw } from '@lucide/vue'
import type { Card, Project } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'
import BaseDialog from './BaseDialog.vue'
import AppSelect from './AppSelect.vue'

const props = defineProps<{ projects: readonly Project[]; initialProjectId: string | null }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const projectId = ref('')
const cards = ref<readonly Card[]>([])
const busyCardId = ref<string | null>(null)
const error = ref<string | null>(null)
const visibleCards = computed(() => projectId.value === '' ? cards.value : cards.value.filter(card => (card.projectId ?? 'unassigned') === projectId.value))
const projectOptions = computed(() => [
  { value: '', label: '全部项目' },
  { value: 'unassigned', label: '未分配' },
  ...props.projects.map(project => ({ value: project.id, label: `${project.name} · ${project.path}` })),
])

function projectName(id: string | null): string {
  if (id === null) return '未分配'
  return props.projects.find(project => project.id === id)?.name ?? '未知项目'
}

async function load(): Promise<void> {
  error.value = null
  try { cards.value = await api.archivedCards() }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '无法读取归档卡片' }
}

async function restore(card: Card): Promise<void> {
  busyCardId.value = card.id
  error.value = null
  try {
    await api.restoreCard(card.id)
    await load()
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '恢复卡片失败'
  } finally { busyCardId.value = null }
}

onMounted(() => {
  projectId.value = props.initialProjectId ?? ''
  void load()
})
</script>

<template>
  <BaseDialog
    open
    title="卡片归档"
    :eyebrow="`CARD ARCHIVE / ${visibleCards.length}`"
    content-class="archive-panel"
    close-aria-label="关闭卡片归档"
    @close="emit('close')"
  >
    <label class="archive-project-filter">项目<AppSelect v-model="projectId" :options="projectOptions" aria-label="按项目过滤" /></label>
    <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
    <ol v-if="visibleCards.length" class="archive-card-list">
      <li v-for="card in visibleCards" :key="card.id">
        <span class="archive-card-icon"><ArchiveRestore :size="17" /></span>
        <span>
          <small :title="`${projectName(card.projectId)} · ${card.type} · ${card.columnKey}`">{{ projectName(card.projectId) }} · {{ card.type }} · {{ card.columnKey }}</small>
          <strong :title="card.title">{{ card.title }}</strong>
          <time :title="card.archivedAt ? new Date(card.archivedAt).toLocaleString() : undefined">{{ card.archivedAt ? new Date(card.archivedAt).toLocaleString() : '' }}</time>
        </span>
        <button class="button button-secondary" type="button" :disabled="busyCardId !== null" @click="restore(card)"><RotateCcw :size="15" /> 恢复</button>
      </li>
    </ol>
    <p v-else class="empty-notifications">当前筛选范围没有归档卡片</p>
  </BaseDialog>
</template>

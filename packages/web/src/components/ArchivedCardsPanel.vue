<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { ArchiveRestore, RotateCcw, X } from '@lucide/vue'
import type { Card, Project } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'
import AppSelect from './AppSelect.vue'

const props = defineProps<{ projects: readonly Project[]; currentProjectId: string | null }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const projectId = ref('')
const cards = ref<readonly Card[]>([])
const busyCardId = ref<string | null>(null)
const error = ref<string | null>(null)
const visibleCards = computed(() => projectId.value === '' ? cards.value : cards.value.filter(card => card.projectId === projectId.value))
const projectOptions = computed(() => [
  { value: '', label: '全部项目' },
  ...props.projects.map(project => ({ value: project.id, label: `${project.name} · ${project.path}` })),
])

function projectName(id: string): string {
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
  projectId.value = props.currentProjectId ?? ''
  void load()
})
</script>

<template>
  <Dialog.Root open @open-change="event => { if (!event.open) emit('close') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner" @click.self="emit('close')">
        <Dialog.Content class="dialog-content archive-panel">
          <header class="dialog-header">
            <div><span class="eyebrow">CARD ARCHIVE / {{ visibleCards.length }}</span><Dialog.Title>卡片归档</Dialog.Title></div>
            <Dialog.CloseTrigger class="icon-button" aria-label="关闭卡片归档" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
          </header>
          <label class="archive-project-filter">项目<AppSelect v-model="projectId" :options="projectOptions" aria-label="按项目过滤" /></label>
          <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
          <ol v-if="visibleCards.length" class="archive-card-list">
            <li v-for="card in visibleCards" :key="card.id">
              <span class="archive-card-icon"><ArchiveRestore :size="17" /></span>
              <span><small>{{ projectName(card.projectId) }} · {{ card.type }} · {{ card.columnKey }}</small><strong>{{ card.title }}</strong><time>{{ card.archivedAt ? new Date(card.archivedAt).toLocaleString() : '' }}</time></span>
              <button class="button button-secondary" type="button" :disabled="busyCardId !== null" @click="restore(card)"><RotateCcw :size="15" /> 恢复</button>
            </li>
          </ol>
          <p v-else class="empty-notifications">当前筛选范围没有归档卡片</p>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

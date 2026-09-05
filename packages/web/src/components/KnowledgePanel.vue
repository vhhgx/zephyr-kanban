<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { BookOpenText, FileText, X } from '@lucide/vue'
import type { KnowledgeEntry, KnowledgeFile } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'

const props = defineProps<{ projectId: string }>()
const emit = defineEmits<{ close: [] }>()
const entries = ref<readonly KnowledgeEntry[]>([])
const selected = ref<KnowledgeFile>('OVERVIEW.md')
const html = ref('')
const error = ref<string | null>(null)

async function openFile(file: KnowledgeFile): Promise<void> {
  selected.value = file
  error.value = null
  try {
    html.value = (await api.knowledgeFile(props.projectId, file)).html
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取知识文件'
  }
}

onMounted(async () => {
  try {
    entries.value = await api.knowledge(props.projectId)
    await openFile(selected.value)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取知识库'
  }
})
</script>

<template>
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('close') }">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner knowledge-positioner">
        <Dialog.Content class="knowledge-panel">
          <header class="detail-header">
            <div class="panel-title">
              <BookOpenText :size="20" />
              <div>
                <span class="eyebrow">PROJECT MEMORY</span>
                <Dialog.Title>项目知识库</Dialog.Title>
              </div>
            </div>
            <Dialog.CloseTrigger class="icon-button" aria-label="关闭知识库" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
          </header>
          <div class="knowledge-body">
            <nav aria-label="知识文件">
              <button
                v-for="entry in entries"
                :key="entry.id"
                type="button"
                :class="{ active: selected === entry.filePath }"
                @click="openFile(entry.filePath as KnowledgeFile)"
              >
                <FileText :size="15" />
                <span>{{ entry.filePath }}</span>
                <small>{{ entry.wordCount }}</small>
              </button>
            </nav>
            <article class="knowledge-document">
              <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
              <div v-else class="vp-doc" v-html="html" />
            </article>
          </div>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

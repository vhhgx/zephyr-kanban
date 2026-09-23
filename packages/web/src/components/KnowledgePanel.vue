<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Archive, BookOpenText, FileText, Pencil, Save, StickyNote, X } from '@lucide/vue'
import type { KnowledgeEntry, KnowledgeFile } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'

const props = defineProps<{ projectId: string; cardId?: string | null | undefined }>()
const emit = defineEmits<{ close: [] }>()
const entries = ref<readonly KnowledgeEntry[]>([])
const selected = ref<KnowledgeFile>('OVERVIEW.md')
const markdown = ref('')
const html = ref('')
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const editing = ref(false)
const draft = ref('')
const saving = ref(false)
const archives = ref<readonly string[]>([])
const archiveOpen = ref<string | null>(null)

/** 已知知识文件的中文名与用途描述（nav 用中文描述这个区域是做什么的，文件名作为技术引用）。 */
const FILE_LABELS: Readonly<Record<string, { readonly name: string; readonly desc: string }>> = {
  'OVERVIEW.md': { name: '项目概览', desc: '项目用途与架构' },
  'UI-SPEC.md': { name: '界面规范', desc: '用户界面规则' },
  'CONVENTIONS.md': { name: '工程约定', desc: '项目工程约定' },
  'DECISIONS.md': { name: '决策记录', desc: '架构与实现决策' },
  'INDEX.md': { name: '文档索引', desc: '文档目录' },
}
function fileLabel(filePath: string): { readonly name: string; readonly desc: string } {
  return FILE_LABELS[filePath] ?? { name: filePath, desc: '' }
}
const previewOpen = ref(false)
const previewLoading = ref(false)
const contextPreview = ref<string | null>(null)

const selectedLabel = computed(() => archiveOpen.value ?? selected.value)
const injectedWords = computed(() => entries.value
  .filter(entry => entry.injected)
  .reduce((total, entry) => total + entry.wordCount, 0))

async function openFile(file: KnowledgeFile): Promise<void> {
  selected.value = file
  archiveOpen.value = null
  editing.value = false
  error.value = null
  try {
    const result = await api.knowledgeFile(props.projectId, file)
    markdown.value = result.markdown
    html.value = result.html
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取知识文件'
  }
}

async function openArchive(name: string): Promise<void> {
  archiveOpen.value = name
  editing.value = false
  error.value = null
  try {
    html.value = (await api.knowledgeArchive(props.projectId, name)).html
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取归档文件'
  }
}

function startEdit(): void {
  draft.value = markdown.value
  editing.value = true
  error.value = null
  notice.value = null
}

async function saveEdit(): Promise<void> {
  saving.value = true
  error.value = null
  try {
    const result = await api.updateKnowledgeFile(props.projectId, selected.value, draft.value)
    markdown.value = result.markdown
    html.value = result.html
    editing.value = false
    notice.value = result.archived ? '内容超出 4KB,较旧章节已自动归档到 archive/。' : `已保存,当前 ${result.words} 词。`
    entries.value = await api.knowledge(props.projectId)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败'
  } finally { saving.value = false }
}

async function toggleInjected(entry: KnowledgeFile, injected: boolean): Promise<void> {
  try {
    await api.setKnowledgeInjected(props.projectId, entry, injected)
    entries.value = await api.knowledge(props.projectId)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '注入开关保存失败'
  }
}

async function loadPreview(): Promise<void> {
  previewLoading.value = true
  previewOpen.value = true
  try {
    contextPreview.value = await api.knowledgeContextPreview(props.projectId, props.cardId ?? null)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法生成注入预览'
  } finally { previewLoading.value = false }
}

onMounted(async () => {
  try {
    entries.value = await api.knowledge(props.projectId)
    archives.value = await api.knowledgeArchives(props.projectId)
    await openFile(selected.value)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取知识库'
  }
})
</script>

<template>
  <Dialog.Root :open="true" :modal="false" @open-change="event => { if (!event.open) emit('close') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Positioner class="knowledge-positioner" @click.self="emit('close')">
        <Dialog.Content class="knowledge-drawer">
          <header class="knowledge-header">
            <div class="knowledge-header-top">
              <div class="knowledge-title-wrap">
                <span class="knowledge-icon"><BookOpenText :size="18" /></span>
                <div class="knowledge-title-text">
                  <span class="knowledge-subtitle">PROJECT MEMORY</span>
                  <Dialog.Title class="knowledge-title">项目知识库</Dialog.Title>
                </div>
              </div>
              <Dialog.CloseTrigger class="icon-button" aria-label="关闭知识库" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
            </div>
            <p class="knowledge-purpose">
              项目知识库 = 项目长期记忆。注入顺序:Agent 契约 → <template v-for="(entry, index) in entries.filter(item => item.injected)" :key="entry.id">{{ index > 0 ? ' → ' : '' }}{{ entry.filePath }}</template> → 卡片上下文。共约 {{ injectedWords }} 词。
            </p>
          </header>
          <div class="knowledge-body" :class="{ editing }">
            <nav aria-label="知识文件">
              <button
                v-for="entry in entries"
                :key="entry.id"
                type="button"
                :class="{ active: archiveOpen === null && selected === entry.filePath }"
                @click="openFile(entry.filePath as KnowledgeFile)"
              >
                <FileText :size="14" />
                <span class="fi-main" :title="`${entry.filePath}${fileLabel(entry.filePath).desc === '' ? '' : ` · ${fileLabel(entry.filePath).desc}`}`">
                  <strong>{{ fileLabel(entry.filePath).name }}</strong>
                  <small v-if="fileLabel(entry.filePath).desc !== ''">{{ fileLabel(entry.filePath).desc }}</small>
                  <small v-else>{{ entry.filePath }}</small>
                </span>
                <small>{{ entry.wordCount }}</small>
                <label
                  v-if="entry.filePath !== 'INDEX.md'"
                  class="injected-switch"
                  :class="{ on: entry.injected }"
                  :title="entry.injected ? '已注入 Agent:点击停止注入' : '未注入:点击开启注入'"
                  @click.stop
                >
                  <input
                    type="checkbox"
                    :checked="entry.injected"
                    :aria-label="`注入 ${entry.filePath}`"
                    @change="toggleInjected(entry.filePath as KnowledgeFile, ($event.target as HTMLInputElement).checked)"
                  /><i />
                </label>
              </button>
              <p v-if="archives.length" class="archive-title"><Archive :size="13" /> 归档</p>
              <button
                v-for="name in archives"
                :key="name"
                type="button"
                class="archive-item"
                :class="{ active: archiveOpen === name }"
                @click="openArchive(name)"
              >
                <StickyNote :size="14" />
                <span>{{ name }}</span>
              </button>
            </nav>
            <article class="knowledge-document">
              <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
              <p v-if="notice" class="knowledge-notice">{{ notice }}</p>
              <template v-if="editing">
                <textarea v-model="draft" class="knowledge-editor" spellcheck="false" />
                <div class="knowledge-editor-actions">
                  <button class="button button-secondary" type="button" @click="editing = false">取消</button>
                  <button class="button button-primary" type="button" :disabled="saving" @click="saveEdit"><Save :size="15" /> {{ saving ? '保存中…' : '保存并重索引' }}</button>
                </div>
              </template>
              <template v-else-if="archiveOpen === null">
                <div class="knowledge-doc-actions">
                  <span class="knowledge-doc-hint">{{ selected }} · 直接编辑保存后立即生效并重索引</span>
                  <button class="composer-ghost" type="button" @click="startEdit"><Pencil :size="14" /> 编辑</button>
                </div>
                <div class="vp-doc" v-html="html" />
              </template>
              <template v-else>
                <p class="knowledge-doc-hint">归档文件:{{ archiveOpen }}(只读,由超限自动归档生成)</p>
                <div class="vp-doc" v-html="html" />
              </template>
            </article>
          </div>
          <footer class="knowledge-preview-bar">
            <button class="button button-secondary" type="button" :disabled="previewLoading" @click="loadPreview">
              <StickyNote :size="15" /> {{ previewLoading ? '生成中…' : (props.cardId ? '预览该卡片注入' : '预览注入包') }}
            </button>
            <button v-if="previewOpen" class="composer-ghost" type="button" @click="previewOpen = false; contextPreview = null">收起</button>
          </footer>
          <pre v-if="previewOpen && contextPreview !== null" class="knowledge-context-preview">{{ contextPreview }}</pre>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

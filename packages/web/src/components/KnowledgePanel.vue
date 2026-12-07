<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Archive, ArrowLeft, BookOpenText, Check, Copy, FileText, Pencil, Save, StickyNote, X } from '@lucide/vue'
import type { KnowledgeEntry, KnowledgeFile } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'
import { showToast } from '../toast.ts'

const props = defineProps<{ projectId: string; cardId?: string | null | undefined }>()
const emit = defineEmits<{ close: [] }>()
const entries = ref<readonly KnowledgeEntry[]>([])
const selected = ref<KnowledgeFile>('OVERVIEW.md')
const mobileView = ref<'list' | 'doc'>('list')
const markdown = ref('')
const html = ref('')
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
watch(error, value => { if (value) { showToast(value, 'error'); error.value = null } })
watch(notice, value => { if (value) { showToast(value, 'success'); notice.value = null } })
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
  'ARCHITECTURE.md': { name: '架构设计', desc: '系统与模块边界' },
  'PITFALLS.md': { name: '避坑记录', desc: '已知问题与规避方案' },
  'GLOSSARY.md': { name: '术语表', desc: '领域词汇定义' },
}
function fileLabel(filePath: string): { readonly name: string; readonly desc: string } {
  return FILE_LABELS[filePath] ?? { name: filePath, desc: '' }
}
const previewOpen = ref(false)
const previewExpanded = ref(false)
const previewLoading = ref(false)
const contextPreview = ref<string | null>(null)
const copiedPreview = ref(false)
const pendingInjected = ref<ReadonlySet<KnowledgeFile>>(new Set())

const injectedCount = computed(() => entries.value.filter(entry => entry.injected).length)

const injectedWords = computed(() => entries.value
  .filter(entry => entry.injected)
  .reduce((total, entry) => total + entry.wordCount, 0))

async function openFile(file: KnowledgeFile, enterDocView = true): Promise<void> {
  selected.value = file
  archiveOpen.value = null
  editing.value = false
  if (enterDocView) mobileView.value = 'doc'
  error.value = null
  notice.value = null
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
  mobileView.value = 'doc'
  error.value = null
  notice.value = null
  try {
    html.value = (await api.knowledgeArchive(props.projectId, name)).html
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取归档文件'
  }
}

function backToMobileList(): void {
  editing.value = false
  mobileView.value = 'list'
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
    if (result.archived) {
      archives.value = await api.knowledgeArchives(props.projectId)
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败'
  } finally { saving.value = false }
}

async function toggleInjected(entry: KnowledgeFile, injected: boolean): Promise<void> {
  if (pendingInjected.value.has(entry)) return
  const previous = entries.value
  pendingInjected.value = new Set([...pendingInjected.value, entry])
  error.value = null
  entries.value = entries.value.map(item =>
    item.filePath === entry ? { ...item, injected } : item,
  )
  try {
    await api.setKnowledgeInjected(props.projectId, entry, injected)
    entries.value = await api.knowledge(props.projectId)
  } catch (cause) {
    entries.value = previous
    error.value = cause instanceof Error ? cause.message : '注入开关保存失败'
  } finally {
    const next = new Set(pendingInjected.value)
    next.delete(entry)
    pendingInjected.value = next
  }
}

async function copyPreview(): Promise<void> {
  if (contextPreview.value === null) return
  try {
    await navigator.clipboard.writeText(contextPreview.value)
    copiedPreview.value = true
    setTimeout(() => { copiedPreview.value = false }, 1_800)
  } catch {
    error.value = '复制预览失败'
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

let pushedKnowledgeDoc = false

watch(mobileView, view => {
  if (view === 'doc' && typeof window !== 'undefined' && window.innerWidth <= 620 && !pushedKnowledgeDoc) {
    pushedKnowledgeDoc = true
    window.history.pushState({ ...(window.history.state ?? {}), zephyrKnowledgeDoc: true }, '')
  } else if (view === 'list') {
    pushedKnowledgeDoc = false
  }
})

function handleKnowledgePopState(): void {
  if (mobileView.value === 'doc') {
    pushedKnowledgeDoc = false
    backToMobileList()
  }
}

onMounted(async () => {
  window.addEventListener('popstate', handleKnowledgePopState)
  try {
    entries.value = await api.knowledge(props.projectId)
    archives.value = await api.knowledgeArchives(props.projectId)
    await openFile(selected.value, false)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取知识库'
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('popstate', handleKnowledgePopState)
})
</script>

<template>
  <Dialog.Root :open="true" :modal="false" @open-change="event => { if (!event.open) emit('close') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Positioner class="knowledge-positioner" @click.self="emit('close')">
        <Dialog.Content class="knowledge-drawer" :class="{ 'mobile-doc-active': mobileView === 'doc', 'mobile-editing': editing }">
          <header class="knowledge-header">
            <div class="knowledge-header-top">
              <div class="knowledge-title-wrap">
                <button
                  v-if="mobileView === 'doc'"
                  type="button"
                  class="icon-button knowledge-mobile-back"
                  aria-label="返回文件列表"
                  title="返回"
                  @click="backToMobileList"
                ><ArrowLeft :size="18" /></button>
                <span class="knowledge-icon"><BookOpenText :size="17" /></span>
                <div class="knowledge-title-text">
                  <span class="knowledge-subtitle">{{ mobileView === 'doc' ? (archiveOpen ?? selected) : '项目记忆与上下文' }}</span>
                  <Dialog.Title class="knowledge-title">
                    <span class="knowledge-title-desktop">项目知识库</span>
                    <span class="knowledge-title-mobile">{{ mobileView === 'doc' ? (archiveOpen ?? fileLabel(selected).name) : '项目知识库' }}</span>
                  </Dialog.Title>
                </div>
              </div>
              <div class="knowledge-header-actions">
                <template v-if="mobileView === 'doc'">
                  <template v-if="editing">
                    <button class="button button-secondary knowledge-mobile-doc-action" type="button" @click="editing = false">取消</button>
                    <button class="button button-primary knowledge-mobile-doc-action" type="button" :disabled="saving" @click="saveEdit">
                      <Save :size="13" /> {{ saving ? '保存中…' : '保存' }}
                    </button>
                  </template>
                  <button
                    v-else-if="archiveOpen === null"
                    class="button button-secondary knowledge-mobile-doc-action"
                    type="button"
                    @click="startEdit"
                  ><Pencil :size="13" /> 编辑</button>
                </template>
                <button class="button button-secondary knowledge-preview-trigger" type="button" :disabled="previewLoading" @click="loadPreview">
                  <StickyNote :size="14" /> {{ previewLoading ? '生成中…' : (props.cardId ? '查看该卡片注入' : '查看注入上下文') }}
                </button>
                <Dialog.CloseTrigger class="icon-button" aria-label="关闭知识库" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
              </div>
            </div>
            <div class="knowledge-purpose-bar">
              <span class="knowledge-purpose-label">注入顺序</span>
              <span class="knowledge-purpose-chain">
                系统与习惯
                <template v-for="entry in entries.filter(item => item.injected)" :key="entry.id"> → <code :title="entry.filePath">{{ fileLabel(entry.filePath).name }}</code></template>
                → 卡片上下文
              </span>
              <span class="knowledge-purpose-words">约 {{ injectedWords }} 词</span>
            </div>
            <div class="knowledge-mobile-summary">
              <span>已注入 {{ injectedCount }} 份 · 约 {{ injectedWords }} 词</span>
              <button type="button" class="knowledge-mobile-preview-link" :disabled="previewLoading" @click="loadPreview">
                {{ previewLoading ? '生成中…' : '预览注入' }}
              </button>
            </div>
          </header>
          <div class="knowledge-body" :class="{ editing }">
            <nav aria-label="知识文件">
              <div
                v-for="entry in entries"
                :key="entry.id"
                class="knowledge-file-row"
                :class="{ active: archiveOpen === null && selected === entry.filePath }"
              >
                <button
                  type="button"
                  class="knowledge-file-btn"
                  @click="openFile(entry.filePath as KnowledgeFile)"
                >
                  <FileText :size="14" />
                  <span class="fi-main" :title="`${entry.filePath}${fileLabel(entry.filePath).desc === '' ? '' : ` · ${fileLabel(entry.filePath).desc}`}`">
                    <strong>{{ fileLabel(entry.filePath).name }}</strong>
                    <small v-if="fileLabel(entry.filePath).desc !== ''">{{ fileLabel(entry.filePath).desc }}</small>
                    <small v-else>{{ entry.filePath }}</small>
                  </span>
                  <small>{{ entry.wordCount }}</small>
                </button>
                <label
                  v-if="entry.filePath !== 'INDEX.md'"
                  class="injected-switch"
                  :class="{ on: entry.injected, pending: pendingInjected.has(entry.filePath as KnowledgeFile) }"
                  :title="entry.injected ? '已注入 Agent:点击停止注入' : '未注入:点击开启注入'"
                >
                  <input
                    type="checkbox"
                    :checked="entry.injected"
                    :disabled="pendingInjected.has(entry.filePath as KnowledgeFile)"
                    :aria-label="`注入 ${entry.filePath}`"
                    @change="toggleInjected(entry.filePath as KnowledgeFile, ($event.target as HTMLInputElement).checked)"
                  /><i />
                </label>
              </div>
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
              <template v-if="editing">
                <div class="knowledge-doc-actions">
                  <span class="knowledge-doc-hint">正在编辑 · <strong>{{ fileLabel(selected).name }}</strong>（{{ selected }}）</span>
                  <div class="knowledge-editor-bar-actions">
                    <button class="button button-secondary" type="button" @click="editing = false">取消</button>
                    <button class="button button-primary" type="button" :disabled="saving" @click="saveEdit"><Save :size="14" /> {{ saving ? '保存中…' : '保存并重索引' }}</button>
                  </div>
                </div>
                <div class="knowledge-editor-wrap">
                  <textarea v-model="draft" class="knowledge-editor" spellcheck="false" placeholder="使用 Markdown 编写项目知识…" />
                </div>
              </template>
              <template v-else-if="archiveOpen === null">
                <div class="knowledge-doc-actions">
                  <span class="knowledge-doc-hint"><strong>{{ fileLabel(selected).name }}</strong>（{{ selected }}）· 编辑保存后立即生效并重索引</span>
                  <button class="composer-ghost" type="button" @click="startEdit"><Pencil :size="14" /> 编辑</button>
                </div>
                <div class="knowledge-doc-scroll">
                  <div class="vp-doc" v-html="html" />
                </div>
              </template>
              <template v-else>
                <div class="knowledge-doc-actions">
                  <span class="knowledge-doc-hint">归档文件：{{ archiveOpen }}（只读，由超限自动归档生成）</span>
                </div>
                <div class="knowledge-doc-scroll">
                  <div class="vp-doc" v-html="html" />
                </div>
              </template>
            </article>
          </div>
          <section v-if="previewOpen && contextPreview !== null" class="knowledge-preview-drawer" :class="{ expanded: previewExpanded }">
            <div class="knowledge-preview-bar">
              <span class="knowledge-preview-title">
                注入上下文预览
                <small class="knowledge-preview-meta">共 {{ contextPreview.length }} 字符</small>
              </span>
              <div class="knowledge-preview-actions">
                <button class="composer-ghost" type="button" @click="previewExpanded = !previewExpanded">
                  {{ previewExpanded ? '还原高度' : '展开预览' }}
                </button>
                <button class="composer-ghost" type="button" @click="copyPreview">
                  <Check v-if="copiedPreview" :size="13" />
                  <Copy v-else :size="13" />
                  {{ copiedPreview ? '已复制' : '复制' }}
                </button>
                <button class="composer-ghost" type="button" @click="previewOpen = false; previewExpanded = false; contextPreview = null">收起</button>
              </div>
            </div>
            <pre class="knowledge-context-preview">{{ contextPreview }}</pre>
          </section>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

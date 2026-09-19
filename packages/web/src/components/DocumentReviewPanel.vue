<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import {
  ArrowLeft,
  Check,
  FileSearch,
  FolderPlus,
  Maximize2,
  MessageSquareQuote,
  Minimize2,
  PanelRight,
  RefreshCw,
  Send,
  Trash2,
  X,
} from '@lucide/vue'
import type { DocumentAnnotation, DocumentFile, DocumentRoot, Project } from '@zephyr-kanban/core'
import { api, type DocumentReviewDetail, type RuntimeInfo } from '../api/client.ts'
import { adapterSelectOptions, permissionSelectOptions, preferredPermissionMode } from '../agent-options.ts'
import AppSelect from './AppSelect.vue'

const props = defineProps<{
  projects: readonly Project[]
  currentProjectId: string | null
  initialReviewId?: string | null
}>()
const emit = defineEmits<{ close: []; changed: [] }>()

const projectId = ref(props.currentProjectId ?? props.projects[0]?.id ?? '')
const roots = ref<readonly DocumentRoot[]>([])
const files = ref<readonly DocumentFile[]>([])
const review = ref<DocumentReviewDetail | null>(null)
const rendered = ref('')
const rootLabel = ref('')
const rootPath = ref('')
const selection = ref<{ startOffset: number; endOffset: number; quote: string; sourceText: string } | null>(null)
const selectionRange = ref<Range | null>(null)
const selectionPosition = ref({ left: 16, top: 16 })
const annotationComment = ref('')
const documentHost = ref<HTMLElement | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)
const runtime = ref<RuntimeInfo | null>(null)
const adapterType = ref('')
const permissionMode = ref('')
const viewMode = ref<'floating' | 'modal' | 'drawer'>('floating')
const rejecting = ref(false)
const rejectFeedback = ref('')

const activeProject = computed(() => props.projects.find(project => project.id === projectId.value) ?? null)
const openAnnotations = computed(() => review.value?.annotations.filter(item => item.status === 'open') ?? [])
const adapter = computed(() => runtime.value?.adapters.find(item => item.type === adapterType.value) ?? null)
const projectOptions = computed(() => props.projects.map(project => ({ value: project.id, label: project.name })))
const adapterOptions = computed(() => adapterSelectOptions(runtime.value))
const permissionOptions = computed(() => permissionSelectOptions(adapter.value))

watch(adapter, value => {
  if (value !== null && !value.permissionModes.includes(permissionMode.value)) {
    permissionMode.value = preferredPermissionMode(value, 'write')
  }
})

async function loadIndex(): Promise<void> {
  if (!projectId.value) return
  error.value = null
  try {
    const result = await api.documentIndex(projectId.value)
    roots.value = result.roots
    files.value = result.files
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取文档目录'
  }
}

async function loadReview(reviewId: string): Promise<void> {
  error.value = null
  try {
    review.value = await api.documentReview(reviewId)
    rendered.value = await api.renderMarkdown(review.value.markdown)
    selection.value = null
    selectionRange.value = null
    await nextTick()
    decorateAnnotations()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取文档审阅'
  }
}

async function startReview(file: DocumentFile): Promise<void> {
  busy.value = true
  try {
    review.value = await api.startDocumentReview(projectId.value, file.path)
    rendered.value = await api.renderMarkdown(review.value.markdown)
    selection.value = null
    selectionRange.value = null
    await nextTick()
    decorateAnnotations()
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法创建文档审阅'
  } finally { busy.value = false }
}

async function addRoot(): Promise<void> {
  if (!rootLabel.value.trim() || !rootPath.value.trim()) return
  busy.value = true
  try {
    await api.addDocumentRoot(projectId.value, rootLabel.value, rootPath.value)
    rootLabel.value = ''
    rootPath.value = ''
    await loadIndex()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '文档目录配置失败'
  } finally { busy.value = false }
}

async function removeRoot(rootId: string): Promise<void> {
  if (!window.confirm('移除此文档目录配置？文件本身不会被删除。')) return
  await api.removeDocumentRoot(projectId.value, rootId)
  await loadIndex()
}

function sourceElement(node: Node, selector: string): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  return element?.closest<HTMLElement>(selector) ?? null
}

function inlineBoundary(node: Node, offset: number, edge: 'start' | 'end'): number | null {
  const element = sourceElement(node, '[data-zk-inline-start][data-zk-inline-end]')
  if (element === null) return null
  const sourceStart = Number(element.dataset.zkInlineStart)
  const sourceEnd = Number(element.dataset.zkInlineEnd)
  if (!Number.isInteger(sourceStart) || !Number.isInteger(sourceEnd)) return null
  try {
    const range = document.createRange()
    range.selectNodeContents(element)
    range.setEnd(node, offset)
    const visibleOffset = range.toString().length
    return Math.min(sourceEnd, sourceStart + visibleOffset)
  } catch {
    return edge === 'start' ? sourceStart : sourceEnd
  }
}

function blockSelection(range: Range, quote: string): { startOffset: number; endOffset: number } | null {
  const block = sourceElement(range.commonAncestorContainer, '[data-zk-source-start][data-zk-source-end]')
  if (block === null || review.value === null) return null
  const blockStart = Number(block.dataset.zkSourceStart)
  const blockEnd = Number(block.dataset.zkSourceEnd)
  if (!Number.isInteger(blockStart) || !Number.isInteger(blockEnd)) return null
  const source = review.value.markdown.slice(blockStart, blockEnd)
  const first = source.indexOf(quote)
  if (first < 0 || source.indexOf(quote, first + 1) >= 0) return null
  return { startOffset: blockStart + first, endOffset: blockStart + first + quote.length }
}

function updateSelectionPosition(): void {
  const range = selectionRange.value
  const panel = document.querySelector<HTMLElement>('.document-review-panel')
  if (selection.value === null || range === null || panel === null) return
  const rect = range.getBoundingClientRect()
  const panelRect = panel.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  const maxLeft = Math.max(16, panelRect.width - 436)
  const maxTop = Math.max(16, panelRect.height - 230)
  selectionPosition.value = {
    left: Math.round(Math.min(maxLeft, Math.max(16, rect.left - panelRect.left))),
    top: Math.round(Math.min(maxTop, Math.max(16, rect.bottom - panelRect.top + 12))),
  }
}

function captureSelection(): void {
  if (review.value === null) return
  const browserSelection = window.getSelection()
  const quote = browserSelection?.toString() ?? ''
  if (quote.trim().length < 2 || browserSelection === null || browserSelection.rangeCount === 0) return
  const range = browserSelection.getRangeAt(0)
  if (documentHost.value === null || !documentHost.value.contains(range.commonAncestorContainer)) return
  const startOffset = inlineBoundary(range.startContainer, range.startOffset, 'start')
  const endOffset = inlineBoundary(range.endContainer, range.endOffset, 'end')
  const fallback = startOffset === null || endOffset === null ? blockSelection(range, quote) : null
  const resolvedStart = startOffset ?? fallback?.startOffset ?? null
  const resolvedEnd = endOffset ?? fallback?.endOffset ?? null
  if (resolvedStart === null || resolvedEnd === null || resolvedEnd <= resolvedStart) {
    error.value = '无法把该选区稳定映射到 Markdown 源码，请在同一正文段落内重新选择'
    return
  }
  selection.value = {
    startOffset: resolvedStart,
    endOffset: resolvedEnd,
    quote,
    sourceText: review.value.markdown.slice(resolvedStart, resolvedEnd),
  }
  selectionRange.value = range.cloneRange()
  updateSelectionPosition()
  error.value = null
  annotationComment.value = ''
  void nextTick(() => document.querySelector<HTMLTextAreaElement>('.selection-comment textarea')?.focus())
}

/**
 * 移动端/平板无法稳定划词：点按某个段落块即评论整块。
 * 渲染时 markdown-it 给每个块级 token 注入了源码锚点（data-zk-source-start/end），
 * 直接把块源码区间作为批注目标，不做选区猜测。桌面端真实划词不受影响（有选区时不触发）。
 */
function handleBlockTap(event: MouseEvent): void {
  if (review.value === null) return
  const browserSelection = window.getSelection()
  if (browserSelection !== null && !browserSelection.isCollapsed && (browserSelection.toString().trim().length >= 2)) return
  const target = event.target as Node
  const block = sourceElement(target, '[data-zk-source-start][data-zk-source-end]')
  if (block === null) return
  const blockStart = Number(block.dataset.zkSourceStart)
  const blockEnd = Number(block.dataset.zkSourceEnd)
  if (!Number.isInteger(blockStart) || !Number.isInteger(blockEnd) || blockEnd <= blockStart) return
  const sourceText = review.value.markdown.slice(blockStart, blockEnd)
  const quote = block.textContent?.trim() ?? ''
  if (quote.length < 2) return
  selection.value = { startOffset: blockStart, endOffset: blockEnd, quote, sourceText }
  const range = document.createRange()
  range.selectNodeContents(block)
  selectionRange.value = range
  updateSelectionPosition()
  annotationComment.value = ''
  error.value = null
  void nextTick(() => document.querySelector<HTMLTextAreaElement>('.selection-comment textarea')?.focus())
}

async function addAnnotation(): Promise<void> {
  if (review.value === null || selection.value === null || !annotationComment.value.trim()) return
  busy.value = true
  try {
    await api.addDocumentAnnotation(review.value.review.id, { ...selection.value, comment: annotationComment.value })
    await loadReview(review.value.review.id)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '批注保存失败'
  } finally { busy.value = false }
}

function decorateAnnotations(): void {
  const host = documentHost.value
  if (host === null || review.value === null) return
  for (const mark of host.querySelectorAll<HTMLElement>('[data-zk-annotation]')) {
    mark.removeAttribute('data-zk-annotation')
    mark.classList.remove('document-annotation-mark')
  }
  for (const annotation of review.value.annotations) {
    const exact = [...host.querySelectorAll<HTMLElement>('[data-zk-inline-start][data-zk-inline-end]')]
      .find(element => Number(element.dataset.zkInlineStart) <= annotation.startOffset
        && Number(element.dataset.zkInlineEnd) >= annotation.endOffset)
    if (exact !== undefined) {
      exact.dataset.zkAnnotation = annotation.id
      exact.classList.add('document-annotation-mark')
      continue
    }
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
    let node: Node | null = walker.nextNode()
    while (node !== null) {
      const value = node.nodeValue ?? ''
      const at = value.indexOf(annotation.quote)
      if (at >= 0) {
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + annotation.quote.length)
        const mark = document.createElement('mark')
        mark.dataset.zkAnnotation = annotation.id
        mark.className = 'document-annotation-mark'
        try { range.surroundContents(mark) } catch { /* Cross-node quotes remain listed in the annotation rail. */ }
        break
      }
      node = walker.nextNode()
    }
  }
}

function focusAnnotation(annotation: DocumentAnnotation): void {
  const target = documentHost.value?.querySelector<HTMLElement>(`[data-zk-annotation="${CSS.escape(annotation.id)}"]`)
  target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

async function toggleAnnotation(annotation: DocumentAnnotation): Promise<void> {
  if (review.value === null) return
  await api.resolveDocumentAnnotation(review.value.review.id, annotation.id, annotation.status === 'open')
  await loadReview(review.value.review.id)
}

async function notifyAgent(): Promise<void> {
  if (review.value === null) return
  busy.value = true
  try {
    await api.continueCard(review.value.review.cardId, {
      ...(adapterType.value ? { adapterType: adapterType.value } : {}),
      ...(permissionMode.value && permissionMode.value !== 'default' ? { permissionMode: permissionMode.value } : {}),
    })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法通知 Agent'
  } finally { busy.value = false }
}

async function refreshReview(): Promise<void> {
  if (review.value === null) return
  review.value = await api.refreshDocumentReview(review.value.review.id)
  rendered.value = await api.renderMarkdown(review.value.markdown)
  selection.value = null
  selectionRange.value = null
  await nextTick()
  decorateAnnotations()
}

async function rejectReview(): Promise<void> {
  if (review.value === null || !rejectFeedback.value.trim()) return
  busy.value = true
  error.value = null
  try {
    await api.reject(review.value.review.cardId, rejectFeedback.value.trim())
    rejecting.value = false
    rejectFeedback.value = ''
    review.value = null
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '驳回失败'
  } finally {
    busy.value = false
  }
}

async function approveReview(): Promise<void> {
  if (review.value === null) return
  busy.value = true
  try {
    await api.approve(review.value.review.cardId)
    review.value = null
    await loadIndex()
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '文档审阅无法通过'
  } finally { busy.value = false }
}

async function changeProject(): Promise<void> {
  review.value = null
  selection.value = null
  selectionRange.value = null
  await loadIndex()
}

onMounted(async () => {
  window.addEventListener('scroll', updateSelectionPosition, true)
  window.addEventListener('resize', updateSelectionPosition)
  await loadIndex()
  try {
    const runtimeInfo = await api.runtime()
    runtime.value = runtimeInfo
    adapterType.value = runtimeInfo.adapters.find(item => item.available && item.type === runtimeInfo.defaultAdapter)?.type
      ?? runtimeInfo.adapters.find(item => item.available)?.type
      ?? ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取 Agent 配置'
  }
  if (props.initialReviewId) await loadReview(props.initialReviewId)
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', updateSelectionPosition, true)
  window.removeEventListener('resize', updateSelectionPosition)
})
</script>

<template>
  <Dialog.Root open :modal="viewMode === 'modal'" @open-change="event => { if (!event.open) emit('close') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Backdrop v-if="viewMode === 'modal'" class="dialog-backdrop" />
      <Dialog.Positioner class="document-positioner" :data-mode="viewMode" @click.self="emit('close')">
        <Dialog.Content class="document-review-panel" :data-mode="viewMode">
          <header class="panel-header document-review-header">
            <div class="panel-title">
              <FileSearch :size="19" />
              <div><span class="eyebrow">DOCUMENT REVIEW</span><Dialog.Title>{{ review ? review.review.filePath.split('/').pop() : '文档审阅管理' }}</Dialog.Title></div>
            </div>
            <div class="document-header-actions">
              <button v-if="review" class="icon-button" type="button" title="返回文档列表" aria-label="返回文档列表" @click="review = null"><ArrowLeft :size="17" /></button>
              <button class="icon-button" type="button" :title="viewMode === 'modal' ? '还原小悬浮窗' : '放大为弹窗'" :aria-label="viewMode === 'modal' ? '还原小悬浮窗' : '放大文档审阅'" @click="viewMode = viewMode === 'modal' ? 'floating' : 'modal'">
                <Minimize2 v-if="viewMode === 'modal'" :size="17" />
                <Maximize2 v-else :size="17" />
              </button>
              <button class="icon-button" type="button" :title="viewMode === 'drawer' ? '还原小悬浮窗' : '固定到右侧'" :aria-label="viewMode === 'drawer' ? '还原小悬浮窗' : '将文档审阅固定到右侧'" @click="viewMode = viewMode === 'drawer' ? 'floating' : 'drawer'">
                <Minimize2 v-if="viewMode === 'drawer'" :size="17" />
                <PanelRight v-else :size="17" />
              </button>
              <Dialog.CloseTrigger class="icon-button" aria-label="关闭文档审阅" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
            </div>
          </header>

          <p v-if="error" class="inline-error document-error" role="alert">{{ error }}</p>

          <div v-if="!review" class="document-index-view">
            <aside class="document-config">
              <label>当前项目<AppSelect v-model="projectId" :options="projectOptions" aria-label="当前项目" @change="changeProject" /></label>
              <div class="section-heading"><h3>文档位置</h3><span>{{ roots.length }}</span></div>
              <ol class="document-root-list">
                <li v-for="root in roots" :key="root.id"><span><strong>{{ root.label }}</strong><small>{{ root.path }}</small></span><button type="button" title="移除目录" aria-label="移除目录" @click="removeRoot(root.id)"><Trash2 :size="14" /></button></li>
              </ol>
              <form class="document-root-form" @submit.prevent="addRoot">
                <input v-model="rootLabel" maxlength="80" placeholder="目录名称" />
                <input v-model="rootPath" placeholder="绝对路径，如 /workspace/docs" />
                <button class="button button-secondary" type="submit" :disabled="busy"><FolderPlus :size="15" /> 添加位置</button>
              </form>
            </aside>
            <main class="document-file-browser">
              <div class="section-heading"><h3>{{ activeProject?.name }} 文档</h3><button type="button" title="重新扫描" aria-label="重新扫描" @click="loadIndex"><RefreshCw :size="15" /></button></div>
              <ol v-if="files.length" class="document-file-list">
                <li v-for="file in files" :key="file.path">
                  <button type="button" :disabled="busy" @click="startReview(file)">
                    <FileSearch :size="17" /><span><strong>{{ file.relativePath }}</strong><small>{{ Math.ceil(file.size / 1024) }} KB · {{ file.reviewStatus ?? '未审阅' }}</small></span>
                  </button>
                </li>
              </ol>
              <p v-else class="empty-notifications">配置文档位置后，这里会列出其中的 Markdown 文件</p>
            </main>
          </div>

          <div v-else class="document-review-workspace">
            <main ref="documentHost" class="review-document" @mouseup="captureSelection" @click="handleBlockTap">
              <div class="review-file-bar"><code>{{ review.review.filePath }}</code><button type="button" title="重新读取文件" aria-label="重新读取文件" @click="refreshReview"><RefreshCw :size="15" /></button></div>
              <p class="review-tap-hint">点按段落即可评论；桌面端也可划词选择片段评论</p>
              <article class="vp-doc" v-html="rendered" />
            </main>
            <aside class="annotation-rail">
              <div class="section-heading"><h3>选区批注</h3><span>{{ openAnnotations.length }} open</span></div>
              <p class="annotation-hint">在左侧正文中选中文字即可添加修改意见。</p>
              <ol class="annotation-list">
                <li v-for="annotation in review.annotations" :key="annotation.id" :data-status="annotation.status">
                  <blockquote @click="focusAnnotation(annotation)">{{ annotation.quote }}</blockquote>
                  <p>{{ annotation.comment }}</p>
                  <button type="button" @click="toggleAnnotation(annotation)">{{ annotation.status === 'open' ? '标记已处理' : '重新打开' }}</button>
                </li>
              </ol>
              <div class="annotation-agent-options">
                <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="CLI Agent" /></label>
                <label>权限<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限" /></label>
              </div>
              <div class="annotation-actions">
                <button class="button button-secondary" type="button" :disabled="busy || openAnnotations.length === 0 || !adapter?.available" @click="notifyAgent"><Send :size="15" /> 通知 Agent 修改</button>
                <button class="button button-secondary review-reject-btn" type="button" :disabled="busy" @click="rejecting = !rejecting"><X :size="15" /> 驳回</button>
                <button class="button button-success" type="button" :disabled="busy || openAnnotations.length > 0" @click="approveReview"><Check :size="16" /> 审阅通过</button>
              </div>
              <div v-if="rejecting" class="review-reject-box">
                <textarea v-model="rejectFeedback" rows="2" maxlength="2000" placeholder="驳回原因（必填，会作为评论留给卡片）" />
                <button class="button button-danger" type="button" :disabled="busy || !rejectFeedback.trim()" @click="rejectReview">确认驳回</button>
              </div>
            </aside>
          </div>

            <section
              v-if="selection"
              class="selection-comment"
              :style="{ '--selection-x': `${selectionPosition.left}px`, '--selection-y': `${selectionPosition.top}px` }"
            >
            <header><MessageSquareQuote :size="16" /><strong>评论所选文字</strong><button type="button" aria-label="取消选区评论" @click="selection = null; selectionRange = null"><X :size="15" /></button></header>
            <blockquote>{{ selection.quote }}</blockquote>
            <textarea v-model="annotationComment" rows="3" maxlength="4000" placeholder="说明需要 Agent 修改的内容" />
            <button class="button button-primary" type="button" :disabled="busy || !annotationComment.trim()" @click="addAnnotation">保存批注</button>
          </section>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  FileSearch,
  FileText,
  FolderPlus,
  MessageSquareQuote,
  RefreshCw,
  Search,
  Send,
  Trash2,
  X,
} from '@lucide/vue'
import type { DocumentAnnotation, DocumentFile, DocumentRoot, Project } from '@zephyr-kanban/core'
import { api, type DocumentReviewDetail, type RuntimeInfo } from '../api/client.ts'
import { loadRuntime } from '../runtime-cache.ts'
import { showToast } from '../toast.ts'
import { useAgentSelection } from '../agent-selection.ts'
import AppSelect from './AppSelect.vue'
import DirectoryPickerDialog from './DirectoryPickerDialog.vue'

const props = defineProps<{
  projects: readonly Project[]
  defaultProjectId: string | null
  initialReviewId?: string | null
}>()
const emit = defineEmits<{ close: []; changed: [] }>()

const projectId = ref(props.defaultProjectId ?? props.projects[0]?.id ?? '')
const mobileLocationsOpen = ref(false)
const roots = ref<readonly DocumentRoot[]>([])
const files = ref<readonly DocumentFile[]>([])
const review = ref<DocumentReviewDetail | null>(null)
const rendered = ref('')
const rootLabel = ref('')
const rootPath = ref('')
const selection = ref<{ startOffset: number; endOffset: number; quote: string; sourceText: string } | null>(null)
const selectionRange = ref<Range | null>(null)
const selectionPosition = ref({ left: 16, top: 16 })
const selectionVisible = ref(true)
const selectionCommentEl = ref<HTMLElement | null>(null)
const headerEl = ref<HTMLElement | null>(null)
const annotationComment = ref('')
const documentHost = ref<HTMLElement | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
watch(error, value => { if (value) { showToast(value, 'error'); error.value = null } })
watch(notice, value => { if (value) { showToast(value, 'success'); notice.value = null } })
const fileSearchQuery = ref('')
const hideRoutineDocs = ref(true)
const previewFile = ref<DocumentFile | null>(null)
const runtime = ref<RuntimeInfo | null>(null)
const pickerOpen = ref(false)
const rejecting = ref(false)
const rejectFeedback = ref('')

const REVIEW_STATUS_LABEL: Readonly<Record<string, string>> = {
  reviewing: '审阅中',
  approved: '已通过',
  rejected: '已驳回',
}

function reviewStatusLabel(status: string | null | undefined): string {
  if (!status) return '未审阅'
  return REVIEW_STATUS_LABEL[status] ?? status
}

function splitRelativePath(relativePath: string): { name: string; dir: string } {
  const normalized = relativePath.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  if (index < 0) return { name: normalized, dir: '' }
  return { name: normalized.slice(index + 1), dir: normalized.slice(0, index) }
}

const activeProject = computed(() => props.projects.find(project => project.id === projectId.value) ?? null)
const { adapterType, permissionMode, adapter, adapterOptions, permissionOptions } = useAgentSelection(runtime, 'write')
const openAnnotations = computed(() => review.value?.annotations.filter(item => item.status === 'open') ?? [])
const projectOptions = computed(() => props.projects.map(project => ({ value: project.id, label: project.name })))
const ROUTINE_DOC_PATTERN = /(?:^|[\\/])(?:readme|todo|changelog|license|contributing)(?:\.[^\\/]+)?$|(?:handoff|backend-handoff|migration|交接|修复说明|排查说明|改动说明)/i

function isRoutineDoc(file: DocumentFile): boolean {
  // 正在审阅中的文档始终展示，不被过滤开关隐藏
  if (file.reviewStatus === 'reviewing') return false
  return ROUTINE_DOC_PATTERN.test(file.relativePath)
}

const hiddenRoutineCount = computed(() => files.value.filter(isRoutineDoc).length)

const filteredFiles = computed(() => {
  const query = fileSearchQuery.value.trim().toLowerCase()
  return files.value.filter(file => {
    if (hideRoutineDocs.value && query === '' && isRoutineDoc(file)) return false
    if (query === '') return true
    return file.relativePath.toLowerCase().includes(query) || file.path.toLowerCase().includes(query)
  })
})

async function loadIndex(): Promise<void> {
  if (!projectId.value) return
  error.value = null
  notice.value = null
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
  notice.value = null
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

async function openReadOnlyPreview(file: DocumentFile): Promise<void> {
  busy.value = true
  error.value = null
  notice.value = null
  try {
    const doc = await api.readDocument(projectId.value, file.path)
    previewFile.value = file
    review.value = null
    rendered.value = await api.renderMarkdown(doc.markdown)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取文档内容'
  } finally { busy.value = false }
}

/** 点击文档：审阅中的直接进入批注视图；未审阅或已通过的默认只读浏览，不自动创建待审阅卡。 */
async function openFile(file: DocumentFile): Promise<void> {
  if (file.reviewId !== null && file.reviewStatus === 'reviewing') {
    previewFile.value = null
    await loadReview(file.reviewId)
    return
  }
  await openReadOnlyPreview(file)
}

async function startReview(file: DocumentFile): Promise<void> {
  busy.value = true
  error.value = null
  notice.value = null
  try {
    review.value = await api.startDocumentReview(projectId.value, file.path)
    previewFile.value = null
    rendered.value = await api.renderMarkdown(review.value.markdown)
    selection.value = null
    selectionRange.value = null
    await nextTick()
    decorateAnnotations()
    emit('changed')
    notice.value = '已加入待审阅，可划词批注或审批'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法创建文档审阅'
  } finally { busy.value = false }
}

async function addRoot(): Promise<void> {
  if (!rootLabel.value.trim() || !rootPath.value.trim()) return
  busy.value = true
  error.value = null
  notice.value = null
  try {
    await api.addDocumentRoot(projectId.value, rootLabel.value, rootPath.value)
    rootLabel.value = ''
    rootPath.value = ''
    await loadIndex()
    notice.value = '已添加文档目录'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '文档目录配置失败'
  } finally { busy.value = false }
}

/** 「添加位置」唤出目录选择器；确认后把路径回传并沿用 addRoot 的提交链。 */
async function handleRootPathPicked(path: string): Promise<void> {
  rootPath.value = path
  if (!rootLabel.value.trim()) rootLabel.value = path.split(/[\\/]/).filter(Boolean).pop() ?? path
  await addRoot()
}

async function removeRoot(rootId: string): Promise<void> {
  if (!window.confirm('移除此文档目录配置？文件本身不会被删除。')) return
  busy.value = true
  error.value = null
  notice.value = null
  try {
    await api.removeDocumentRoot(projectId.value, rootId)
    await loadIndex()
    notice.value = '已移除文档目录配置'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '移除文档目录失败'
  } finally { busy.value = false }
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
  // 移动端选区批注框固定在视口底部，软键盘弹出导致视口缩放时绝不隐藏批注框。
  if (window.innerWidth <= 620) {
    selectionVisible.value = true
    return
  }
  const rect = range.getBoundingClientRect()
  const panelRect = panel.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  const host = documentHost.value
  if (host !== null) {
    const hostRect = host.getBoundingClientRect()
    if (rect.bottom < hostRect.top || rect.top > hostRect.bottom || rect.right < hostRect.left || rect.left > hostRect.right) {
      selectionVisible.value = false
      return
    }
  }
  selectionVisible.value = true
  const headerBottom = headerEl.value !== null
    ? Math.max(16, Math.round(headerEl.value.getBoundingClientRect().bottom - panelRect.top + 8))
    : 16
  const maxLeft = Math.max(16, panelRect.width - 436)
  const maxTop = Math.max(headerBottom, panelRect.height - 230)
  selectionPosition.value = {
    left: Math.round(Math.min(maxLeft, Math.max(16, rect.left - panelRect.left))),
    top: Math.round(Math.min(maxTop, Math.max(headerBottom, rect.bottom - panelRect.top + 12))),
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
  // 仅触屏/粗指针设备启用单击段落弹批注框，避免桌面端阅读时随手点击误弹窗抢焦点。
  const isCoarsePointer = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
  if (!isCoarsePointer) return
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
  for (const mark of host.querySelectorAll<HTMLElement>('[data-zk-annotations]')) {
    mark.removeAttribute('data-zk-annotations')
    mark.classList.remove('document-annotation-mark')
  }
  for (const annotation of review.value.annotations) {
    const exact = [...host.querySelectorAll<HTMLElement>('[data-zk-inline-start][data-zk-inline-end]')]
      .find(element => Number(element.dataset.zkInlineStart) <= annotation.startOffset
        && Number(element.dataset.zkInlineEnd) >= annotation.endOffset)
    if (exact !== undefined) {
      const existing = (exact.dataset.zkAnnotations ?? '').split(',').filter(Boolean)
      if (!existing.includes(annotation.id)) existing.push(annotation.id)
      exact.dataset.zkAnnotations = existing.join(',')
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
        mark.dataset.zkAnnotations = annotation.id
        mark.className = 'document-annotation-mark'
        try { range.surroundContents(mark) } catch { /* Cross-node quotes remain listed in the annotation rail. */ }
        break
      }
      node = walker.nextNode()
    }
  }
}

function focusAnnotation(annotation: DocumentAnnotation): void {
  const host = documentHost.value
  if (host === null) return
  const target = [...host.querySelectorAll<HTMLElement>('[data-zk-annotations]')]
    .find(element => (element.dataset.zkAnnotations ?? '').split(',').includes(annotation.id))
  target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

async function toggleAnnotation(annotation: DocumentAnnotation): Promise<void> {
  if (review.value === null) return
  busy.value = true
  error.value = null
  notice.value = null
  const resolving = annotation.status === 'open'
  try {
    await api.resolveDocumentAnnotation(review.value.review.id, annotation.id, resolving)
    await loadReview(review.value.review.id)
    notice.value = resolving ? '已标记批注为已处理' : '已重新打开批注'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '更新批注状态失败'
  } finally { busy.value = false }
}

async function notifyAgent(): Promise<void> {
  if (review.value === null) return
  busy.value = true
  error.value = null
  notice.value = null
  try {
    await api.continueCard(review.value.review.cardId, {
      ...(adapterType.value ? { adapterType: adapterType.value } : {}),
      ...(permissionMode.value && permissionMode.value !== 'default' ? { permissionMode: permissionMode.value } : {}),
    })
    notice.value = '已通知 Agent 按批注修改文档'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法通知 Agent'
  } finally { busy.value = false }
}

async function refreshReview(): Promise<void> {
  if (review.value === null) return
  busy.value = true
  error.value = null
  notice.value = null
  try {
    review.value = await api.refreshDocumentReview(review.value.review.id)
    rendered.value = await api.renderMarkdown(review.value.markdown)
    selection.value = null
    selectionRange.value = null
    await nextTick()
    decorateAnnotations()
    notice.value = '已重新读取最新文件内容'
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法重新读取文件'
  } finally { busy.value = false }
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

function backToList(): void {
  review.value = null
  previewFile.value = null
  selection.value = null
  selectionRange.value = null
  rejecting.value = false
  notice.value = null
  void loadIndex()
}

function handleOutsidePointerDown(event: PointerEvent): void {
  if (selection.value === null) return
  const target = event.target
  if (target instanceof Node && selectionCommentEl.value?.contains(target)) return
  selection.value = null
  selectionRange.value = null
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  if (pickerOpen.value) return
  if (document.querySelector('.app-select-list') !== null) return
  if (selection.value !== null) {
    event.preventDefault()
    selection.value = null
    selectionRange.value = null
    return
  }
  event.preventDefault()
  emit('close')
}

let pushedDocHistory = false

watch(() => Boolean(review.value || previewFile.value), inDetail => {
  if (inDetail && !pushedDocHistory) {
    pushedDocHistory = true
    window.history.pushState({ ...(window.history.state ?? {}), zephyrDocDetail: true }, '')
  } else if (!inDetail) {
    pushedDocHistory = false
  }
})

function handleDocPopState(event: PopStateEvent): void {
  if (review.value !== null || previewFile.value !== null) {
    event.stopImmediatePropagation()
    pushedDocHistory = false
    backToList()
  }
}

onMounted(async () => {
  window.addEventListener('popstate', handleDocPopState, true)
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('scroll', updateSelectionPosition, true)
  window.addEventListener('resize', updateSelectionPosition)
  document.addEventListener('pointerdown', handleOutsidePointerDown)
  await loadIndex()
  try {
    const runtimeInfo = await loadRuntime()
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
  window.removeEventListener('popstate', handleDocPopState, true)
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('scroll', updateSelectionPosition, true)
  window.removeEventListener('resize', updateSelectionPosition)
  document.removeEventListener('pointerdown', handleOutsidePointerDown)
})
</script>

<template>
  <Dialog.Root open :modal="false" :close-on-escape="false" @open-change="event => { if (!event.open) emit('close') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Positioner class="document-positioner" data-mode="drawer" @click.self="emit('close')">
        <Dialog.Content class="document-review-panel" data-mode="drawer">
          <header ref="headerEl" class="panel-header document-review-header">
            <div class="panel-title">
              <span class="document-header-icon"><FileSearch :size="18" /></span>
              <div>
                <span class="eyebrow">{{ previewFile ? '只读浏览' : review ? '文档审阅' : '文档管理' }}</span>
                <Dialog.Title>{{ review ? review.review.filePath.split(/[\\/]/).pop() : previewFile ? splitRelativePath(previewFile.relativePath).name : '文档审阅管理' }}</Dialog.Title>
              </div>
            </div>
            <div class="document-header-actions">
              <button v-if="review || previewFile" class="icon-button" type="button" title="返回文档列表" aria-label="返回文档列表" @click="backToList"><ArrowLeft :size="17" /></button>
              <Dialog.CloseTrigger class="icon-button" aria-label="关闭文档审阅" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
            </div>
          </header>

          <div v-if="!review && !previewFile" class="document-index-view">
            <aside class="document-config">
              <label>当前项目<AppSelect v-model="projectId" :options="projectOptions" aria-label="当前项目" @change="changeProject" /></label>
              <section class="document-location-group" :class="{ 'mobile-open': mobileLocationsOpen }">
                <div class="section-heading document-location-heading">
                  <h3>文档位置</h3>
                  <span class="document-count-badge">{{ roots.length }}</span>
                  <button
                    type="button"
                    class="document-location-toggle"
                    :aria-expanded="mobileLocationsOpen"
                    @click="mobileLocationsOpen = !mobileLocationsOpen"
                  >
                    <span>{{ mobileLocationsOpen ? '收起' : '管理' }}</span>
                    <ChevronDown :size="14" :class="{ open: mobileLocationsOpen }" />
                  </button>
                </div>
                <div class="document-location-body">
                  <ol class="document-root-list">
                    <li v-for="root in roots" :key="root.id"><span><strong>{{ root.label }}</strong><small>{{ root.path }}</small></span><button type="button" title="移除目录" aria-label="移除目录" @click="removeRoot(root.id)"><Trash2 :size="14" /></button></li>
                  </ol>
                  <form class="document-root-form" @submit.prevent="pickerOpen = true">
                    <input v-model="rootLabel" maxlength="80" placeholder="目录名称" />
                    <button class="button button-secondary" type="submit" :disabled="busy"><FolderPlus :size="15" /> 添加位置</button>
                  </form>
                </div>
              </section>
            </aside>
            <main class="document-file-browser">
              <div class="section-heading"><h3>{{ activeProject?.name }} 文档</h3><button type="button" title="重新扫描" aria-label="重新扫描" @click="loadIndex"><RefreshCw :size="16" /></button></div>
              <div v-if="files.length" class="document-browser-filters">
                <label class="document-file-search">
                  <Search :size="14" />
                  <input v-model="fileSearchQuery" type="search" placeholder="搜索文档路径或文件名…" aria-label="搜索文档" />
                </label>
                <label class="document-routine-toggle" title="自动隐藏 README、TODO、交接文档等无需进入审阅的常规文件">
                  <input v-model="hideRoutineDocs" type="checkbox" />
                  <span>隐藏常规/交接文档<small v-if="hiddenRoutineCount > 0">（已藏 {{ hiddenRoutineCount }}）</small></span>
                </label>
              </div>
              <ol v-if="filteredFiles.length" class="document-file-list">
                <li v-for="file in filteredFiles" :key="file.path">
                  <button type="button" :disabled="busy" @click="openFile(file)">
                    <span class="doc-file-icon"><FileText :size="16" /></span>
                    <span class="doc-file-info">
                      <strong :title="file.relativePath">{{ splitRelativePath(file.relativePath).name }}</strong>
                      <small v-if="splitRelativePath(file.relativePath).dir" class="doc-file-dir">{{ splitRelativePath(file.relativePath).dir }}</small>
                      <span class="doc-file-meta">
                        <span>{{ Math.ceil(file.size / 1024) }} KB</span>
                        <span class="doc-status-pill" :data-status="file.reviewStatus ?? 'idle'">{{ reviewStatusLabel(file.reviewStatus) }}</span>
                      </span>
                    </span>
                  </button>
                </li>
              </ol>
              <div v-else-if="files.length" class="document-empty-state">
                <span class="document-empty-icon"><Search :size="24" :stroke-width="1.5" /></span>
                <div>
                  <strong class="document-empty-title">未找到匹配的文档</strong>
                  <p class="document-empty-desc">尝试调整搜索关键词，或清空搜索框查看全部 {{ files.length }} 个文档</p>
                </div>
              </div>
              <div v-else class="document-empty-state">
                <span class="document-empty-icon"><FileText :size="24" :stroke-width="1.5" /></span>
                <div>
                  <strong class="document-empty-title">暂无文档数据</strong>
                  <p class="document-empty-desc">配置左侧的文档位置后，这里会列出其中的 Markdown 文件</p>
                </div>
              </div>
            </main>
          </div>

          <div v-else-if="previewFile" class="document-preview-workspace">
            <main class="review-document">
              <div class="review-file-bar">
                <div class="review-preview-meta">
                  <span class="doc-status-pill" data-status="idle">仅浏览 · 未加入审阅</span>
                  <code>{{ previewFile.relativePath }}</code>
                </div>
                <div class="review-preview-actions">
                  <button class="icon-button" type="button" title="重新读取文件" aria-label="重新读取文件" :disabled="busy" @click="openReadOnlyPreview(previewFile)"><RefreshCw :size="15" /></button>
                  <button class="button button-primary" type="button" :disabled="busy" @click="startReview(previewFile)">加入待审阅</button>
                </div>
              </div>
              <article class="vp-doc" v-html="rendered" />
            </main>
          </div>

          <div v-else-if="review" class="document-review-workspace">
            <main ref="documentHost" class="review-document" @mouseup="captureSelection" @click="handleBlockTap">
              <div class="review-file-bar"><code>{{ review.review.filePath }}</code><button type="button" title="重新读取文件" aria-label="重新读取文件" @click="refreshReview"><RefreshCw :size="15" /></button></div>
              <p class="review-tap-hint">点按段落即可评论；桌面端也可划词选择片段评论</p>
              <article class="vp-doc" v-html="rendered" />
            </main>
            <aside class="annotation-rail">
              <div class="annotation-rail-head">
                <div class="section-heading"><h3>选区批注</h3><span class="annotation-count">{{ openAnnotations.length }} 条未解决</span></div>
              </div>
              <div class="annotation-rail-body">
                <ol v-if="review.annotations.length" class="annotation-list">
                  <li v-for="annotation in review.annotations" :key="annotation.id" :data-status="annotation.status">
                    <blockquote @click="focusAnnotation(annotation)">{{ annotation.quote }}</blockquote>
                    <p>{{ annotation.comment }}</p>
                    <button type="button" @click="toggleAnnotation(annotation)">{{ annotation.status === 'open' ? '标记已处理' : '重新打开' }}</button>
                  </li>
                </ol>
                <div v-else class="annotation-empty">
                  <MessageSquareQuote :size="20" />
                  <p>在左侧正文中划词选中文字，即可添加精准修改意见。</p>
                </div>
              </div>
              <div class="annotation-rail-footer">
                <div class="annotation-agent-options">
                  <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="CLI Agent" /></label>
                  <label>权限<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限" /></label>
                </div>
                <div class="annotation-actions">
                  <button class="button button-secondary" type="button" :disabled="busy || openAnnotations.length === 0 || !adapter?.available" @click="notifyAgent"><Send :size="14" /> 通知 Agent 修改</button>
                  <div class="annotation-decision-row">
                    <button class="button button-secondary review-reject-btn" type="button" :disabled="busy" @click="rejecting = !rejecting"><X :size="14" /> 驳回</button>
                    <button class="button button-success" type="button" :disabled="busy || openAnnotations.length > 0" @click="approveReview"><Check :size="15" /> 审阅通过</button>
                  </div>
                </div>
                <div v-if="rejecting" class="review-reject-box">
                  <textarea v-model="rejectFeedback" rows="2" maxlength="2000" placeholder="驳回原因（必填，会作为评论留给卡片）" />
                  <button class="button button-danger" type="button" :disabled="busy || !rejectFeedback.trim()" @click="rejectReview">确认驳回</button>
                </div>
              </div>
            </aside>
          </div>

            <section
              v-if="selection && selectionVisible"
              ref="selectionCommentEl"
              class="selection-comment"
              :style="{ '--selection-x': `${selectionPosition.left}px`, '--selection-y': `${selectionPosition.top}px` }"
            >
            <header><MessageSquareQuote :size="16" /><strong>评论所选文字</strong><button class="icon-button" type="button" aria-label="取消选区评论" title="关闭" @click="selection = null; selectionRange = null"><X :size="15" /></button></header>
            <blockquote>{{ selection.quote }}</blockquote>
            <textarea
              v-model="annotationComment"
              rows="3"
              maxlength="4000"
              placeholder="说明需要 Agent 修改的内容（Ctrl/Cmd + Enter 提交）"
              @keydown.ctrl.enter.prevent="addAnnotation"
              @keydown.meta.enter.prevent="addAnnotation"
            />
            <button class="button button-primary" type="button" :disabled="busy || !annotationComment.trim()" @click="addAnnotation">保存批注</button>
          </section>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>

  <!-- 目录选择器与审阅抽屉平级：各自 Teleport 到 body，选择器不是抽屉内容的一部分。 -->
  <DirectoryPickerDialog
    v-model:open="pickerOpen"
    title="选择文档目录"
    eyebrow="DOCUMENT LOCATION"
    confirm-label="添加位置"
    :initial-path="activeProject?.path"
    @confirm="handleRootPathPicked"
  />
</template>

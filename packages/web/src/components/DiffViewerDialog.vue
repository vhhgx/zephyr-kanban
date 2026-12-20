<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { ChevronDown, Columns2, FileCode2, GitBranch, RefreshCw, Rows2, X } from '@lucide/vue'
import type { GitDiffFilePatch, GitDiffScope, GitDiffSummary } from '@zephyr-kanban/core'
import { api } from '../api/client.ts'

const props = defineProps<{
  title: string
  cardId?: string
  groupId?: string
  projectId?: string
  repoId?: string | undefined
  initialScope?: GitDiffScope
  initialFile?: string | null
}>()
const emit = defineEmits<{ close: [] }>()

const DRAWER_WIDTH_KEY = 'zephyr.diff-drawer-width'
const VIEW_MODE_KEY = 'zephyr.diff-view-mode'

function initialWidth(): number {
  if (typeof window === 'undefined') return 960
  const saved = Number(localStorage.getItem(DRAWER_WIDTH_KEY))
  if (Number.isFinite(saved) && saved >= 480) return Math.min(saved, Math.round(window.innerWidth * 0.96))
  return Math.min(1040, Math.round(window.innerWidth * 0.84))
}

const drawerWidth = ref(initialWidth())
const resizing = ref(false)
const isNarrowViewport = ref(typeof window !== 'undefined' && window.innerWidth <= 720)
const mobileFilesOpen = ref(false)
const viewMode = ref<'split' | 'unified'>((() => {
  if (typeof localStorage === 'undefined') return 'split'
  return localStorage.getItem(VIEW_MODE_KEY) === 'unified' ? 'unified' : 'split'
})())
const effectiveViewMode = computed<'split' | 'unified'>(() => (isNarrowViewport.value ? 'unified' : viewMode.value))

function onViewportResize(): void {
  isNarrowViewport.value = window.innerWidth <= 720
}

watch(viewMode, mode => {
  try { localStorage.setItem(VIEW_MODE_KEY, mode) } catch { /* ignore */ }
})

function startResize(event: PointerEvent): void {
  const handle = event.currentTarget as HTMLElement | null
  if (handle === null) return
  resizing.value = true
  const startX = event.clientX
  const startWidth = drawerWidth.value
  const onMove = (moveEvent: PointerEvent): void => {
    const dx = startX - moveEvent.clientX
    const maxW = Math.max(520, Math.round(window.innerWidth * 0.96))
    drawerWidth.value = Math.max(480, Math.min(maxW, Math.round(startWidth + dx)))
  }
  const onEnd = (): void => {
    resizing.value = false
    handle.removeEventListener('pointermove', onMove)
    handle.removeEventListener('pointerup', onEnd)
    handle.removeEventListener('pointercancel', onEnd)
    try { localStorage.setItem(DRAWER_WIDTH_KEY, String(drawerWidth.value)) } catch { /* ignore */ }
  }
  handle.setPointerCapture(event.pointerId)
  handle.addEventListener('pointermove', onMove)
  handle.addEventListener('pointerup', onEnd)
  handle.addEventListener('pointercancel', onEnd)
}

const isCardMode = computed(() => Boolean(props.cardId))
const scope = ref<GitDiffScope>(props.initialScope ?? (props.cardId ? 'run' : 'working'))
const hasRunScope = ref(true)
const loading = ref(false)
const fileLoading = ref(false)
const error = ref<string | null>(null)
const cwd = ref('')
const summary = ref<GitDiffSummary | null>(null)
const selectedPath = ref<string | null>(null)
const patchCache = ref<Record<string, GitDiffFilePatch>>({})

const activePatch = computed(() => (selectedPath.value === null ? null : patchCache.value[selectedPath.value] ?? null))

interface DiffLine {
  readonly kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx'
  readonly oldNum: string
  readonly newNum: string
  readonly text: string
}

interface SplitRow {
  readonly kind: 'hunk' | 'meta' | 'pair'
  readonly headerText?: string
  readonly leftNum?: string
  readonly leftText?: string
  readonly leftKind?: 'del' | 'ctx' | 'empty'
  readonly rightNum?: string
  readonly rightText?: string
  readonly rightKind?: 'add' | 'ctx' | 'empty'
}

const parsedLines = computed<readonly DiffLine[]>(() => {
  const patch = activePatch.value?.patch ?? ''
  if (patch === '') return []
  const result: DiffLine[] = []
  let oldLine = 0
  let newLine = 0
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('new file') || line.startsWith('deleted file')) {
      result.push({ kind: 'meta', oldNum: '', newNum: '', text: line })
      continue
    }
    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line)
    if (hunkMatch !== null) {
      oldLine = Number.parseInt(hunkMatch[1]!, 10)
      newLine = Number.parseInt(hunkMatch[2]!, 10)
      result.push({ kind: 'hunk', oldNum: '…', newNum: '…', text: line })
      continue
    }
    if (line.startsWith('+')) {
      result.push({ kind: 'add', oldNum: '', newNum: String(newLine++), text: line })
    } else if (line.startsWith('-')) {
      result.push({ kind: 'del', oldNum: String(oldLine++), newNum: '', text: line })
    } else {
      result.push({ kind: 'ctx', oldNum: oldLine > 0 ? String(oldLine++) : '', newNum: newLine > 0 ? String(newLine++) : '', text: line })
    }
  }
  return result
})

/** 将连续 del / add 行配对为左右并排行，便于逐行对照代码改动。 */
const splitRows = computed<readonly SplitRow[]>(() => {
  const rows: SplitRow[] = []
  const lines = parsedLines.value
  let i = 0
  while (i < lines.length) {
    const cur = lines[i]!
    if (cur.kind === 'meta' || cur.kind === 'hunk') {
      rows.push({ kind: cur.kind, headerText: cur.text })
      i += 1
      continue
    }
    if (cur.kind === 'ctx') {
      const stripped = cur.text.startsWith(' ') ? cur.text.slice(1) : cur.text
      rows.push({
        kind: 'pair',
        leftNum: cur.oldNum,
        leftText: stripped,
        leftKind: 'ctx',
        rightNum: cur.newNum,
        rightText: stripped,
        rightKind: 'ctx',
      })
      i += 1
      continue
    }
    const dels: DiffLine[] = []
    const adds: DiffLine[] = []
    while (i < lines.length && lines[i]!.kind === 'del') {
      dels.push(lines[i]!)
      i += 1
    }
    while (i < lines.length && lines[i]!.kind === 'add') {
      adds.push(lines[i]!)
      i += 1
    }
    const count = Math.max(dels.length, adds.length)
    for (let k = 0; k < count; k += 1) {
      const d = dels[k]
      const a = adds[k]
      rows.push({
        kind: 'pair',
        leftNum: d?.oldNum ?? '',
        leftText: d ? d.text.slice(1) : '',
        leftKind: d ? 'del' : 'empty',
        rightNum: a?.newNum ?? '',
        rightText: a ? a.text.slice(1) : '',
        rightKind: a ? 'add' : 'empty',
      })
    }
  }
  return rows
})

async function fetchDiffSummary(): Promise<void> {
  loading.value = true
  error.value = null
  patchCache.value = {}
  try {
    const res = props.cardId
      ? await api.cardGitDiffSummary(props.cardId, {
          scope: scope.value,
          ...(props.groupId ? { groupId: props.groupId } : {}),
        })
      : props.projectId
        ? await api.projectGitDiffSummary(props.projectId, { repoId: props.repoId, scope: scope.value === 'run' ? 'working' : scope.value })
        : null
    if (res === null) return
    cwd.value = res.cwd
    if ('hasRunScope' in res && typeof res.hasRunScope === 'boolean') hasRunScope.value = res.hasRunScope
    // 后端在无单次指纹记录时会自动回退到 working，前端同步高亮「工作区全部」但不触发二次请求。
    if (scope.value === 'run' && res.summary.scope === 'working') {
      suppressScopeWatch = true
      scope.value = 'working'
      queueMicrotask(() => { suppressScopeWatch = false })
    }
    summary.value = res.summary
    const preferred = props.initialFile && res.summary.files.some(f => f.path === props.initialFile)
      ? props.initialFile
      : null
    const first = preferred ?? res.summary.files[0]?.path ?? null
    selectedPath.value = first
    if (first !== null) await selectFile(first)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '读取 Diff 失败'
  } finally {
    loading.value = false
  }
}

async function selectFile(path: string): Promise<void> {
  selectedPath.value = path
  mobileFilesOpen.value = false
  if (patchCache.value[path] !== undefined) return
  fileLoading.value = true
  try {
    const file = props.cardId
      ? await api.cardGitDiffFile(props.cardId, path, { scope: scope.value })
      : props.projectId
        ? await api.projectGitDiffFile(props.projectId, path, { repoId: props.repoId, scope: scope.value === 'run' ? 'working' : scope.value })
        : null
    if (file !== null) {
      patchCache.value = { ...patchCache.value, [path]: file }
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '读取文件 Diff 失败'
  } finally {
    fileLoading.value = false
  }
}

let suppressScopeWatch = false
watch(scope, () => {
  if (suppressScopeWatch) return
  void fetchDiffSummary()
})
onMounted(() => {
  window.addEventListener('resize', onViewportResize)
  void fetchDiffSummary()
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onViewportResize)
})
</script>

<template>
  <Dialog.Root
    open
    :close-on-interact-outside="false"
    @open-change="e => { if (!e.open) emit('close') }"
  >
    <Teleport to="body">
      <Dialog.Backdrop class="diff-drawer-backdrop" @click="emit('close')" />
      <Dialog.Positioner class="diff-drawer-positioner">
        <Dialog.Content
          class="diff-drawer"
          :class="{ 'is-resizing': resizing }"
          :style="{ width: `${drawerWidth}px` }"
          @pointerdown.stop
        >
          <div
            class="diff-resize-handle"
            title="拖拽调整抽屉宽度"
            aria-label="拖拽调整抽屉宽度"
            @pointerdown.prevent="startResize"
          />

          <header class="diff-header">
            <div class="diff-header-main">
              <Dialog.Title class="diff-title"><FileCode2 :size="16" /> {{ title }}</Dialog.Title>
              <span v-if="summary?.branch" class="diff-branch-chip"><GitBranch :size="12" /> {{ summary.branch }}</span>
              <span v-if="summary && summary.files.length > 0" class="diff-totals">
                {{ summary.files.length }} 个文件
                <em class="diff-stat-add">+{{ summary.totalAdditions }}</em>
                <em class="diff-stat-del">-{{ summary.totalDeletions }}</em>
              </span>
            </div>
            <div class="diff-header-controls">
              <div class="diff-segmented" role="group" aria-label="Diff 范围">
                <button v-if="isCardMode" type="button" :class="{ active: scope === 'run' }" @click="scope = 'run'">本次改动</button>
                <button type="button" :class="{ active: scope === 'working' }" @click="scope = 'working'">工作区全部</button>
                <button type="button" :class="{ active: scope === 'branch' }" :disabled="!summary?.base" @click="scope = 'branch'">
                  相对 {{ summary?.base ?? '基线' }}
                </button>
              </div>
              <div class="diff-segmented diff-view-toggle" role="group" aria-label="视图模式">
                <button type="button" :class="{ active: viewMode === 'split' }" title="左右并排对比" @click="viewMode = 'split'">
                  <Columns2 :size="13" /> 并排
                </button>
                <button type="button" :class="{ active: viewMode === 'unified' }" title="上下统一视图" @click="viewMode = 'unified'">
                  <Rows2 :size="13" /> 上下
                </button>
              </div>
            </div>
            <div class="diff-header-actions">
              <button type="button" class="icon-button diff-icon-btn" title="刷新" aria-label="刷新" :disabled="loading" @click="fetchDiffSummary">
                <RefreshCw :size="15" :class="{ spin: loading }" />
              </button>
              <Dialog.CloseTrigger as-child>
                <button type="button" class="icon-button diff-icon-btn" aria-label="关闭"><X :size="16" /></button>
              </Dialog.CloseTrigger>
            </div>
          </header>

          <div class="diff-body">
            <div v-if="error" class="diff-empty diff-error">{{ error }}</div>
            <div v-else-if="loading && summary === null" class="diff-empty">正在读取变更…</div>
            <div v-else-if="summary && !summary.isRepo" class="diff-empty">当前目录不是 Git 仓库，无法查看 Diff。</div>
            <div v-else-if="summary && summary.files.length === 0" class="diff-empty">
              <template v-if="scope === 'run'">
                <p class="diff-empty-text">
                  {{ hasRunScope ? '本次执行未产生新的文件改动（或改动已被提交/清理）。' : '该卡片尚无本次执行的改动记录（历史执行未记录文件指纹）。' }}
                </p>
                <button type="button" class="button button-secondary" @click="scope = 'working'">切换到「工作区全部」查看</button>
              </template>
              <template v-else>
                {{ scope === 'working' ? '工作区干净，当前没有未提交改动。' : `当前分支相对 ${summary.base ?? '基线'} 没有新增提交改动。` }}
              </template>
            </div>
            <div v-else-if="summary" class="diff-split" :class="{ 'mobile-files-open': mobileFilesOpen }">
              <button
                type="button"
                class="diff-mobile-file-toggle"
                :aria-expanded="mobileFilesOpen"
                @click="mobileFilesOpen = !mobileFilesOpen"
              >
                <span class="diff-mobile-file-name">{{ selectedPath ?? '选择改动文件' }}</span>
                <span class="diff-mobile-file-meta">
                  <span>{{ summary.files.length }} 个文件</span>
                  <ChevronDown :size="14" class="diff-mobile-chevron" :class="{ open: mobileFilesOpen }" />
                </span>
              </button>
              <aside class="diff-sidebar">
                <ul class="diff-file-list">
                  <li v-for="file in summary.files" :key="file.path">
                    <button
                      type="button"
                      class="diff-file-item"
                      :class="{ active: selectedPath === file.path }"
                      :title="file.path"
                      @click="selectFile(file.path)"
                    >
                      <span class="diff-status-badge" :data-status="file.status">{{ file.status }}</span>
                      <span class="diff-file-name">{{ file.path }}</span>
                      <span v-if="!file.binary" class="diff-file-stats">
                        <em v-if="file.additions > 0" class="diff-stat-add">+{{ file.additions }}</em>
                        <em v-if="file.deletions > 0" class="diff-stat-del">-{{ file.deletions }}</em>
                      </span>
                      <span v-else class="diff-file-stats">BIN</span>
                    </button>
                  </li>
                </ul>
              </aside>
              <section class="diff-viewer">
                <div v-if="selectedPath" class="diff-viewer-bar">
                  <code>{{ selectedPath }}</code>
                  <span v-if="activePatch?.truncated" class="diff-truncated-tag">已截断（超过 200KB）</span>
                </div>
                <div v-if="fileLoading && !activePatch" class="diff-empty">正在加载文件变更…</div>
                <div v-else-if="activePatch?.binary" class="diff-empty">二进制文件，暂不展示文本差异。</div>
                <div v-else-if="parsedLines.length === 0" class="diff-empty">该文件无文本行差异。</div>

                <!-- 左右并排模式 -->
                <div v-else-if="effectiveViewMode === 'split'" class="diff-code-table is-split" role="region" aria-label="代码并排差异">
                  <template v-for="(row, index) in splitRows" :key="index">
                    <div v-if="row.kind === 'hunk' || row.kind === 'meta'" class="diff-split-header" :data-kind="row.kind">
                      {{ row.headerText }}
                    </div>
                    <div v-else class="diff-split-row">
                      <div class="diff-split-cell" :data-kind="row.leftKind">
                        <span class="diff-ln">{{ row.leftNum }}</span>
                        <span class="diff-text">{{ row.leftText }}</span>
                      </div>
                      <div class="diff-split-cell" :data-kind="row.rightKind">
                        <span class="diff-ln">{{ row.rightNum }}</span>
                        <span class="diff-text">{{ row.rightText }}</span>
                      </div>
                    </div>
                  </template>
                </div>

                <!-- 上下统一模式 -->
                <div v-else class="diff-code-table" role="region" aria-label="代码统一差异">
                  <div
                    v-for="(line, index) in parsedLines"
                    :key="index"
                    class="diff-line"
                    :data-kind="line.kind"
                  >
                    <span class="diff-ln">{{ line.oldNum }}</span>
                    <span class="diff-ln">{{ line.newNum }}</span>
                    <span class="diff-text">{{ line.text }}</span>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

<style scoped>
.diff-drawer-backdrop {
  position: fixed;
  z-index: calc(var(--z-dialog) + 4);
  inset: 0;
  background: rgb(15 23 42 / 28%);
  pointer-events: auto;
}
.diff-drawer-positioner {
  position: fixed;
  z-index: calc(var(--z-dialog) + 5);
  inset: 0;
  display: flex;
  justify-content: flex-end;
  pointer-events: none;
}
.diff-drawer {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100dvh;
  max-width: 96vw;
  min-width: 480px;
  overflow: hidden;
  border-left: 1px solid rgb(15 23 42 / 12%);
  background: #ffffff;
  box-shadow: -16px 0 48px -8px rgb(15 23 42 / 20%), -4px 0 14px -2px rgb(15 23 42 / 8%);
  pointer-events: auto;
  animation: diff-drawer-in 180ms cubic-bezier(.16, 1, .3, 1);
}
.diff-drawer.is-resizing {
  user-select: none;
}
@keyframes diff-drawer-in {
  from { transform: translateX(28px); opacity: .85; }
  to { transform: translateX(0); opacity: 1; }
}

.diff-resize-handle {
  position: absolute;
  z-index: 10;
  top: 0;
  bottom: 0;
  left: -3px;
  width: 8px;
  cursor: col-resize;
}
.diff-resize-handle::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 3px;
  width: 3px;
  height: 36px;
  border-radius: 999px;
  background: rgb(15 23 42 / 14%);
  transform: translateY(-50%);
  opacity: 0;
  transition: opacity 150ms ease, background 150ms ease;
}
.diff-resize-handle:hover::after,
.diff-drawer.is-resizing .diff-resize-handle::after {
  opacity: 1;
  background: var(--accent);
}

.diff-header {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid rgb(15 23 42 / 8%);
  background: #fafbfc;
}
.diff-header-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.diff-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  max-width: 100%;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
}
.diff-title svg {
  flex: none;
}
.diff-branch-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid rgb(15 23 42 / 8%);
  border-radius: 6px;
  background: #ffffff;
  color: var(--ink-muted);
  font: 500 11.5px/1 var(--font-mono);
}
.diff-totals {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-muted);
}
.diff-stat-add { color: #15803d; font-style: normal; font-family: var(--font-mono); font-weight: 600; }
.diff-stat-del { color: #be123c; font-style: normal; font-family: var(--font-mono); font-weight: 600; }
.diff-header-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  margin-left: auto;
}
.diff-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.diff-mobile-file-toggle {
  display: none;
}
.diff-segmented {
  display: inline-flex;
  padding: 2px;
  border: 1px solid rgb(15 23 42 / 10%);
  border-radius: 8px;
  background: #f1f3f5;
  gap: 2px;
}
.diff-segmented button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.diff-segmented button.active {
  background: #ffffff;
  color: var(--ink);
  box-shadow: 0 1px 2px rgb(15 23 42 / 8%);
}
.diff-segmented button:disabled { opacity: .45; cursor: not-allowed; }
.diff-icon-btn { width: 30px; height: 30px; }

.diff-body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}
.diff-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 32px;
  color: var(--ink-muted);
  font-size: 13px;
  text-align: center;
}
.diff-empty-text { margin: 0; max-width: 420px; line-height: 1.6; }
.diff-error { color: var(--danger); }

.diff-split {
  display: grid;
  grid-template-columns: 250px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.diff-sidebar {
  border-right: 1px solid rgb(15 23 42 / 8%);
  background: #fafbfc;
  overflow-y: auto;
  padding: 8px;
}
.diff-file-list {
  display: grid;
  gap: 3px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.diff-file-item {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 7px;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--ink);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.diff-file-item:hover { background: rgb(15 23 42 / 4%); }
.diff-file-item.active {
  border-color: rgba(var(--rgb-fea), .35);
  background: #ffffff;
  box-shadow: 0 1px 3px rgb(15 23 42 / 5%);
}
.diff-status-badge {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  font: 700 10.5px/1 var(--font-mono);
}
.diff-status-badge[data-status='M'] { background: rgba(var(--rgb-mem), .16); color: #b45309; }
.diff-status-badge[data-status='A'],
.diff-status-badge[data-status='?'] { background: rgba(var(--rgb-fea), .16); color: #15803d; }
.diff-status-badge[data-status='D'] { background: rgba(var(--rgb-bug), .14); color: #be123c; }
.diff-status-badge[data-status='R'] { background: rgba(var(--rgb-req), .14); color: #2563eb; }
.diff-file-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 11.5px;
}
.diff-file-stats {
  flex: none;
  display: inline-flex;
  gap: 4px;
  font-size: 11px;
  font-family: var(--font-mono);
  color: var(--ink-ter);
}

.diff-viewer {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.diff-viewer-bar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  padding: 8px 14px;
  border-bottom: 1px solid rgb(15 23 42 / 6%);
  background: #ffffff;
  font: 500 12px/1.4 var(--font-mono);
  color: var(--ink-muted);
}
.diff-viewer-bar code {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  color: var(--ink);
}
.diff-truncated-tag {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(var(--rgb-mem), .14);
  color: #b45309;
  font-size: 11px;
  font-family: var(--font-sans);
}
.diff-code-table {
  flex: 1;
  overflow: auto;
  font: 12px/1.6 var(--font-mono);
  background: #ffffff;
}

/* 上下统一模式 */
.diff-line {
  display: grid;
  grid-template-columns: 44px 44px minmax(0, 1fr);
  min-width: max-content;
}
.diff-line[data-kind='add'] { background: #ecfdf3; color: #14532d; }
.diff-line[data-kind='del'] { background: #fff1f2; color: #881337; }
.diff-line[data-kind='hunk'] { background: #f0f7ff; color: #1d4ed8; font-weight: 500; }
.diff-line[data-kind='meta'] { background: #f8f9fb; color: var(--ink-ter); }

/* 左右并排模式 */
.diff-split-header {
  padding: 2px 12px;
  border-top: 1px solid rgb(15 23 42 / 6%);
  border-bottom: 1px solid rgb(15 23 42 / 6%);
  white-space: pre;
}
.diff-split-header[data-kind='hunk'] { background: #f0f7ff; color: #1d4ed8; font-weight: 500; }
.diff-split-header[data-kind='meta'] { background: #f8f9fb; color: var(--ink-ter); }
.diff-split-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  min-width: 100%;
}
.diff-split-cell {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  min-width: 0;
  border-right: 1px solid rgb(15 23 42 / 7%);
}
.diff-split-cell:last-child { border-right: 0; }
.diff-split-cell[data-kind='del'] { background: #fff1f2; color: #881337; }
.diff-split-cell[data-kind='add'] { background: #ecfdf3; color: #14532d; }
.diff-split-cell[data-kind='empty'] { background: #f8f9fb; }
.diff-split-cell .diff-text {
  overflow-x: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.diff-ln {
  padding: 0 7px;
  text-align: right;
  color: rgb(15 23 42 / 35%);
  user-select: none;
  border-right: 1px solid rgb(15 23 42 / 6%);
}
.diff-text {
  padding: 0 10px;
  white-space: pre;
}

@media (max-width: 720px) {
  .diff-drawer {
    width: 100vw !important;
    max-width: 100vw !important;
    min-width: 0;
    border-left: 0;
  }
  .diff-resize-handle { display: none; }
  .diff-header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    padding: calc(10px + env(safe-area-inset-top)) 12px 10px;
  }
  .diff-header-main {
    grid-row: 1;
    grid-column: 1;
    min-width: 0;
    overflow: hidden;
    flex-wrap: wrap;
    gap: 6px;
  }
  .diff-title {
    display: block;
    width: 100%;
  }
  .diff-title svg {
    display: inline-block;
    vertical-align: -2px;
    margin-right: 4px;
  }
  .diff-header-actions {
    grid-row: 1;
    grid-column: 2;
    align-self: start;
  }
  .diff-header-controls {
    grid-row: 2;
    grid-column: 1 / -1;
    margin-left: 0;
    width: 100%;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .diff-header-controls::-webkit-scrollbar { display: none; }
  .diff-view-toggle { display: none; }
  .diff-split {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .diff-mobile-file-toggle {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    min-height: 40px;
    padding: 8px 12px;
    border: 0;
    border-bottom: 1px solid rgb(15 23 42 / 8%);
    background: #fafbfc;
    color: var(--ink);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .diff-mobile-file-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono);
    font-weight: 600;
  }
  .diff-mobile-file-meta {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 4px;
    color: var(--ink-muted);
    font-size: 11px;
  }
  .diff-mobile-chevron {
    transition: transform 160ms ease;
  }
  .diff-mobile-chevron.open {
    transform: rotate(180deg);
  }
  .diff-sidebar {
    display: none;
    flex: none;
    max-height: 36dvh;
    border-right: 0;
    border-bottom: 1px solid rgb(15 23 42 / 8%);
  }
  .diff-split.mobile-files-open .diff-sidebar {
    display: block;
  }
  .diff-viewer {
    flex: 1 1 auto;
  }
  .diff-viewer-bar {
    display: none;
  }
  .diff-code-table {
    overflow-x: hidden;
    overflow-y: auto;
  }
  .diff-line {
    width: 100%;
    min-width: 0;
    grid-template-columns: 32px 32px minmax(0, 1fr);
    font-size: 11.5px;
  }
  .diff-ln {
    padding: 0 4px;
  }
  .diff-text {
    min-width: 0;
    padding: 0 8px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
}
</style>

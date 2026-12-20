<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, FileCode, Files, Search } from '@lucide/vue'
import type { GitComparison, GitPatch, GitPatchFile, GitPatchQuery, GitPatchRevision } from '@zephyr-kanban/core'
import { useQuery } from './useGitManager.ts'

const props = defineProps<{
  value: GitPatch | GitComparison
  commitOid?: string | undefined
  load: (query: GitPatchQuery, signal: AbortSignal) => Promise<GitPatch>
}>()
const files = computed(() => props.value.fileList ?? [])
const search = ref('')
const selected = shallowRef<GitPatchFile | null>(null)
const offsets = shallowRef([0])
const retry = ref(0)
const offset = computed(() => offsets.value.at(-1)!)
const revision = computed<GitPatchRevision | null>(() => {
  if ('sourceOid' in props.value) {
    const { sourceOid, targetOid } = props.value
    return { kind: 'compare', sourceOid, targetOid }
  }
  return props.commitOid ? { kind: 'commit', oid: props.commitOid } : null
})
const visibleFiles = computed(() => {
  const text = search.value.trim().toLowerCase()
  return text ? files.value.filter(f => f.path.toLowerCase().includes(text) || f.previousPath?.toLowerCase().includes(text)) : files.value
})
function title(file: GitPatchFile) {
  return file.previousPath ? file.previousPath + ' → ' + file.path : file.path
}
function select(file: GitPatchFile | null) {
  if (!file) search.value = ''
  selected.value = file
  offsets.value = [0]
}
watch(() => props.value, () => select(null))

// A file is loaded against the exact revision shown in the summary. Neither
// navigation nor the list of files depends on a potentially cut-off diff header.
const { data, loading, error } = useQuery(() => {
  const file = selected.value
  if (!revision.value || (!file && !offset.value)) return null
  const query: GitPatchQuery = {
    ...revision.value,
    ...(file ? { path: file.path } : {}),
    ...(file?.previousPath ? { previousPath: file.previousPath } : {}),
    ...(offset.value ? { offset: String(offset.value) } : {}),
  }
  return { query, retry: retry.value, load: props.load }
}, ({ query, load }, signal) => load(query, signal))
const page = computed(() => selected.value || offset.value ? data.value : props.value)
function next() {
  const position = page.value?.nextOffset
  if (position !== undefined && position > offset.value) offsets.value = [...offsets.value, position]
}
// Keep runs of added or removed lines in one text node, even for generated files.
const preview = computed(() => {
  const blocks: { text: string; kind: string }[] = []
  let wrap = false
  for (const line of (page.value?.patch ?? '').match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (line.length > 4096) wrap = true
    const header = /^(diff --git |index |--- |\+\+\+ |@@)/.test(line)
    const kind = header ? 'meta' : line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : ''
    const previous = blocks.at(-1)
    if (previous?.kind === kind) previous.text += line
    else blocks.push({ text: line, kind })
  }
  return { blocks, wrap }
})
</script>

<template>
  <div class="gm-patch">
    <div v-if="files.length" class="gm-patch-files">
      <button type="button" class="all" :aria-pressed="!selected" @click="select(null)">
        <Files :size="14" />全部变更 <span>{{ files.length }}</span>
      </button>
      <label v-if="files.length > 8" class="gm-file-search">
        <Search :size="13" />
        <input v-model="search" type="search" autocomplete="off" placeholder="搜索文件" aria-label="搜索差异文件"
          @keydown.enter.stop.prevent @keydown.esc.stop="search = ''" />
        <small v-if="search.trim()">{{ visibleFiles.length }}</small>
      </label>
      <div class="gm-file-list">
        <button v-for="item in visibleFiles" :key="item.path" type="button" :aria-pressed="selected === item"
          :title="title(item)" :aria-label="title(item)" @click="select(item)">
          <FileCode :size="14" /><span class="name">{{ item.path }}</span>
          <small v-if="item.previousPath">重命名</small>
          <small v-else-if="item.additions === null">二进制</small>
          <small v-else class="counts"><span v-if="item.additions">+{{ item.additions }}</span><span v-if="item.deletions" class="removed">−{{ item.deletions }}</span></small>
        </button>
        <div v-if="!visibleFiles.length" class="gm-empty">没有匹配的文件</div>
      </div>
    </div>
    <div class="gm-patch-body">
      <select v-if="files.length" class="gm-file-picker" aria-label="选择差异文件"
        :value="selected?.path ?? ''" @change="select(files.find(f => f.path === ($event.target as HTMLSelectElement).value) ?? null)">
        <option value="">全部变更 · {{ files.length }} 个文件</option>
        <option v-for="item in files" :key="item.path" :value="item.path">{{ title(item) }}</option>
      </select>
      <div v-if="page?.nextOffset || offset" class="gm-patch-pages">
        <span>{{ selected ? '文件较大，分段显示' : '差异较大，可按文件查看' }}</span>
        <div>
          <button type="button" aria-label="上一段差异" title="上一段差异" :disabled="!offset"
            @click="offsets = offsets.slice(0, -1)"><ChevronLeft :size="14" />上一段</button>
          <span aria-live="polite">第 {{ offsets.length }} 段</span>
          <button type="button" aria-label="下一段差异" title="下一段差异" :disabled="!page?.nextOffset" @click="next">
            下一段<ChevronRight :size="14" />
          </button>
        </div>
      </div>
      <div :key="JSON.stringify([selected?.path, offset])" class="gm-patch-text" tabindex="0" aria-label="代码差异" :aria-busy="loading">
        <div v-if="loading" role="status" class="gm-empty">正在读取差异…</div>
        <div v-else-if="error" role="alert" class="gm-hint gm-danger">
          {{ error }} <button type="button" class="gm-link" @click="retry++">重试</button>
        </div>
        <template v-else>
          <div v-if="page?.truncated && !page.nextOffset" class="gm-hint">内容过长，当前仅展示部分差异。请在终端查看完整内容。</div>
          <div v-if="!page?.patch" class="gm-empty">没有可显示的文本差异</div>
          <pre v-else :class="{ wrap: preview.wrap }"><span v-for="(block, i) in preview.blocks" :key="i" :class="block.kind">{{ block.text }}</span></pre>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gm-patch {
  display: flex; min-width: 0; min-height: 0; border-radius: 8px; border: 1px solid var(--line);
  overflow: hidden; container-type: inline-size;
}
.gm-patch-body, .gm-patch-files { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.gm-patch-body { flex: 1; }
.gm-patch-text { flex: 1 1 auto; overflow: auto; min-width: 0; overscroll-behavior: contain; }
.gm-patch-files { width: clamp(216px, 32%, 360px); flex: none; padding: 6px; gap: 4px; border-right: 1px solid var(--line); }
.gm-file-list { overflow: auto; min-height: 0; overscroll-behavior: contain; }
.gm-patch-files button {
  display: flex; align-items: center; justify-content: flex-start; gap: 6px; padding: 7px 8px;
  width: 100%; flex: none; border-radius: 5px; font-size: 12px; text-align: left;
}
.gm-patch-files button .name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; }
.gm-patch-files button:hover, .gm-patch-pages button:enabled:hover { background: var(--wash); }
.gm-patch-files button[aria-pressed=true] { background: var(--accent-soft); color: var(--gm-green); }
.gm-patch-files button.all { font-weight: 550; }
.gm-patch-files .all span { margin-left: auto; font-variant-numeric: tabular-nums; }
.gm-patch-files small { font-size: 10.5px; color: var(--ink-muted); white-space: nowrap; }
.gm-patch-files .counts { display: inline-flex; font-family: var(--font-mono); gap: 5px; }
.counts span { color: var(--gm-green); }
.counts .removed { color: var(--gm-red); }
.gm-file-picker { display: none; }
.gm-patch .gm-file-search {
  display: flex; flex: none; align-items: center; gap: 6px; margin: 0 2px;
  padding: 0 7px; color: var(--ink-muted); border: 1px solid var(--line); border-radius: 6px;
}
.gm-file-search:focus-within { outline: 1px solid var(--accent); }
.gm-patch .gm-file-search input {
  background: none; height: 29px; min-height: 0; width: 100%; padding: 0; min-width: 0;
  font: inherit; font-size: 12px; border: 0; outline: none; box-shadow: none; color: var(--ink);
}
.gm-patch-pages, .gm-patch-pages > div, .gm-patch-pages button { display: flex; gap: 5px; align-items: center; }
.gm-patch-pages {
  flex: none; justify-content: space-between; padding: 4px 8px; flex-wrap: wrap;
  font-size: 11.5px; color: var(--ink-muted); border-bottom: 1px solid var(--line);
}
.gm-patch-pages button { border-radius: 5px; padding: 5px; color: var(--gm-green); }
.gm-patch-pages button:disabled { color: var(--ink-ter); cursor: default; }
pre { margin: 0; padding: 8px 0; font: 12px/1.7 var(--font-mono); width: max-content; min-width: 100%; tab-size: 4; }
pre.wrap { width: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
pre span { display: block; padding: 0 14px; min-height: 1.7em; }
.plus { color: var(--gm-green); background: rgba(var(--rgb-fea), .1); }
.minus { color: var(--gm-red); background: rgba(var(--rgb-bug), .08); }
.meta { color: var(--ink-muted); background: var(--wash); }
@container (max-width: 620px) {
  .gm-patch-files { display: none; }
  .gm-patch .gm-file-picker {
    display: block; flex: none; width: 100%; max-width: 100%; min-width: 0; height: 36px; padding: 0 8px;
    font-size: 12px; background: var(--paper); color: var(--ink); border: none; border-bottom: 1px solid var(--line); border-radius: 0;
  }
  pre { min-width: 0; width: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
}
</style>

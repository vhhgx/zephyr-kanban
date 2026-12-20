<script setup lang="ts">
import { AlertTriangle, CheckCircle2, Files } from '@lucide/vue'
import type { GitMergeImpact } from '@zephyr-kanban/core'

defineProps<{ impact: GitMergeImpact; restoring?: boolean }>()
</script>

<template>
  <div v-if="impact.checks.length || impact.warning || impact.collisions.length" class="merge-impact" aria-label="本地改动恢复预检">
    <div v-if="impact.collisions.length" class="risk" role="alert">
      <div class="impact-title"><AlertTriangle :size="15" />{{ impact.collisions.length }} 个未跟踪文件会被覆盖</div>
      <code v-for="file in impact.collisions" :key="file">{{ file }}</code>
      <span>请先移走或备份这些文件。只保存已跟踪改动的 Stash 不包含它们。</span>
    </div>
    <div v-for="check in impact.checks" :key="check.stash?.oid ?? 'local'" :class="{ risk:check.conflicts.length || check.error }">
      <div class="impact-title">
        <AlertTriangle v-if="check.conflicts.length || check.error" :size="15" /><CheckCircle2 v-else :size="15" />
        <strong>{{ check.stash?.ref ?? '本地改动' }} · {{ check.files }} 个文件</strong>
        <span v-if="check.conflicts.length">{{ restoring ? '恢复时' : '合并后恢复时' }}预计有 {{ check.conflicts.length }} 个冲突</span>
        <span v-else-if="!check.error">{{ restoring ? '恢复时' : '合并后恢复时' }}未发现文本冲突</span>
      </div>
      <code v-for="file in check.conflicts" :key="file">{{ file }}</code>
      <span v-if="check.error">{{ check.error }}</span>
      <span v-if="check.conflicts.length">建议保留 Stash，逐个对照文件解决冲突。{{ restoring ? '选择「应用」可保留存档。' : '合并不会自动恢复本地修改。' }}</span>
      <details v-if="check.overlap.some(f => !check.conflicts.includes(f))">
        <summary><Files :size="12" />另有 {{ check.overlap.filter(f => !check.conflicts.includes(f)).length }} 个双方都修改过的文件，建议复查</summary>
        <code v-for="file in check.overlap.filter(f => !check.conflicts.includes(f))" :key="file">{{ file }}</code>
      </details>
    </div>
    <div v-if="impact.warning" class="risk"><span>{{ impact.warning }}</span></div>
  </div>
</template>

<style scoped>
.merge-impact { display:grid; gap:6px; min-width:0; font-size:12px; line-height:1.55; }
.merge-impact > div { padding:9px 12px; border-radius:8px; color:var(--accent-dark); background:color-mix(in srgb,var(--accent) 7%,var(--paper)); min-width:0; }
.merge-impact > .risk { color:var(--danger); background:color-mix(in srgb,var(--danger) 6%,var(--paper)); }
.impact-title { display:flex; align-items:center; gap:4px 9px; flex-wrap:wrap; }
.impact-title strong { font-weight:600; }
.merge-impact code { display:block; font:12px/1.55 var(--font-mono); color:var(--ink); overflow-wrap:anywhere; margin:3px 0; }
.merge-impact span:not(.impact-title span), details { color:var(--ink-muted); }
summary { cursor:pointer; margin-top:3px; }
summary svg { vertical-align:middle; margin:0 4px; }
</style>

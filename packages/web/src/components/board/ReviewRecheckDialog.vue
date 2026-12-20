<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ScanSearch } from '@lucide/vue'
import type { Card } from '@zephyr-kanban/core'
import { adapterName } from '../../agent-options.ts'
import { cardCode } from '../../card-code.ts'
import { boardAnalysisOptions, loadRuntime } from '../../runtime-cache.ts'
import { useBoardStore } from '../../stores/board.ts'
import BaseDialog from '../BaseDialog.vue'
import { canRecheck } from './presentation.ts'

type Outcome = { state: 'sent' | 'kept' | 'error' | 'skipped'; message: string }
const store = useBoardStore()
const members = shallowRef<readonly Card[]>([])
const selected = ref<string[]>([])
const results = ref(new Map<string, Outcome>())
const active = ref('')
const minimized = ref(false)
const stopping = ref(false)
const adapter = ref('')
const assistants = ref<string[]>([])
const hint = ref('')
const project = computed(() => store.projects.find(p => p.id === members.value[0]?.projectId))
const started = computed(() => !!active.value || results.value.size > 0)
const current = computed(() => new Map(store.board?.cards.map(card => [card.id, card])))
function restriction(card: Card) {
  const live = current.value.get(card.id)
  if (!live || live.updatedAt !== card.updatedAt || live.columnKey !== 'ready' ||
      live.projectId !== card.projectId || !canRecheck(live, store.board?.cards ?? [])) return '状态已变化'
  const activity = store.board?.cardActivity[card.id]
  if (store.movingCards.has(card.id) || store.analyzing.has(card.id) || activity?.running || activity?.queued) return '处理中'
  return ''
}
const blocked = computed(() => new Map(members.value.map(card => [card.id, restriction(card)])))
const eligible = computed(() => members.value.filter(card => !blocked.value.get(card.id)))
const chosen = computed(() => eligible.value.filter(card => selected.value.includes(card.id)))
const all = computed(() => !!eligible.value.length && chosen.value.length === eligible.value.length)
const progress = computed(() => results.value.size + ' / ' + selected.value.length)
const sent = computed(() => [...results.value.values()].filter(r => r.state === 'sent').length)

async function open(cards: readonly Card[]) {
  minimized.value = false
  if (active.value) return
  members.value = cards.slice()
  results.value.clear()
  selected.value = eligible.value.map(card => card.id)
  adapter.value = ''
  assistants.value = []
  hint.value = '正在检查只读助手…'
  try {
    const { types, preferred } = boardAnalysisOptions(await loadRuntime())
    assistants.value = types
    adapter.value = preferred
    hint.value = types.length ? '' : '没有可用的只读助手，请检查 CLI 配置'
  } catch {
    hint.value = '无法读取助手配置，请重新打开重试'
  }
}
defineExpose({ open })

function close() {
  if (active.value) minimized.value = true
  else members.value = []
}

// 保留确认时的卡片版本和顺序。每次刷新后重验下一项，不把新进组的问题带进来。
async function run() {
  if (started.value || !adapter.value || !chosen.value.length) return
  const queue = chosen.value
  selected.value = queue.map(card => card.id)
  stopping.value = false
  for (const card of queue) {
    const skip = stopping.value ? '已取消' : restriction(card)
    if (skip) {
      results.value.set(card.id, { state: 'skipped', message: skip })
      continue
    }
    active.value = card.id
    try {
      const result = await store.analyzeCard(card, 'recheck', adapter.value)
      results.value.set(card.id, {
        state: result.card.columnKey === 'test' ? 'sent' : 'kept', message: result.message,
      })
    } catch (error) {
      results.value.set(card.id, { state: 'error', message: error instanceof Error ? error.message : '复查失败' })
    }
  }
  active.value = ''
}
onBeforeUnmount(() => { stopping.value = true })
</script>

<template>
  <button v-if="minimized" class="button button-secondary recheck-progress" type="button" @click="minimized = false">
    <ScanSearch :size="15" />{{ active ? '复查中' : '复查结束' }} · {{ progress }}
  </button>
  <BaseDialog v-else-if="members.length" title="再次审查" :eyebrow="project?.name" content-class="recheck-dialog"
    :close-aria-label="active ? '收起复查进度' : '关闭'" @close="close">
    <section class="recheck-body">
      <p v-if="!started">逐项只读检查当前代码，包含未提交的修改。确认已修复的问题会移至待测试。</p>
      <p v-else aria-live="polite">{{ active ? '正在复查' : '复查结束' }} · {{ progress }} 项，已送测 {{ sent }} 项</p>
      <div v-if="!started" class="options">
        <label>
          <input type="checkbox" :checked="all" :disabled="!eligible.length" :indeterminate="!all && chosen.length > 0"
            @change="selected = all ? [] : eligible.map(card => card.id)" />
          全选 · {{ chosen.length }} / {{ members.length }}
        </label>
        <span v-if="hint">{{ hint }}</span>
        <select v-else v-model="adapter" aria-label="只读助手">
          <option v-if="!adapter" value="" disabled>选择只读助手</option>
          <option v-for="type in assistants" :key="type" :value="type">{{ adapterName(type) }}</option>
        </select>
      </div>
      <div class="issues">
        <label v-for="card in members" v-show="!started || selected.includes(card.id)" :key="card.id"
          :data-state="results.get(card.id)?.state ?? (active === card.id ? 'active' : '')">
          <input v-if="!started" type="checkbox" :value="card.id" :disabled="!!blocked.get(card.id)"
            :checked="!blocked.get(card.id) && selected.includes(card.id)"
            @change="selected = selected.includes(card.id) ? selected.filter(id => id !== card.id) : [...selected, card.id]" />
          <span class="code">{{ cardCode(card) }}</span>
          <span class="issue-title">{{ card.title }}</span>
          <span v-if="started" class="status">{{ results.get(card.id)?.message ?? (active === card.id ? '复查中' : '等待中') }}</span>
          <span v-else-if="blocked.get(card.id)" class="status">{{ blocked.get(card.id) }}</span>
        </label>
      </div>
    </section>
    <template #actions>
      <footer class="dialog-actions">
        <template v-if="!started">
          <button type="button" class="button button-secondary" @click="close">取消</button>
          <button type="button" class="button button-primary" :disabled="!chosen.length || !adapter" @click="run">
            <ScanSearch :size="15" />开始复查 {{ chosen.length }} 项
          </button>
        </template>
        <template v-else-if="active">
          <button v-if="results.size + 1 < selected.length" type="button" class="button button-secondary"
            :disabled="stopping" @click="stopping = true">{{ stopping ? '本项结束后停止' : '取消剩余项' }}</button>
          <button type="button" class="button button-primary" @click="close">收起进度</button>
        </template>
        <button v-else type="button" class="button button-primary" @click="close">完成</button>
      </footer>
    </template>
  </BaseDialog>
</template>

<style scoped>
:global(.dialog-content.recheck-dialog) {
  width: min(600px, 100%); max-height: calc(100dvh - 40px); display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
}
.recheck-body { padding: 16px 22px 8px; min-height: 0; display: flex; flex-direction: column; gap: 12px; }
p, .options { margin: 0; font-size: 12px; line-height: 1.6; color: var(--ink-muted); }
.options, label { display: flex; align-items: center; gap: 9px; }
.options { justify-content: space-between; flex-wrap: wrap; }
select { padding: 5px 26px 5px 9px; background-color: var(--paper); border: 1px solid var(--line-strong); border-radius: 7px; color: var(--ink); }
input { margin: 0; accent-color: var(--accent-dark); flex-shrink: 0; }
label:has(input:enabled) { cursor: pointer; }
label:has(input:disabled) { opacity: .65; }
.issues { overflow-y: auto; max-height: 48dvh; }
.issues label { border-top: 1px solid var(--line); padding: 12px 0; font-size: 13px; line-height: 1.5; }
.issue-title { flex: 1; overflow-wrap: anywhere; }
.code, .status { color: var(--ink-muted); font-size: 12px; }
.code { font: 11px var(--font-mono); }
.status { max-width: 36%; overflow-wrap: anywhere; }
[data-state="active"] .status { color: var(--info); }
[data-state="sent"] .status { color: var(--accent-dark); }
[data-state="kept"] .status { color: #9c5907; }
[data-state="error"] .status { color: var(--danger); }
.recheck-progress { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); z-index: var(--z-sidebar); box-shadow: 0 3px 14px #0002; }
</style>

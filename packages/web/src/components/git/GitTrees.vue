<script setup lang="ts">
import { computed } from 'vue'
import { FolderGit2, GitMerge, TerminalSquare, Trash2 } from '@lucide/vue'
import { useGit } from './useGitManager.ts'

defineEmits<{ card: [id: string]; terminal: [path: string]; diff: [id: string] }>()
const { repo, open, confirm, locals, tab } = useGit()
const trees = computed(() => repo.value.trees.map(t => {
  const cards = repo.value.cards.filter(c => c.branch === t.branch)
  return { ...t, cards, delivery: cards.find(c => c.delivery)?.delivery }
}))
const slots = { idle: '空闲，可自动复用', leased: '任务使用中', preview: '验收检出', dirty: '有未保存的改动', broken: '需检查' }
function merge(name: string) {
  const target = locals.value.find(b => b.name === repo.value.base && b.name !== name)
  open({ kind: 'merge', source: 'refs/heads/' + name, ...(target ? { target: target.name } : {}) })
}
</script>

<template>
  <div class="gm-title">
    <h3>工作树</h3>
    <span class="gm-muted">开发主分支　{{ repo.base || '未设置' }}</span>
  </div>
  <div class="gm-scroll">
    <div v-for="t in trees" :key="t.path" class="gm-row gm-ref-row">
      <FolderGit2 class="gm-row-icon" :size="18" />
      <div class="gm-grow">
        <div class="gm-line">
          <strong>{{ t.branch || (t.slot ? '临时工作树' : '游离 HEAD') }}</strong>
          <span v-if="t.main" class="gm-badge">当前工作区</span>
          <span v-if="t.ahead" class="gm-muted">领先 {{ t.delivery?.target || repo.base }} {{ t.ahead }} 个提交</span>
          <span v-else-if="t.ahead === 0 && !t.dirty" class="gm-muted">{{ t.delivery?.target || repo.base }} 已包含全部提交</span>
          <span v-if="t.locked" class="gm-badge">锁定或不可用</span>
          <span v-else-if="t.dirty" class="gm-muted">有未提交改动，请先保存</span>
          <span v-else-if="t.slot && t.dirty === false" class="gm-muted">{{ slots[t.slot] }}{{ !t.branch && (t.slot === 'idle' || t.slot === 'preview') ? ' · 无需合并' : '' }}</span>
          <span v-else-if="t.dirty === false" class="gm-positive">干净</span>
          <span v-else-if="!t.main" class="gm-muted">{{ t.managed ? '状态未知' : '外部工作树' }}</span>
        </div>
        <code class="gm-subtitle" :title="t.path">{{ t.path }}</code>
        <button v-for="card in t.cards" :key="card.id" class="gm-link" @click="$emit('card', card.id)">#{{ card.number }} {{ card.title }}</button>
      </div>
      <div class="gm-buttons">
        <button v-if="t.main" @click="tab = 'workspace'">查看修改</button>
        <button v-else-if="t.cards[0]" @click="$emit('diff', t.cards[0].id)">Diff</button>
        <button v-if="t.main || t.managed" @click="$emit('terminal', t.path)"><TerminalSquare :size="14" />终端</button>
        <button v-if="t.delivery" @click="$emit('card', t.delivery.cardId)">
          {{ t.delivery.action === 'accept' ? '去验收' : '检查并合并' }}
        </button>
        <button v-else-if="t.branch && t.branch !== repo.base && locals.length > 1 && !t.slot && !t.cards.some(c=>c.collaboration)" @click="merge(t.branch)">
          <GitMerge :size="14" />{{ t.locked || t.dirty !== false || t.ahead === 0 ? '比较' : '比较与合并' }}
        </button>
        <button v-if="t.managed && t.branch" class="gm-danger" :disabled="t.dirty !== false || t.locked || !!repo.active || t.cards.some(c => c.collaboration)"
          @click="confirm({ type: 'remove-worktree', name: t.branch }, '清理工作树', '将移除工作树目录并解除关联卡片，保留分支 ' + t.branch + '。' + t.path, true)"><Trash2 :size="14" />清理</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { Check, FileDiff, Minus, Plus, Sparkles, Undo2 } from '@lucide/vue'
import GitPatchQuery from './GitPatchQuery.vue'
import { useGit } from './useGitManager.ts'

defineEmits<{ diff: [] }>()
const { repo, draft, busy, suggest, run, confirm, open } = useGit()
const amend = shallowRef(false)
const push = shallowRef(false)
const locked = computed(() => !!busy.value || !!repo.value.active)
const staged = computed(() => repo.value.files.filter(f => f.staged && !f.conflict))
const groups = computed(() => [
  { label: '已暂存', kind: 'staged', files: staged.value, action: 'unstage', icon: Minus, verb: '取消暂存' },
  { label: '未暂存', kind: 'unstaged', files: repo.value.files.filter(f => f.unstaged || f.conflict), action: 'stage', icon: Plus, verb: '暂存' },
] as const)
const selected = shallowRef<{ path: string; kind: 'staged' | 'unstaged' } | null>(null)
const changes = computed(() => groups.value.flatMap(group => group.files.map(f => ({ path: f.path, kind: group.kind }))))
watch(changes, rows => {
  const prev = selected.value
  selected.value = rows.find(f => f.path === prev?.path && f.kind === prev.kind) ?? rows.find(f => f.path === prev?.path) ?? rows[0] ?? null
}, { immediate: true })
async function commit() {
  const action = { type: 'commit', message: draft.value.trim(), amend: amend.value } as const
  if (amend.value) {
    confirm(action, '修改上一次提交', '此操作将重写最近一次提交，已推送或共享的提交请谨慎修改。', true)
    return
  }
  if (await run(action) && push.value && repo.value.current) open({ kind: 'push', name: repo.value.current })
}
watch(() => repo.value.head, () => { amend.value = false })
</script>

<template>
  <div v-if="repo.operation || repo.files.some(f => f.conflict)" class="gm-hint">
    正在处理 {{ repo.operation || '冲突' }}，请在编辑器或终端中解决冲突后暂存。
    <template v-if="repo.operation">
      <button class="gm-link" :disabled="locked" @click="run({ type: 'continue' })">继续</button>
      <button class="gm-link gm-danger" :disabled="locked" @click="confirm({ type: 'abort' }, '中止操作', '将丢弃本次冲突解决进度并中止 ' + repo.operation, true)">中止</button>
    </template>
  </div>
  <div class="gm-split">
    <div class="gm-index">
      <div class="gm-title">
        <h3>文件变更</h3>
        <div class="gm-buttons">
          <button @click="$emit('diff')"><FileDiff :size="15" />完整 Diff</button>
        </div>
      </div>
      <div class="gm-scroll">
        <div v-if="!changes.length" class="gm-empty"><Check :size="18" />工作区干净</div>
        <section v-for="g in groups" v-else :key="g.kind">
          <div class="gm-subhead">{{ g.label }} · {{ g.files.length }}
            <button :disabled="locked || !g.files.length" :title="g.verb + '全部'" @click="run({ type: g.action, path: null })"><component :is="g.icon" :size="13" />{{ g.verb }}全部</button>
          </div>
          <div v-for="f in g.files" :key="f.path" class="gm-file" :class="{ 'is-selected': selected?.kind === g.kind && selected.path === f.path }">
            <code :class="f.conflict || f[g.kind] === 'D' ? 'gm-danger' : 'gm-positive'">{{ f.conflict ? '!' : f[g.kind] }}</code>
            <button class="gm-grow" :title="f.path" @click="selected = { path: f.path, kind: g.kind }">{{ f.path.split('/').pop() }}<small v-if="f.path.includes('/')">{{ f.path.slice(0, f.path.lastIndexOf('/')) }}</small></button>
            <button v-if="g.kind === 'unstaged' && f.unstaged !== '?' && !f.conflict" class="gm-icon" :disabled="locked" title="丢弃未暂存修改" :aria-label="'丢弃修改 ' + f.path"
              @click="confirm({ type: 'discard', path: f.path }, '丢弃未暂存修改', '将从暂存区恢复 ' + f.path + '。未暂存的修改将永久丢失。', true)"><Undo2 :size="14" /></button>
            <button class="gm-icon" :disabled="locked" :aria-label="g.verb + ' ' + f.path" :title="g.verb" @click="run({ type: g.action, path: f.path })"><component :is="g.icon" :size="15" /></button>
          </div>
        </section>
      </div>
      <div class="gm-commit">
        <strong>提交信息</strong>
        <textarea v-model="draft" aria-label="提交信息" :disabled="!!busy" placeholder="输入提交信息" rows="3" />
        <div class="gm-line">
          <label class="gm-check"><input v-model="amend" type="checkbox" :disabled="!repo.head" />修改上次提交</label>
          <button class="gm-link" :disabled="!!busy || !staged.length" title="将已暂存的 Diff 交给默认只读 Agent 生成标题" @click="suggest"><Sparkles :size="14" />AI 生成提交信息</button>
        </div>
        <div class="gm-line">
          <label v-if="!amend" class="gm-check"><input v-model="push" type="checkbox" :disabled="!repo.current" />提交后推送…</label>
          <button class="button button-primary" :disabled="locked || !draft.trim() || (!staged.length && !amend) || !!repo.operation" @click="commit">{{ amend ? '修改上次提交' : '提交' }}</button>
        </div>
      </div>
    </div>
    <div class="gm-preview">
      <div class="gm-title"><h3>代码差异</h3><span class="gm-subtitle" :title="selected?.path">{{ selected?.path }}</span></div>
      <GitPatchQuery v-if="selected" :query="selected" />
      <div v-else class="gm-empty">没有待提交的修改</div>
    </div>
  </div>
</template>

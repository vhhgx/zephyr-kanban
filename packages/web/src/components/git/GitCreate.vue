<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import type { GitAction } from '@zephyr-kanban/core'
import GitBaseSelect from './GitBaseSelect.vue'
import GitForm from './GitForm.vue'
import { useGit, type Sheet } from './useGitManager.ts'

const props = defineProps<{ sheet: Extract<Sheet, { kind: 'create' }> }>()
const { repo, locals, remotes, run, open, tab } = useGit()
const initial = props.sheet.base
const oid = initial && !initial.startsWith('refs/') ? initial : undefined
const base = shallowRef(initial ?? locals.value.find(r => r.name === repo.value.base)?.ref ?? repo.value.refs[0]?.ref ?? '')
const origin = computed(() => remotes.value.find(r => r.ref === base.value))
const name = shallowRef(props.sheet.track ? origin.value?.name.split('/').slice(1).join('/') ?? '' : '')
const mode = shallowRef<'switch' | 'branch' | 'worktree'>(props.sheet.tree ? 'worktree' : 'switch')
const dev = shallowRef(false)
const push = shallowRef(false)
const remote = shallowRef(repo.value.remotes[0]?.name ?? '')
const track = shallowRef(!!props.sheet.track)
const existing = computed(() => locals.value.find(b => b.name === name.value.trim()))
const dirty = computed(() => mode.value === 'switch' && repo.value.files.some(f => f.unstaged !== '?'))
watch(base, () => { track.value = false })

async function create() {
  const branch = name.value.trim()
  const actions: GitAction[] = [{ type: 'create', name: branch, base: base.value, mode: mode.value, track: track.value }]
  if (dev.value) actions.push({ type: 'dev', name: branch })
  if (push.value) actions.push({ type: 'push', remote: remote.value, branch, name: branch, track: true })
  if (await run(...actions)) tab.value = mode.value === 'worktree' ? 'trees' : 'branches'
}
</script>

<template>
  <GitForm :title="sheet.track ? '拉取到本地' : '新建分支'" :submit="mode === 'switch' ? '创建并切换' : '创建分支'"
    :disabled="!name.trim() || !base || !!existing || dirty" @submit="create">
    <label>基于<GitBaseSelect v-model="base" :oid="oid" /></label>
    <label>本地分支名称<input v-model="name" required placeholder="feature/user-login" spellcheck="false" /></label>
    <div v-if="existing" class="gm-hint">
      本地分支已存在，请改名或选择
      <button type="button" class="gm-link" @click="open({ kind: 'upstream', branch: existing })">设置上游</button>
    </div>
    <label>创建方式
      <select v-model="mode">
        <option value="switch">创建后切换到新分支</option>
        <option value="branch">仅创建分支，保持当前工作区</option>
        <option value="worktree">在独立工作树中打开</option>
      </select>
    </label>
    <p v-if="dirty" class="gm-hint">工作区有未提交的修改，请先提交、保存到 Stash，或选择「仅创建分支」。</p>
    <label v-if="origin" class="gm-check"><input v-model="track" type="checkbox" @change="push = false" />跟踪 {{ origin.name }}</label>
    <label class="gm-check"><input v-model="dev" type="checkbox" />设为开发主分支</label>
    <label v-if="repo.remotes.length" class="gm-check"><input v-model="push" type="checkbox" @change="track = false" />推送并跟踪远程同名分支</label>
    <label v-if="push">推送到<select v-model="remote"><option v-for="r in repo.remotes" :key="r.name">{{ r.name }}</option></select></label>
  </GitForm>
</template>

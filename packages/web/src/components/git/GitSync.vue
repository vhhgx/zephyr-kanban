<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import GitForm from './GitForm.vue'
import { shortRef, useGit } from './useGitManager.ts'

const props = defineProps<{ kind: 'pull' | 'push'; name: string }>()
const { repo, locals, remotes, run, open, tab } = useGit()
const pull = props.kind === 'pull'
const branch = locals.value.find(b => b.name === props.name)
const upstream = shortRef(branch?.upstream ?? null)
const remote = shallowRef(repo.value.remotes.find(r => upstream.startsWith(r.name + '/'))?.name ?? repo.value.remotes[0]?.name ?? '')
const target = shallowRef(upstream.startsWith(remote.value + '/') ? upstream.slice(remote.value.length + 1) : props.name)
const selected = computed(() => repo.value.remotes.find(r => r.name === remote.value))
const strategy = shallowRef<'ff-only' | 'merge' | 'rebase'>('ff-only')
const track = shallowRef(!branch?.upstream)
const dirty = computed(() => pull && repo.value.files.some(f => f.unstaged !== '?'))
const options = computed(() => remotes.value.filter(b => b.name.startsWith(remote.value + '/')).map(b => b.name.slice(remote.value.length + 1)))
const full = computed(() => remote.value + '/' + target.value.trim())
watch(remote, () => { target.value = props.name })
async function submit() {
  const dest = { remote: remote.value, branch: target.value.trim(), track: track.value }
  if (pull) await run({ type: 'pull', ...dest, strategy: strategy.value })
  else await run({ type: 'push', name: props.name, ...dest })
}
</script>

<template>
  <GitForm :title="pull ? '拉取 Pull' : '推送 Push'" :submit="pull ? '确认拉取' : '确认推送'" :disabled="!target.trim() || !remote || dirty" @submit="submit">
    <template v-if="selected">
      <div class="gm-direction"><code>{{ pull ? full : name }}</code><span>→</span><code>{{ pull ? name : full }}</code></div>
      <label>远程仓库<select v-model="remote">
        <option v-for="r in repo.remotes" :key="r.name" :value="r.name">{{ r.name }}</option>
      </select><small>{{ pull ? selected.url : selected.pushUrl }}</small></label>
      <label>远程分支<input v-model="target" list="gm-destinations" required spellcheck="false" placeholder="输入或选择分支名" /></label>
      <datalist id="gm-destinations"><option v-for="item in options" :key="item" :value="item" /></datalist>
      <label v-if="pull">拉取策略<select v-model="strategy">
        <option value="ff-only">仅快进 · 分叉时停止</option>
        <option value="merge">合并 · 分叉时生成合并提交</option>
        <option value="rebase">变基 · 重放本地提交</option>
      </select></label>
      <p v-if="strategy === 'rebase'" class="gm-hint">变基会改写本地提交历史。请确认这些提交未与他人共享。</p>
      <p v-if="dirty" class="gm-hint">工作区有未提交改动。
        <button type="button" class="gm-link" @click="open({ kind: 'stash' })">保存到 Stash</button> 或
        <button type="button" class="gm-link" @click="open(null); tab = 'workspace'">前往工作区</button>
      </p>
      <label v-if="upstream !== full" class="gm-check"><input v-model="track" type="checkbox" />设为本地分支的上游</label>
    </template>
    <div v-else class="gm-hint">请先<button type="button" class="gm-link" @click="open({ kind: 'remote' })">添加远程仓库</button></div>
  </GitForm>
</template>

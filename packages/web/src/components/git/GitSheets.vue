<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import GitBaseSelect from './GitBaseSelect.vue'
import GitCreate from './GitCreate.vue'
import GitForm from './GitForm.vue'
import GitMerge from './GitMerge.vue'
import GitSync from './GitSync.vue'
import GitPatchQuery from './GitPatchQuery.vue'
import { useGit, useQuery, type Sheet } from './useGitManager.ts'

const props = defineProps<{ sheet: Sheet }>()
defineEmits<{ terminal: []; card: [id: string] }>()
const { repo, remotes, run, open, tab, current, api } = useGit()
const initial = props.sheet
const oldRemote = initial.kind === 'remote' ? repo.value.remotes.find(r => r.name === initial.name) : undefined
const url = shallowRef(oldRemote?.url ?? '')
const name = shallowRef(oldRemote?.name ?? (initial.kind === 'rename' ? initial.branch.name : ''))
const remote = shallowRef(repo.value.remotes[0]?.name ?? '')
const message = shallowRef('')
const input = shallowRef('')
const untracked = shallowRef(repo.value.files.every(f => f.unstaged === '?'))
const base = shallowRef(initial.kind === 'tag' && initial.base ? initial.base : current.value?.ref ?? '')
const oid = initial.kind === 'tag' && !initial.base?.startsWith('refs/') ? initial.base : undefined
const upstream = shallowRef(initial.kind === 'upstream' ? initial.branch.upstream ?? '' : '')
const confirmation = initial.kind === 'confirm' ? initial : null
const force = shallowRef(false)
const dirtySwitch = computed(() => confirmation?.action.type === 'switch' && repo.value.files.some(f => f.unstaged !== '?'))
const required = computed(() => force.value && confirmation?.action.type === 'delete' ? confirmation.action.name : confirmation?.typed || '')
const { data: unmerged, loading: checking } = useQuery(
  () => confirmation?.action.type === 'delete' && current.value ? {
    ref: 'refs/heads/' + confirmation.action.name, exclude: current.value.ref,
  } : null, (params, signal) => api.history(params, signal),
)
function confirm() {
  if (!confirmation) return
  const { action } = confirmation
  if (action.type === 'delete' && force.value) return run({ ...action, confirmation: input.value })
  if (dirtySwitch.value) return run({ type: 'stash', message: 'Zephyr · 切换分支前保存', untracked: false }, action)
  return run(action)
}
</script>

<template>
  <GitCreate v-if="sheet.kind === 'create'" :sheet="sheet" />
  <GitSync v-else-if="sheet.kind === 'pull' || sheet.kind === 'push'" :kind="sheet.kind" :name="sheet.name" />
  <GitMerge v-else-if="sheet.kind === 'merge'" :sheet="sheet" @terminal="$emit('terminal')" @card="$emit('card', $event)" />
  <GitForm v-else-if="sheet.kind === 'patch'" :title="sheet.title" wide>
    <GitPatchQuery :query="sheet.query" />
  </GitForm>
  <GitForm v-else-if="sheet.kind === 'rename'" title="重命名本地分支" submit="重命名"
    :disabled="!name.trim() || name.trim() === sheet.branch.name" @submit="run({ type: 'rename', name: sheet.branch.name, next: name.trim() })">
    <label>新分支名<input v-model="name" required spellcheck="false" /></label>
    <p class="gm-hint">仅重命名本地分支，原有远程分支不变。</p>
  </GitForm>
  <GitForm v-else-if="sheet.kind === 'upstream'" title="设置上游分支" submit="保存" :disabled="upstream === (sheet.branch.upstream ?? '')"
    @submit="run({ type: 'upstream', name: sheet.branch.name, upstream: upstream || null })">
    <label>{{ sheet.branch.name }} 跟踪的远程分支
      <select v-model="upstream">
        <option value="">不跟踪</option>
        <option v-for="r in remotes" :key="r.ref" :value="r.ref">{{ r.name }}</option>
      </select>
    </label>
    <p class="gm-hint">找不到分支时先 Fetch，或直接<button type="button" class="gm-link" @click="open({ kind: 'push', name: sheet.branch.name })">推送本地分支</button>。</p>
  </GitForm>
  <GitForm v-else-if="sheet.kind === 'remote'" :title="oldRemote ? '修改远程仓库' : '添加远程仓库'" submit="保存"
    :disabled="!name.trim() || !url.trim() || url.includes('***@')" @submit="run({ type: oldRemote ? 'edit-remote' : 'add-remote', name: name.trim(), url: url.trim() })">
    <label>名称<input v-model="name" required placeholder="origin" :disabled="!!oldRemote" /></label>
    <label>仓库地址<input v-model="url" required placeholder="git@example.com:team/repo.git" spellcheck="false" /></label>
    <p class="gm-hint">使用主机已有的 Git 凭据或 SSH 密钥。请勿将令牌或密码放入地址。{{ oldRemote ? '单独配置的推送地址保持不变。' : '' }}</p>
  </GitForm>
  <GitForm v-else-if="sheet.kind === 'tag'" title="创建标签" submit="创建" :disabled="!name.trim() || !base"
    @submit="run({ type: 'tag', name: name.trim(), base, message: message.trim() })">
    <label>标签名称<input v-model="name" required placeholder="v1.0.0" spellcheck="false" /></label>
    <label>目标版本<GitBaseSelect v-model="base" :oid="oid" /></label>
    <label>说明<textarea v-model="message" rows="3" placeholder="留空创建轻量标签" /></label>
  </GitForm>
  <GitForm v-else-if="sheet.kind === 'publishTag'" title="推送标签" submit="确认推送" :disabled="!remote"
    @submit="run({ type: 'push-tag', name: sheet.name, remote })">
    <label>将 {{ sheet.name }} 推送到<select v-model="remote" required><option v-for="r in repo.remotes" :key="r.name">{{ r.name }}</option></select></label>
  </GitForm>
  <GitForm v-else-if="sheet.kind === 'stash'" title="保存到 Stash" submit="保存修改"
    :disabled="!repo.files.length || (!untracked && repo.files.every(f => f.unstaged === '?'))"
    @submit="run({ type: 'stash', message: message.trim(), untracked })">
    <label>备注<input v-model="message" placeholder="可选，描述这次工作进度" /></label>
    <label class="gm-check"><input v-model="untracked" type="checkbox" />包含未跟踪文件</label>
    <p class="gm-hint">保存后将从当前工作区收起相应修改，可在 Stash 中查看和恢复。</p>
  </GitForm>
  <GitForm v-else-if="sheet.kind === 'confirm'" :title="sheet.title" :submit="dirtySwitch ? '保存到 Stash 并切换' : '确认'"
    :danger="!!sheet.danger" :disabled="checking || (!!required && input !== required)" @submit="confirm">
    <p class="gm-confirm">{{ sheet.text }}</p>
    <p v-if="dirtySwitch" class="gm-hint">已跟踪文件有改动。可以先保存到 Stash 再切换，或
      <button type="button" class="gm-link" @click="open(null); tab = 'workspace'">前往工作区提交</button>。
    </p>
    <template v-if="sheet.action.type === 'delete'">
      <div v-if="unmerged?.commits.length" class="gm-hint">
        以下提交未合入当前分支 {{ repo.current }}
        <div v-for="c in unmerged.commits.slice(0, 5)" :key="c.oid"><code>{{ c.oid.slice(0,7) }}</code> {{ c.subject }}</div>
      </div>
      <label class="gm-check gm-danger"><input v-model="force" type="checkbox" />强制删除，即使尚未合并</label>
    </template>
    <label v-if="required">输入 {{ required }} 以确认<input v-model="input" required autocomplete="off" spellcheck="false" /></label>
  </GitForm>
</template>

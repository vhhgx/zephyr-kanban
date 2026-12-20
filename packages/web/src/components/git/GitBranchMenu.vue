<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from 'vue'
import {
  ArrowDown, ArrowUp, Check, Copy, FileDiff, FolderTree, GitBranchPlus, GitCompare,
  GitMerge, History, Link, Pencil, SwitchCamera, Trash2,
} from '@lucide/vue'
import type { GitRef } from '@zephyr-kanban/core'
import { useGit } from './useGitManager.ts'

const props = defineProps<{ branch: GitRef; x: number; y: number }>()
const emit = defineEmits<{ close: [] }>()
const { open, repo, confirm, history, copy, tab } = useGit()
const panel = useTemplateRef('panel')
const left = shallowRef(0)
const top = shallowRef(0)
const b = props.branch
const local = b.kind === 'local'
const current = local && b.name === repo.value.current
const occupied = repo.value.trees.some(t => !t.main && t.branch === b.name)
const protectedBranch = computed(() => repo.value.base === b.name || occupied || repo.value.cards.some(c => c.branch === b.name))
const name = b.name

function position() {
  if (!panel.value?.offsetParent) return
  const box = panel.value.offsetParent.getBoundingClientRect()
  left.value = Math.max(6, Math.min(props.x - box.left, box.width - panel.value.offsetWidth - 6))
  top.value = Math.max(6, Math.min(props.y - box.top, box.height - panel.value.offsetHeight - 6))
}
function escape(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); emit('close') }
}
onMounted(() => {
  position()
  panel.value?.querySelector('button')?.focus()
  window.addEventListener('keydown', escape, true)
  window.addEventListener('resize', position)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', escape, true)
  window.removeEventListener('resize', position)
})
function remove() {
  if (local) confirm({ type: 'delete', name }, '删除本地分支', name + ' 将从本地移除。默认保留尚未合并的分支。', true)
  else confirm({ type: 'delete-remote-branch', ref: b.ref, confirmation: name }, '删除远程分支', '这将删除服务器上的分支，影响所有协作者。', true, name)
}
</script>

<template>
  <div class="gm-menu-layer" @click.self="emit('close')" @contextmenu.prevent.self="emit('close')">
    <div ref="panel" class="gm-menu" :style="{ left: left + 'px', top: top + 'px' }" @click="emit('close')">
      <template v-if="b.kind === 'tag'">
        <button @click="history(b.ref)"><History />查看提交历史</button>
        <button @click="open({ kind: 'create', base: b.ref })"><GitBranchPlus />从此处新建分支</button>
        <button @click="open({ kind: 'create', base: b.ref, tree: true })"><FolderTree />新建工作树</button>
        <button v-if="repo.current" @click="history(b.ref, 'refs/heads/' + repo.current)"><GitCompare />与当前分支比较</button>
        <button :disabled="!repo.remotes.length" @click="open({ kind: 'publishTag', name })"><ArrowUp />推送标签</button>
        <button class="gm-danger" @click="confirm({ type: 'delete-tag', name }, '删除本地标签', '只删除本地标签 ' + name + '，保留远程标签。', true)"><Trash2 />删除本地标签</button>
      </template>
      <template v-else>
        <button v-if="local && !current && !occupied" @click="confirm({ type: 'switch', name }, '切换分支', '将项目工作区切换到 ' + name)"><SwitchCamera />切换到此分支</button>
        <button v-if="!local" @click="open({ kind: 'create', base: b.ref, track: true })"><ArrowDown />拉取到本地并跟踪</button>
        <button @click="open({ kind: 'create', base: b.ref })"><GitBranchPlus />基于此分支新建</button>
        <button v-if="!current" @click="occupied ? tab = 'trees' : local ? confirm({ type: 'worktree', name }, '创建工作树', '在独立目录检出 ' + name) : open({ kind: 'create', base: b.ref, track: true, tree: true })">
          <FolderTree />{{ occupied ? '查看工作树' : '在新工作树中打开' }}
        </button>
        <hr />
        <button @click="open({ kind: 'merge', source: b.ref })"><GitMerge />合并到指定分支…</button>
        <button v-if="!current && repo.current" @click="open({ kind: 'merge', source: b.ref, target: repo.current, compare: true })"><GitCompare />与当前分支比较</button>
        <button @click="history(b.ref)"><History />查看提交历史</button>
        <template v-if="local">
          <hr />
          <button v-if="current" @click="open({ kind: 'pull', name })"><ArrowDown />拉取 Pull</button>
          <button @click="open({ kind: 'push', name })"><ArrowUp />推送 Push</button>
          <button @click="open({ kind: 'upstream', branch: b })"><Link />设置上游分支</button>
          <button v-if="repo.devBranch !== name" @click="confirm({ type: 'dev', name }, '设为开发主分支', '新工作树将从 ' + name + ' 创建，任务验收默认合回此分支。当前工作区保持不变。')"><Check />设为开发主分支</button>
          <button v-else @click="confirm({ type: 'dev', name: null }, '恢复自动探测', '清除项目指定的开发主分支设置。')"><FileDiff />恢复自动探测</button>
        </template>
        <hr />
        <button @click="copy(name)"><Copy />复制分支名称</button>
        <button v-if="local" :disabled="protectedBranch" :title="protectedBranch ? '开发主分支或占用中的分支受保护' : ''" @click="open({ kind: 'rename', branch: b })"><Pencil />重命名</button>
        <button class="gm-danger" :disabled="local && (current || protectedBranch)" @click="remove"><Trash2 />删除{{ local ? '本地' : '远程' }}分支</button>
      </template>
    </div>
  </div>
</template>

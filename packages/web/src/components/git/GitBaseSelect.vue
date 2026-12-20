<script setup lang="ts">
import { useGit } from './useGitManager.ts'
const base = defineModel<string>({ required: true })
const { locals, remotes, tags } = useGit()
defineProps<{ oid?: string | undefined }>()
</script>

<template>
  <select v-model="base" required>
    <option v-if="oid" :value="oid">指定提交 · {{ oid.slice(0, 12) }}</option>
    <optgroup v-for="group in [{ title: '本地分支', refs: locals }, { title: '远程分支', refs: remotes }, { title: '标签', refs: tags }]" :key="group.title" :label="group.title">
      <option v-for="r in group.refs" :key="r.ref" :value="r.ref">{{ r.kind === 'tag' ? 'Tag · ' : '' }}{{ r.name }}</option>
    </optgroup>
  </select>
</template>

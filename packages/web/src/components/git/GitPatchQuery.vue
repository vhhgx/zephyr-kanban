<script setup lang="ts">
import type { GitPatchQuery } from '@zephyr-kanban/core'
import GitPatch from './GitPatch.vue'
import { useGit, useQuery } from './useGitManager.ts'
const props = defineProps<{ query: GitPatchQuery }>()
const { repo, api } = useGit()
const { loading, data, error } = useQuery(
  () => ({ query: props.query, version: repo.value.version }),
  ({ query }, signal) => api.patch(query, signal),
)
</script>

<template>
  <div v-if="loading" class="gm-empty">读取差异…</div>
  <div v-else-if="error" role="alert" class="gm-hint gm-danger">{{ error }}</div>
  <GitPatch v-else-if="data" :value="data" :commit-oid="query.kind === 'commit' ? query.oid : undefined" :load="api.patch" />
</template>

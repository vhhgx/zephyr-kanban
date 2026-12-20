<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { GitBranch, GitMerge, FileDiff, FolderOpen } from '@lucide/vue'
import AcceptanceLaunch from '../detail/AcceptanceLaunch.vue'
import type { DeliveryPlan, OverviewRepository } from '@zephyr-kanban/core'
import { projectGit } from '../../api/git.ts'
import { useQuery } from '../git/useGitManager.ts'
import GitPatch from '../git/GitPatch.vue'

const props = defineProps<{ projectId: string; repo: OverviewRepository; plan: Extract<DeliveryPlan, { kind: 'branch' }> }>()
const emit = defineEmits<{ workspace: []; trees: []; stale: [] }>()
const target = computed(() => props.repo.workspaces.find(w => w.kind !== 'branch' && w.branch === props.plan.choice.target))
const expanded = ref(false)
const api = computed(() => projectGit(props.projectId, props.repo.id))
const { data, error, loading } = useQuery(
  () => expanded.value ? props.plan.choice : null,
  (choice, signal) => api.value.compare('refs/heads/' + choice.source, 'refs/heads/' + choice.target, signal),
)
watch(data, diff => {
  if (diff && (diff.sourceOid !== props.plan.choice.sourceOid || diff.targetOid !== props.plan.choice.targetOid)) emit('stale')
})
</script>

<template>
  <div class="pd-route">
    <div>
      <span class="pd-side"><GitBranch :size="15" />来源分支</span>
      <code>{{ plan.choice.source }}</code>
      <small :title="plan.choice.sourceOid">{{ plan.choice.sourceOid.slice(0,8) }}</small>
      <span class="pd-route-meta">{{ plan.ahead }} 个提交 · 改动 {{ plan.files }} 个文件<span v-if="plan.behind"> · 落后 {{ plan.behind }} 个提交</span></span>
      <button class="pd-link" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
        <FileDiff :size="14" />{{ expanded ? '收起差异' : '查看差异' }}
      </button>
    </div>
    <div>
      <span class="pd-side"><GitMerge :size="15" />合入目标</span>
      <code>{{ plan.choice.target }}</code>
      <small :title="plan.choice.targetOid">{{ plan.choice.targetOid.slice(0,8) }}</small>
      <span v-if="target" class="pd-route-meta">
        {{ target.kind === 'primary' ? '主目录' : '工作树' }}
        <template v-if="target.changes"> · {{ target.changes.total ? target.changes.total + ' 个未提交文件' : '工作区干净' }}</template>
      </span>
      <span v-else class="pd-route-meta">本地分支 · 未检出</span>
      <button v-if="target" class="pd-link" type="button" @click="target.kind === 'primary' ? $emit('workspace') : $emit('trees')">
        <FolderOpen :size="14" />{{ target.kind === 'worktree' ? '查看工作树' : target.changes?.total ? '查看改动' : '查看目录' }}
      </button>
    </div>
  </div>
  <AcceptanceLaunch v-if="!plan.error && !plan.trial" class="pd-test-run" :choice="plan.choice"
    :target="plan.launch ?? { id:projectId, repoId:repo.id, name:repo.name, path:repo.path }">
    <slot />
  </AcceptanceLaunch>
  <p v-if="plan.shared">{{ plan.shared + 1 }} 张卡共享此分支，需要全部通过验收。</p>
  <template v-if="expanded">
    <p v-if="loading" role="status">正在检查两个分支的差异…</p>
    <p v-else-if="error" role="alert" class="pd-danger">{{ error }}</p>
    <GitPatch v-else-if="data" :value="data" :load="api.patch" />
  </template>
</template>

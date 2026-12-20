<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUpRight, FolderOpen, GitBranch } from '@lucide/vue'
import type { MergeChoice, OverviewRepository } from '@zephyr-kanban/core'
import { api } from '../../api/client.ts'
import { cardCode } from '../../card-code.ts'
import { showToast } from '../../toast.ts'
import DeliveryApproval from '../detail/DeliveryApproval.vue'
import { submitDeliveryAction } from '../detail/submitDelivery.ts'
import { type Group } from './overview.ts'
import OverviewRoute from './OverviewRoute.vue'
import type { PinnedMerge } from '../git/useGitManager.ts'

const props = defineProps<{ projectId: string; repo: OverviewRepository; group: Group; guided?: PinnedMerge | undefined }>()
const emit = defineEmits<{ card: [id: string]; workspace: []; trees: []; busy: [value: boolean]; changed: [] }>()
const primary = computed(() => props.repo.workspaces[0]!)
const card = computed(() => props.group.card)
const id = computed(() => card.value.acceptanceId || card.value.id)
const confirmed = computed(() => card.value.phase === 'awaiting_merge')
const rejection = ref('')
const target = ref('')
const busy = ref(false)
const submitted = ref(false)
const error = ref('')

async function send(op: () => Promise<void>) {
  if (busy.value || submitted.value) return
  busy.value = true
  emit('busy', true)
  error.value = ''
  try {
    await op()
    // An accepted card may stay in the rendered snapshot until the next GET completes.
    submitted.value = true
    emit('changed')
  } catch (e) {
    error.value = e instanceof Error ? e.message : '处理失败，请重新检查'
  } finally {
    busy.value = false
    emit('busy', false)
  }
}
function submit(choice?: MergeChoice, previousOid?: string) {
  return send(() => submitDeliveryAction(id.value, confirmed.value, choice, previousOid))
}
function reject() {
  if (!rejection.value.trim() || confirmed.value) return
  return send(async () => {
    await api.reject(id.value, rejection.value.trim(), target.value || undefined)
    showToast('已驳回，可在卡片中查看返工进度', 'success')
  })
}
</script>

<template>
  <DeliveryApproval :id="id" v-model:rejection="rejection" v-model:target="target"
    :busy="busy || submitted" :confirmed="confirmed" :targets="group.children" :guided="guided"
    @submit="submit" @reopen="submit" @reject="reject">
    <template #heading>
      <button type="button" class="pd-card-title" :title="card.title" @click="$emit('card', card.id)">
        <code>{{ cardCode(card) }}</code><strong>{{ card.title }}</strong>
      </button>
      <slot name="tasks" />
      <button v-if="!confirmed" class="pd-link" type="button" @click="$emit('card', id)">
        验收详情<ArrowUpRight :size="13" />
      </button>
    </template>
    <template #guide><slot name="guide" /></template>
    <template #route="{ plan, invalidate }">
      <OverviewRoute :project-id="projectId" :repo="repo" :plan="plan" @stale="invalidate" @workspace="$emit('workspace')" @trees="$emit('trees')">
        <slot name="guide" />
      </OverviewRoute>
    </template>
    <template #direct="{ plan }">
      <div class="pd-route">
        <div>
          <span class="pd-side"><GitBranch :size="15" />直接开发</span>
          <code>{{ plan.branch || '当前目录' }}</code>
          <small v-if="primary.head && primary.branch === plan.branch" :title="primary.head">{{ primary.head.slice(0,8) }}</small>
          <span v-else />
          <span class="pd-route-meta">无需合并 · 验收后保留改动并复验</span>
          <button v-if="primary.changes" class="pd-link" type="button" @click="$emit('workspace')">
            <FolderOpen :size="14" />查看主目录
          </button>
        </div>
      </div>
      <p v-if="primary.changes?.total">主目录共 {{ primary.changes.total }} 个未提交文件，可能包含本卡以外的改动。</p>
    </template>
    <template #before-actions>
      <p v-if="busy || submitted" role="status">{{ busy ? '正在提交…' : '已提交，正在更新项目状态…' }}</p>
      <p v-else-if="error" role="alert" class="pd-danger">{{ error }}</p>
    </template>
  </DeliveryApproval>
</template>

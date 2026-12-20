<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { Check } from '@lucide/vue'
import type { AcceptanceTrial, LaunchStatus, OverviewCard } from '@zephyr-kanban/core'
import { matchesTrial } from '@zephyr-kanban/core/contracts/trial'
import { api } from '../../api/client.ts'
import { cardCode } from '../../card-code.ts'

const props = defineProps<{ cards: OverviewCard[]; service: LaunchStatus }>()
const emit = defineEmits<{ tested: [] }>()
const selected = ref('')
const trial = shallowRef<AcceptanceTrial>()
const done = ref(new Set<string>())
const error = ref('')
const saving = ref(false)

watch(selected, async (id, _previous, cleanup) => {
  trial.value = undefined
  error.value = ''
  if (!id) return
  const abort = new AbortController()
  cleanup(() => abort.abort())
  try {
    const plan = await api.deliveryPlan(id, abort.signal)
    if (abort.signal.aborted) return
    if (!plan?.trial || plan.error || !matchesTrial(plan.trial, props.service.workspace))
      throw new Error(plan?.error || '此卡的验收版本与联合预览不一致，请重新预检')
    trial.value = plan.trial
    if (plan.trial.receipt) done.value.add(id)
    else done.value.delete(id)
  } catch (e) {
    if (!abort.signal.aborted) error.value = e instanceof Error ? e.message : '读取验收标准失败'
  }
})

async function record() {
  const id = selected.value
  const run = props.service
  const active = trial.value
  if (!id || !active || !run.workspace || saving.value) return
  saving.value = true
  error.value = ''
  try {
    await api.recordTrial(id, { version:active.version, method:'launcher', workspaceId:run.workspace.id,
      serviceId:run.serviceId, startedAt:run.startedAt })
    done.value.add(id)
    emit('tested')
    selected.value = props.cards.find(c => c.acceptanceId && !done.value.has(c.acceptanceId))?.acceptanceId || ''
  } catch (e) { error.value = e instanceof Error ? e.message : '无法记录试用结果' }
  finally { saving.value = false }
}
</script>

<template>
  <section class="joint" aria-label="联合试用记录">
    <strong>逐卡核对</strong><span>试用后分别记录，稍后再逐项决定是否通过与合并。</span>
    <div>
      <button v-for="c in cards" :key="c.id" type="button" :aria-pressed="selected === c.acceptanceId"
        :disabled="saving" :title="c.title" @click="selected = selected === c.acceptanceId ? '' : c.acceptanceId!">
        <Check v-if="done.has(c.acceptanceId!)" :size="13" /> {{ cardCode(c) }}
      </button>
    </div>
    <p v-if="error" role="alert" class="pd-danger">{{ error }}</p>
    <template v-if="trial">
      <strong>{{ cards.find(c => c.acceptanceId === selected)?.title }}</strong>
      <ul><li v-for="(s,i) in trial.checks" :key="i">{{ s }}</li></ul>
      <p v-if="trial.receipt">本卡已有试用记录。</p>
      <button v-else type="button" class="button button-secondary" :disabled="saving" @click="record">
        {{ saving ? '记录中…' : '已试用，记录本卡' }}
      </button>
    </template>
    <p v-else-if="selected && !error" role="status">正在读取验收标准…</p>
    <p v-else-if="cards.every(c=>done.has(c.acceptanceId!))" role="status">所选需求已记录试用结果，可在下方逐项确认。</p>
  </section>
</template>

<style scoped>
.joint { padding:12px; border-radius:9px; background:var(--canvas); font-size:12px; line-height:1.6; overflow-wrap:anywhere; }
.joint span { color:var(--ink-muted); margin-left:10px; }
.joint > div { display:flex; flex-wrap:wrap; gap:6px; margin:8px 0; }
.joint > div button { background:var(--paper); padding:4px 9px; font:12px var(--font-mono); border:1px solid var(--line); border-radius:6px; }
.joint > div button[aria-pressed="true"] { border-color:var(--accent-dark); color:var(--accent-dark); }
.joint svg { color:var(--accent-dark); }
.joint ul { padding-left:18px; margin:4px 0 10px; max-height:150px; overflow:auto; }
</style>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Check, GitMerge, RefreshCw, RotateCcw } from '@lucide/vue'
import type { BranchMerge, Card, DeliveryPlan, MergeChoice, TrialReceipt } from '@zephyr-kanban/core'
import { api } from '../../api/client.ts'
import { cardCode } from '../../card-code.ts'
import MergeOptions from '../git/MergeOptions.vue'
import MergeImpact from '../git/MergeImpact.vue'
import AcceptanceLaunch from './AcceptanceLaunch.vue'
import AcceptanceTrial from './AcceptanceTrial.vue'
import type { PinnedMerge } from '../git/useGitManager.ts'

const props = defineProps<{
  id: string
  busy: boolean
  confirmed: boolean
  guided?: PinnedMerge | undefined
  note?: string | null | undefined
  targets: readonly Pick<Card, 'id' | 'type' | 'title' | 'cardNumber'>[]
}>()
const emit = defineEmits<{ reject: []; submit: [choice?: MergeChoice]; reopen: [choice: MergeChoice, previousOid: string] }>()
const rejection = defineModel<string>('rejection', { required: true })
const target = defineModel<string>('target', { required: true })
const plan = shallowRef<DeliveryPlan | null>(null)
const options = ref<BranchMerge>()
const error = ref('')
const loading = ref(false)
const revision = ref(0)
const rejecting = ref(false)
const needsTrial = computed(() => !!plan.value?.trial && !plan.value.trial.receipt && !props.confirmed)
function tried(receipt: TrialReceipt) {
  const current = plan.value
  if (current?.trial && current.trial.version === receipt.version)
    plan.value = { ...current, trial: { ...current.trial, receipt } }
}
const later = computed(() => !props.confirmed && options.value?.timing === 'manual')
const hold = computed(() => {
  const p = plan.value
  if (p?.kind !== 'branch') return ''
  if (props.confirmed && p.pending) return '请先验收同一分支上的其他 ' + p.pending + ' 张卡。'
  if (p.hold) return p.hold
  if (p.conflicts.length) return '请先解决分支冲突，更新后再合并。'
  if (options.value?.method === 'ff-only' && p.ahead && p.behind) return '分支已分叉，无法仅快进。可选择变基后合并。'
  return ''
})
const blocked = computed(() => props.busy || needsTrial.value || loading.value || !!error.value || !!plan.value?.error ||
  (!!hold.value && !later.value) || (props.confirmed && plan.value?.kind !== 'branch'))
const label = computed(() => {
  if (loading.value) return '预检中…'
  if (props.confirmed) return '确认合并'
  if (later.value) return '通过，暂不合并'
  const p = plan.value
  if (p?.kind === 'branch') return p.pending ? '通过，等待其余验收' : '验收并合并'
  return p?.kind === 'legacy' && p.automatic ? '通过并尝试合并' : '验收通过'
})

watch([() => props.id, () => props.confirmed, revision], async (_, __, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  loading.value = true
  error.value = ''
  plan.value = null
  options.value = undefined
  try {
    const next = await api.deliveryPlan(props.id, controller.signal)
    if (controller.signal.aborted) return
    const pin = props.guided
    if (pin && (next?.kind !== 'branch' || next.choice.source !== pin.source.name ||
        next.choice.target !== pin.target.name || next.choice.sourceOid !== pin.source.oid ||
        next.choice.targetOid !== pin.target.oid)) {
      error.value = '卡片版本与合并引导不一致，请回到上方重新预检。'
      return
    }
    plan.value = next
    if (next?.kind === 'branch') {
      const { timing, method, cleanup } = next.choice
      const defer = next.hold || next.conflicts.length || (method === 'ff-only' && next.ahead && next.behind)
      options.value = { timing: !props.confirmed && defer ? 'manual' : timing, method, cleanup }
    } else if (props.confirmed) error.value = '合并状态已变化，请刷新卡片。'
  } catch (e) {
    if (!controller.signal.aborted) error.value = e instanceof Error ? e.message : '读取合并信息失败'
  } finally { if (!controller.signal.aborted) loading.value = false }
}, { immediate: true })

function invalidate() {
  error.value = '预检后分支已变化，请重新检查合并。'
  plan.value = null
  options.value = undefined
}
function submit() {
  if (blocked.value) return
  if (plan.value?.kind === 'branch' && options.value) emit('submit', { ...plan.value.choice, ...options.value })
  else if (!props.confirmed) emit('submit')
}
</script>

<template>
  <section class="delivery-box" aria-label="验收与合并">
    <header>
      <slot name="heading">
        <GitMerge :size="15" /><strong>{{ confirmed ? '已验收 · 待合并' : '人工验收' }}</strong>
      </slot>
      <button class="icon-button" type="button" :aria-label="needsTrial ? '刷新验收状态' : '重新检查合并'"
        :title="needsTrial ? '刷新验收状态' : '重新检查合并'"
        :disabled="busy || loading" @click="revision++"><RefreshCw :size="14" /></button>
    </header>
    <p v-if="loading" role="status">检查分支和工作区…</p>
    <p v-else-if="error" class="warning" role="alert">{{ error }}</p>
    <AcceptanceTrial v-if="!confirmed && plan?.trial && plan.launch && !plan.error" :id="id" :key="plan.trial.version"
      :trial="plan.trial" :target="plan.launch" :disabled="busy" @tried="tried" @refresh="revision++">
      <slot v-if="plan.kind === 'branch'" name="guide" />
    </AcceptanceTrial>
    <strong v-if="!confirmed && plan?.trial?.receipt" class="decision-title"><span>2</span>{{ plan.kind === 'direct' ? '确认验收结果' : '确认验收与合并方式' }}</strong>
    <p v-if="plan && 'manualChecks' in plan && plan.manualChecks && !confirmed && !plan.trial?.receipt" class="warning">缺少自动验收命令，请按验收标准人工补验后再通过。</p>
    <template v-if="plan?.kind === 'branch' && options">
      <slot name="route" :plan="plan" :invalidate="invalidate">
        <div class="route">
          <span>源分支</span><code>{{ plan.choice.source }}</code><small :title="plan.choice.sourceOid">{{ plan.choice.sourceOid.slice(0,8) }}</small>
          <span>合入目标</span><code>{{ plan.choice.target }}</code><small :title="plan.choice.targetOid">{{ plan.choice.targetOid.slice(0,8) }}</small>
        </div>
        <p>{{ plan.files }} 个文件 · 领先 {{ plan.ahead }} 个提交<span v-if="plan.behind"> · 落后 {{ plan.behind }} 个提交</span>
          <span v-if="plan.shared"> · {{ plan.shared + 1 }} 张卡共享分支</span>
        </p>
        <AcceptanceLaunch v-if="plan.launch && !plan.error && !plan.trial" :target="plan.launch" :choice="plan.choice" :disabled="busy" />
      </slot>
      <MergeImpact v-if="plan.impact" :impact="plan.impact" />
      <MergeOptions v-if="!plan.error && !needsTrial" v-model="options" compact :confirmed="confirmed" :disabled="busy" />
      <p v-if="plan.error" class="warning" role="alert">{{ plan.error }}</p>
      <p v-else-if="needsTrial && hold" class="warning">合并前需处理 · {{ hold }}。可先试用本版。</p>
      <p v-else-if="hold" class="warning">{{ hold }}{{ later ? '。本次只验收。' : '' }}</p>
      <p v-else-if="confirmed && note">{{ note }}</p>
      <p v-if="plan.conflicts.length" class="warning">分支合并预计存在冲突 · {{ plan.conflicts.join('、') }}</p>
      <p v-if="plan.previousOid">上次验收版本 <code>{{ plan.previousOid.slice(0,8) }}</code> · 更新后请重新核对改动。</p>
      <p v-else-if="!plan.error && !needsTrial && later && !hold">通过后可从「待合并」继续合并。合并前无法发布。</p>
      <p v-else-if="!confirmed && plan.pending">还需 {{ plan.pending }} 张卡验收通过后才能合并。</p>
      <p v-else-if="!plan.error && !hold && !needsTrial">
        <template v-if="plan.inPlace">验证时可能临时切换分支，完成后切回 {{ plan.current }}。</template>
        <template v-else-if="plan.current && plan.current !== plan.choice.target">在临时工作树合并，主目录保留在 {{ plan.current }}。</template>
        {{ !plan.ahead ? '目标已包含全部提交，将重新验证。' : options.method === 'ff-only' ? '验证后仅快进，分叉时停止。' : plan.behind ? '变基会改写源分支提交，验证后生成合并记录。' : '验证后生成一条合并记录。' }}只更新本地，不推送。
      </p>
    </template>
    <template v-else-if="plan?.kind === 'direct'">
      <slot name="direct" :plan="plan">
        <p>直接在 <code>{{ plan.branch || '项目目录' }}</code> 开发，无需合并。通过后保留当前改动并复验。</p>
      </slot>
      <p v-if="plan.error" class="warning" role="alert">{{ plan.error }}</p>
    </template>
    <template v-else-if="plan?.kind === 'legacy'">
      <div class="route legacy">
        <span>源分支</span><code>{{ plan.branch }}</code>
        <span>合入目标</span><code>{{ plan.target || '目标未设置' }}</code>
      </div>
      <p>{{ plan.automatic ? '验收后尝试合并并移除工作树，遇到冲突时保留。' : '验收后保留工作树，请在 Git 管理中手动合并。' }}</p>
    </template>
    <p v-else-if="!loading && !error">本次验收没有关联的合并计划。</p>
    <slot name="before-actions" />
    <template v-if="rejecting">
      <label v-if="targets.length">返工对象
        <select v-model="target" :disabled="busy">
          <option value="">根据意见自动定位</option>
          <option v-for="card in targets" :key="card.id" :value="card.id">{{ cardCode(card) }} · {{ card.title }}</option>
        </select>
      </label>
      <textarea v-model="rejection" :disabled="busy" rows="3" aria-label="返工意见" placeholder="说明需要修改的问题" />
      <div class="delivery-buttons">
        <button class="button" type="button" :disabled="busy" @click="rejecting = false">取消</button>
        <button class="button button-danger" type="button" :disabled="busy || !rejection.trim()" @click="emit('reject')">确认驳回</button>
      </div>
    </template>
    <div v-else class="delivery-buttons">
      <p v-if="needsTrial" class="next-step">发现问题可直接返工。</p>
      <button v-if="!confirmed" class="button" type="button" :disabled="busy" @click="rejecting = true"><RotateCcw :size="14" />驳回返工</button>
      <button v-if="plan?.kind === 'branch' && plan.previousOid" class="button button-primary" type="button" :disabled="busy || loading"
        @click="emit('reopen', plan.choice, plan.previousOid)"><RefreshCw :size="15" />重新发起验收</button>
      <button v-else-if="!needsTrial" class="button button-primary" type="button" :disabled="blocked" @click="submit"><Check :size="15" />{{ error ? '需重新预检' : label }}</button>
    </div>
  </section>
</template>

<style scoped>
.delivery-box { display: grid; gap: 9px; grid-template-columns: minmax(0,1fr); padding: 13px 15px 15px; margin: 0; background: var(--canvas); border: 1px solid var(--line); border-radius: 12px; color: var(--ink); font-size: 13px; }
.delivery-box header, .delivery-buttons { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
.delivery-box header > svg { color: var(--accent-dark); }
.delivery-box .icon-button { margin-left: auto; width: 25px; height: 25px; }
.delivery-box code { font: 500 12px/1.5 var(--font-mono); color: var(--ink); overflow-wrap: anywhere; }
.delivery-box .route {
  display: grid; grid-template-columns: auto minmax(0,1fr) auto; gap: 5px 10px; align-items: baseline;
  color: var(--ink-muted); font-size: 12px;
}
.delivery-box .route.legacy { grid-template-columns: auto minmax(0,1fr); }
.delivery-box .route small { font: 11px var(--font-mono); }
.delivery-box p { color: var(--ink-muted); font-size: 12px; margin: 0; overflow-wrap: anywhere; line-height: 1.55; }
.delivery-box .warning { color: #905511; }
.delivery-buttons { justify-content: flex-end; margin-top: 2px; }
.next-step { margin-right:auto !important; }
.decision-title { display:flex; align-items:center; gap:6px; font-size:13px; margin-top:4px; }
.decision-title span { display:inline-grid; place-items:center; width:18px; height:18px; border-radius:50%; background:var(--accent-dark); color:white; font:500 11px var(--font-mono); }
.delivery-buttons .button { min-height: 32px; font-size: 12px; padding: 5px 11px; }
.delivery-box label { display: grid; gap: 5px; font-size: 12px; min-width: 0; }
.delivery-box label select, .delivery-box textarea { width: 100%; min-width: 0; font-size: 13px; padding: 8px; color: var(--ink); background: var(--paper); border: 1px solid var(--line-strong); border-radius: 7px; }
</style>

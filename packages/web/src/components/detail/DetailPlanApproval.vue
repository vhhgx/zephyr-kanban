<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Check, FileCode2, GitBranch, ShieldAlert } from '@lucide/vue'
import type { Step } from '@zephyr-kanban/core'
import type { PendingPlan, PlanDecision } from '../../api/client.ts'

const props = defineProps<{ plan: PendingPlan | null; reason: string; busy: boolean }>()
const emit = defineEmits<{ decide: [decision: PlanDecision]; reload: [] }>()
const region = ref<HTMLElement>()
const rejecting = ref(false)
const feedback = ref('')
// 父组件以计划时间为 key，刷新同一版本时保留尚未提交的编辑。
const steps = ref<Step[]>((props.plan?.steps ?? []).map(step => ({ ...step, scope: [...step.scope], dependsOn: [...step.dependsOn] })))
const files = computed(() => [...new Set(steps.value.flatMap(step => step.scope))])
const changed = computed(() => JSON.stringify(steps.value) !== JSON.stringify(props.plan?.steps))
const valid = computed(() => steps.value.length > 0 && steps.value.every(step =>
  step.instruction.trim() && (props.plan?.mode === 'Solo' || step.scope.length)))
const agents = computed(() => [...new Set(steps.value.map(step => step.adapter))].join('、'))

function lines(event: Event) {
  return (event.target as HTMLTextAreaElement).value.split('\n').map(line => line.trim()).filter(Boolean)
}

function approve() {
  if (!valid.value || props.busy) return
  emit('decide', changed.value ? { action: 'approve', steps: steps.value } : { action: 'approve' })
}

onMounted(() => region.value?.scrollIntoView?.({ block: 'nearest' }))
</script>

<template>
  <section ref="region" class="detail-plan" data-detail-section="plan" aria-label="计划待审批">
    <header>
      <h3><ShieldAlert :size="16" />计划待审批</h3>
      <span v-if="reason && reason !== '计划待审批'">{{ reason }}</span>
    </header>
    <template v-if="plan && steps.length">
      <div class="plan-context">
        <span>{{ plan.mode }} · {{ agents }}</span>
        <span><GitBranch :size="13" />{{ plan.workspace }} {{ plan.branch }}</span>
      </div>
      <div class="plan-files">
        <strong>影响文件（{{ files.length }}）</strong>
        <div v-for="file in files" :key="file">
          <FileCode2 :size="13" /><code>{{ file }}</code>
          <span v-if="plan.sensitiveFiles?.includes(file)" class="sensitive">敏感路径</span>
          <span v-if="plan.extraFiles?.includes(file)" class="sensitive">新增范围</span>
        </div>
        <span v-if="!files.length">未指定文件，请核对执行步骤。</span>
      </div>
      <details>
        <summary>查看或编辑执行步骤（{{ steps.length }}）</summary>
        <fieldset v-for="step in steps" :key="step.key" :disabled="busy">
          <legend>{{ step.key }} · {{ step.role }} · {{ step.adapter }} {{ step.model }}</legend>
          <label>步骤说明<textarea v-model="step.instruction" rows="4" /></label>
          <label>文件范围（每行一项）<textarea :value="step.scope.join('\n')" rows="3" @change="step.scope = lines($event)" /></label>
          <template v-if="steps.length > 1">
            <label>依赖步骤（每行一个编号）<textarea :value="step.dependsOn.join('\n')" rows="2" @change="step.dependsOn = lines($event)" /></label>
            <label><input v-model="step.parallel" type="checkbox" /> 允许并行</label>
          </template>
        </fieldset>
      </details>
      <template v-if="rejecting">
        <textarea v-model="feedback" aria-label="驳回意见" placeholder="说明计划需要如何修改" :disabled="busy" rows="2" />
        <div class="actions">
          <button type="button" class="button button-secondary" :disabled="busy" @click="rejecting = false">取消</button>
          <button type="button" class="button reject" :disabled="busy || !feedback.trim()" @click="emit('decide', { action: 'reject', text: feedback.trim() })">确认驳回</button>
        </div>
      </template>
      <div v-else class="actions">
        <button v-if="plan.mode === 'Lead' && !changed" type="button" class="button button-secondary" :disabled="busy" @click="emit('decide', { action: 'solo' })">改为 Solo 并批准</button>
        <button type="button" class="button button-secondary" :disabled="busy" @click="rejecting = true">驳回</button>
        <button type="button" class="button button-primary" :disabled="busy || !valid" @click="approve">
          <Check :size="14" />{{ changed ? '批准修改后的计划' : '批准并继续' }}
        </button>
      </div>
    </template>
    <template v-else>
      <span>暂时无法读取计划，请刷新后再审批。</span>
      <button type="button" class="button button-secondary" :disabled="busy" @click="emit('reload')">刷新计划</button>
    </template>
  </section>
</template>

<style scoped>
.detail-plan {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 13px;
  border: 1px solid #efdbb4;
  border-radius: 12px;
  background: #fffbf3;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
header, h3, .plan-context, .plan-context span, .actions, .plan-files div {
  display: flex;
  align-items: center;
  gap: 6px;
}
header, .plan-context, .actions { flex-wrap: wrap; }
header { justify-content: space-between; color: #914507; }
h3 { margin: 0; font-size: 13px; font-weight: 600; }
header span, .sensitive { padding: 2px 7px; border-radius: 6px; background: #ffedcf; }
.sensitive { flex: none; color: #914507; font-size: 11px; }
.plan-context { color: var(--ink-muted); column-gap: 12px; }
svg { flex: none; }
.plan-files { display: grid; gap: 4px; }
.plan-files div { color: var(--ink-muted); }
code { font: 12px/1.5 var(--font-mono); color: var(--ink); }
details { border-block: 1px solid #f0e4cc; }
summary { padding: 8px 0; cursor: pointer; color: var(--ink-muted); }
fieldset { display: grid; gap: 6px; padding: 4px 0 10px; min-width: 0; margin: 0; border: 0; }
legend { font-weight: 600; }
textarea { display: block; margin-top: 3px; padding: 8px; width: 100%; min-width: 0; resize: vertical; font: 13px/1.5 var(--font-sans); }
.actions { justify-content: flex-end; }
.actions .button { font-size: 12px; min-height: 30px; padding: 5px 9px; }
.reject { background: #ffe7e5; color: #a42b23; }
</style>

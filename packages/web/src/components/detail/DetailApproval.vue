<script setup lang="ts">
import { Check, CircleDot, FileText, RotateCcw } from '@lucide/vue'

defineProps<{
  showProjectActive: boolean
  /** 本卡所属项目是否为当前默认项目（决定「设为默认项目」按钮的禁用态）。 */
  isDefaultProject: boolean
  canReview: boolean
  isAcceptance: boolean
  canConvertRequirement: boolean
  busy: boolean
}>()
const emit = defineEmits<{
  'set-active': []
  reject: []
  approve: []
  'convert-document': []
}>()

const rejection = defineModel<string>('rejection', { required: true })

function setActive(): void {
  emit('set-active')
}

function reject(): void {
  emit('reject')
}

function approve(): void {
  emit('approve')
}

function convertDocument(): void {
  emit('convert-document')
}
</script>

<template>
            <section v-if="showProjectActive" class="approval-section project-active-section">
              <h3><CircleDot :size="14" /> 默认项目</h3>
              <p class="muted-copy">多项目并行运行，此设置只决定新建卡片与终端的归属兜底;项目概览即本浮窗。</p>
              <button class="button button-primary" type="button" :disabled="isDefaultProject" @click="setActive">
                <CircleDot :size="16" /> {{ isDefaultProject ? '当前默认项目' : '设为默认项目' }}
              </button>
            </section>
            <section v-if="canReview" class="approval-section">
              <h3>{{ isAcceptance ? '人工验收' : '文档审阅' }}</h3>
              <textarea v-model="rejection" rows="3" placeholder="驳回时填写返工意见" />
              <div class="approval-actions">
                <button class="button button-danger" type="button" :disabled="busy" @click="reject"><RotateCcw :size="17" /> 驳回返工</button>
                <button class="button button-primary" type="button" :disabled="busy" @click="approve"><Check :size="18" /> {{ isAcceptance ? '验收通过' : '审阅通过' }}</button>
              </div>
            </section>
            <section v-if="canConvertRequirement" class="approval-section requirement-convert-section">
              <h3>需求文档</h3>
              <p class="muted-copy">确认整理内容后，将需求卡固化并创建文档审阅卡。</p>
              <button class="button button-primary" type="button" :disabled="busy" @click="convertDocument"><FileText :size="16" /> 转换为需求文档</button>
            </section>
</template>

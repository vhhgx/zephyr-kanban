<script setup lang="ts">
import { Check, FileText, RotateCcw } from '@lucide/vue'

defineProps<{
  canReview: boolean
  canConvertRequirement: boolean
  busy: boolean
}>()
const emit = defineEmits<{
  reject: []
  approve: []
  'convert-document': []
}>()

const rejection = defineModel<string>('rejection', { required: true })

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
            <section v-if="canReview" class="approval-section">
              <h3>文档审阅</h3>
              <textarea v-model="rejection" rows="3" placeholder="驳回时填写返工意见" />
              <div class="approval-actions">
                <button class="button button-danger" type="button" :disabled="busy" @click="reject"><RotateCcw :size="17" /> 驳回返工</button>
                <button class="button button-primary" type="button" :disabled="busy" @click="approve"><Check :size="18" /> 审阅通过</button>
              </div>
            </section>
            <section v-if="canConvertRequirement" class="approval-section requirement-convert-section">
              <h3>需求文档</h3>
              <p class="muted-copy">确认整理内容后，将需求卡固化并创建文档审阅卡。</p>
              <button class="button button-primary" type="button" :disabled="busy" @click="convertDocument"><FileText :size="16" /> 转换为需求文档</button>
            </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Check, MessageCircleQuestion, Send } from '@lucide/vue'

const props = defineProps<{
  question: string
  options: readonly string[]
  busy: boolean
}>()
const emit = defineEmits<{ answer: [text: string] }>()
const region = ref<HTMLElement | null>(null)
const selected = ref('')
const draft = ref('')
const choices = computed(() => [...new Set(props.options.map(option => option.trim()).filter(Boolean))])
const answer = computed(() => [selected.value, draft.value.trim()].filter(Boolean).join('\n'))

function submit() {
  if (answer.value && !props.busy) emit('answer', answer.value)
}

onMounted(() => {
  region.value?.scrollIntoView?.({ block: 'nearest' })
})
</script>

<template>
  <section ref="region" class="detail-answer" data-detail-section="answer" aria-label="待回答">
    <h3><MessageCircleQuestion :size="16" />待回答</h3>
    <p>{{ question }}</p>
    <div v-if="choices.length" class="answer-options" role="group" aria-label="回答选项">
      <button
        v-for="option in choices"
        :key="option"
        type="button"
        :aria-pressed="selected === option"
        :disabled="busy"
        @click="selected = selected === option ? '' : option"
      >
        <Check v-if="selected === option" :size="14" />{{ option }}
      </button>
    </div>
    <textarea
      v-model="draft"
      aria-label="回答"
      :placeholder="selected ? '补充说明（可选）' : choices.length ? '选择上方选项，或直接输入回答' : '输入回答'"
      :disabled="busy"
      rows="2"
    />
    <button type="button" class="button button-primary" :disabled="busy || !answer" @click="submit">
      <Send :size="14" />提交并继续
    </button>
  </section>
</template>

<style scoped>
.detail-answer {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid rgba(var(--rgb-req), .22);
  background: rgba(var(--rgb-req), .045);
  overflow-wrap: anywhere;
}
h3, p { margin: 0; font-size: 13px; }
h3 { display: flex; align-items: center; gap: 6px; color: #1d4ed8; font-weight: 600; }
p { line-height: 1.65; white-space: pre-wrap; }
.answer-options { display: flex; flex-wrap: wrap; gap: 6px; }
.answer-options button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--paper);
  text-align: left;
  font-size: 12px;
  cursor: pointer;
  white-space: pre-wrap;
}
.answer-options button:hover, .answer-options button[aria-pressed=true] {
  border-color: var(--c-req);
  color: #1d4ed8;
  background: #eaf2ff;
}
textarea { min-width: 0; width: 100%; resize: vertical; padding: 9px 10px; }
.button { justify-self: end; }
</style>

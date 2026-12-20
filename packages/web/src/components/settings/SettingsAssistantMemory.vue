<script setup lang="ts">
import { ref, watch } from 'vue'
import type { GlobalSettings } from '@zephyr-kanban/core'

type Memory = GlobalSettings['assistantMemory']
const props = defineProps<{
  value: Memory
  projectScope: boolean
  saving: boolean
  isolation: boolean | undefined
}>()
const emit = defineEmits<{ save: [value: Memory] }>()
const fields = [
  { key: 'reserveMB', label: '系统预留内存', min: 256 },
  { key: 'maxMB', label: '单轮内存上限', min: 512 },
] as const
const error = ref('')
watch(() => [props.value, props.projectScope], () => { error.value = '' })

function change(key: 'reserveMB' | 'maxMB', event: Event) {
  const input = event.target as HTMLInputElement
  const next = input.valueAsNumber
  // Keep the saved value visible until the update succeeds.
  input.value = String(props.value[key])
  if (!Number.isInteger(next) || next < Number(input.min) || next > Number(input.max)) {
    error.value = '请输入 ' + input.min + ' 至 ' + input.max + ' 之间的整数，单位为 MiB。'
    return
  }
  error.value = ''
  if (next !== props.value[key]) emit('save', { ...props.value, [key]: next })
}
</script>

<template>
  <section id="sec-assistant-memory" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <div class="sc-title-line">
          <h3>AI 助手内存保护</h3>
          <span v-if="projectScope" class="sc-tag sc-tag-inherit">仅全局可改</span>
        </div>
        <p>适用于本机 CLI 的新对话和后续回复，从下一轮生效。</p>
      </div>
      <button
        type="button" class="sc-switch" role="switch" aria-label="AI 助手内存保护"
        :aria-checked="value.enabled" :disabled="projectScope || saving"
        @click="emit('save', { ...value, enabled: !value.enabled })"
      />
    </div>
    <div class="sc-card-body padded">
      <div class="memory-fields">
        <label v-for="field in fields" :key="field.key" class="sc-control">
          <span class="sc-title">{{ field.label }}</span>
          <span class="sc-input-unit-wrap">
            <input class="sc-input" type="number" :aria-label="field.label" :min="field.min" max="1048576"
              :value="value[field.key]" :disabled="!value.enabled || projectScope || saving || (field.key === 'maxMB' && !isolation)"
              @change="change(field.key, $event)" @keydown.enter.prevent="($event.target as HTMLInputElement).blur()" />
            <span class="sc-input-unit">MiB</span>
          </span>
        </label>
      </div>
      <p v-if="error" role="alert" class="sc-field-feedback err">{{ error }}</p>
      <div class="sc-desc">
        <template v-if="!value.enabled">保护已关闭。助手运行大型构建或模拟器时，可能耗尽系统内存。</template>
        <template v-else>
          扣除预留后不足 512 MiB 时，保留草稿，暂不发送。
          <template v-if="isolation">助手和子进程共用额度，启动时按可用内存下调。超限只停止本轮。</template>
          <span v-else-if="isolation === false" class="sc-field-feedback">当前主机仅支持启动前检查，无法限制运行中的进程。</span>
          <span v-else>正在检测主机支持情况…</span>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.memory-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  gap: 14px 20px;
}
#sec-assistant-memory .sc-card-head-text { flex: 1 1 180px; }
#sec-assistant-memory .sc-desc { margin: 0; }
</style>

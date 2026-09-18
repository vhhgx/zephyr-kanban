<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Bot, ScanSearch, X } from '@lucide/vue'
import type { AgentRunOptions, Project, ProjectReviewScope } from '@zephyr-kanban/core'
import { api, type RuntimeInfo } from '../api/client.ts'
import { adapterName, adapterSelectOptions, permissionSelectOptions, preferredPermissionMode } from '../agent-options.ts'
import AppSelect from './AppSelect.vue'

const props = defineProps<{
  project: Project
  startReview?: (options: AgentRunOptions) => Promise<void>
}>()
const emit = defineEmits<{ cancel: []; confirm: [options: AgentRunOptions] }>()
const REVIEW_SCOPES: readonly ProjectReviewScope[] = ['architecture', 'bugs', 'dependencies', 'tests']
const runtime = ref<RuntimeInfo | null>(null)
const adapterType = ref('')
// 多模型交叉审查：勾选 2~3 个模型并行审计，再由仲裁模型综合出唯一结论。
const crossCheckTypes = ref<string[]>([])
const arbiterAdapter = ref('')
const permissionMode = ref('')
const reviewScope = ref<ProjectReviewScope[]>([...REVIEW_SCOPES])
const error = ref<string | null>(null)
const busy = ref(false)
const adapter = computed(() => runtime.value?.adapters.find(item => item.type === adapterType.value) ?? null)
const adapterOptions = computed(() => adapterSelectOptions(runtime.value))
const permissionOptions = computed(() => permissionSelectOptions(adapter.value))
const availableAdapters = computed(() => (runtime.value?.adapters ?? []).filter(item => item.available))
const crossCheckEnabled = computed(() => crossCheckTypes.value.length >= 2)
const arbiterOptions = computed(() => adapterSelectOptions(runtime.value).filter(option => crossCheckTypes.value.includes(option.value)))
const estimatedCalls = computed(() => crossCheckEnabled.value ? crossCheckTypes.value.length + 1 : 1)

function toggleCrossCheck(type: string): void {
  if (busy.value) return
  const next = crossCheckTypes.value.includes(type)
    ? crossCheckTypes.value.filter(item => item !== type)
    : crossCheckTypes.value.length >= 3 ? crossCheckTypes.value : [...crossCheckTypes.value, type]
  crossCheckTypes.value = next
  if (!next.includes(arbiterAdapter.value)) arbiterAdapter.value = next[0] ?? ''
}

watch(adapter, value => {
  if (value !== null && !value.permissionModes.includes(permissionMode.value)) {
    permissionMode.value = preferredPermissionMode(value, 'review')
  }
})

onMounted(async () => {
  try {
    runtime.value = await api.runtime()
    adapterType.value = runtime.value.adapters.find(item => item.available && item.type === runtime.value?.defaultAdapter)?.type
      ?? runtime.value.adapters.find(item => item.available)?.type
      ?? runtime.value.adapters[0]?.type
      ?? ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取 Agent 配置'
  }
})

async function confirm(): Promise<void> {
  if (busy.value) return
  const options: AgentRunOptions = {
    ...(adapterType.value ? { adapterType: adapterType.value } : {}),
    ...(permissionMode.value && permissionMode.value !== 'default' && !crossCheckEnabled.value ? { permissionMode: permissionMode.value } : {}),
    reviewScope: reviewScope.value,
    ...(crossCheckEnabled.value
      ? {
          adapterTypes: [...crossCheckTypes.value],
          ...(arbiterAdapter.value === '' ? {} : { arbiterAdapter: arbiterAdapter.value }),
        }
      : {}),
  }
  if (props.startReview === undefined) {
    emit('confirm', options)
    return
  }
  busy.value = true
  error.value = null
  try {
    await props.startReview(options)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '项目审查启动失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('cancel') }" :close-on-interact-outside="false">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner execution-launch-positioner" @click.self="!busy && emit('cancel')">
        <Dialog.Content class="dialog-content project-review-dialog">
          <header class="dialog-header">
            <div><span class="eyebrow">PROJECT REVIEW</span><Dialog.Title>审查 {{ project.name }}</Dialog.Title></div>
            <button class="icon-button" type="button" aria-label="取消审查" title="关闭" :disabled="busy" @click="emit('cancel')"><X :size="18" /></button>
          </header>
          <div class="dialog-body">
          <div class="execution-target"><Bot :size="19" /><span><strong>{{ project.name }}</strong><small>cwd: {{ project.path }}</small></span></div>
          <p v-if="error" class="inline-error">{{ error }}</p>
          <div class="form-grid">
            <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" :disabled="busy" aria-label="CLI Agent" /></label>
            <label v-if="!crossCheckEnabled">权限模式<AppSelect v-model="permissionMode" :options="permissionOptions" :disabled="busy" aria-label="权限模式" /></label>
            <div v-else class="review-silent-note">交叉审查中每个模型自动使用静默只读档，不会在执行中向你请求权限。</div>
          </div>
          <section class="cross-check">
            <p class="section-kicker">多模型交叉审查</p>
            <p class="cross-check-hint">勾选 2~3 个模型并行只读审计，再由仲裁模型综合出唯一结论；只有综合结果会生成缺陷卡。预计调用 {{ estimatedCalls }} 次（{{ crossCheckTypes.length }} 次审计 + 1 次仲裁）。</p>
            <div class="cross-check-models">
              <button
                v-for="item in availableAdapters"
                :key="item.type"
                type="button"
                :disabled="busy"
                :class="{ active: crossCheckTypes.includes(item.type) }"
                @click="toggleCrossCheck(item.type)"
              >{{ adapterName(item.type) }}<small>{{ item.version ?? '' }}</small></button>
            </div>
            <label v-if="crossCheckEnabled" class="cross-check-arbiter">仲裁模型<AppSelect v-model="arbiterAdapter" :options="arbiterOptions" :disabled="busy" aria-label="仲裁模型" /></label>
          </section>
          <fieldset class="review-scope"><legend>审查范围</legend>
            <label><input v-model="reviewScope" type="checkbox" value="architecture" :disabled="busy" /> 项目用途与架构</label>
            <label><input v-model="reviewScope" type="checkbox" value="bugs" :disabled="busy" /> 缺陷与风险</label>
            <label><input v-model="reviewScope" type="checkbox" value="dependencies" :disabled="busy" /> 依赖与安全</label>
            <label><input v-model="reviewScope" type="checkbox" value="tests" :disabled="busy" /> 测试与交付基线</label>
          </fieldset>
          </div>
          <footer class="dialog-actions">
            <button class="button button-secondary" type="button" :disabled="busy" @click="emit('cancel')">取消</button>
            <button class="button button-primary" type="button" :disabled="busy || !adapter?.available || reviewScope.length === 0" @click="confirm"><ScanSearch :size="16" /> {{ busy ? '正在启动审查…' : crossCheckEnabled ? `开始交叉审查（${estimatedCalls} 次调用）` : '开始审查' }}</button>
          </footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

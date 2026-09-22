<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Bot, FolderOpen, FolderPlus, ScanSearch } from '@lucide/vue'
import { api, type RuntimeInfo } from '../api/client.ts'
import type { ProjectReviewScope } from '@zephyr-kanban/core'
import { useAgentSelection } from '../agent-selection.ts'
import BaseDialog from './BaseDialog.vue'
import AppSelect from './AppSelect.vue'
import DirectoryPickerDialog from './DirectoryPickerDialog.vue'

export interface ProjectWizardInput {
  readonly name: string
  readonly path: string
  readonly startReview: boolean
  readonly adapterType?: string
  readonly permissionMode?: string
  readonly reviewScope: readonly ProjectReviewScope[]
}

export type ProjectWizardStage = 'registering' | 'registered' | 'starting-review'

const props = defineProps<{
  createProject: (input: ProjectWizardInput, onStage?: (stage: ProjectWizardStage) => void) => Promise<void>
  /* 由外部入口（如项目列的「添加项目」卡片）控制打开时，隐藏组件自带的触发按钮。 */
  hideTrigger?: boolean
}>()
const open = defineModel<boolean>('open', { default: false })
const pathInput = ref('')
const pickerOpen = ref(false)
const name = ref('')
// 名称默认跟随目录路径的最后一段；用户手动改过就不再覆盖。
const nameTouched = ref(false)
const runtime = ref<RuntimeInfo | null>(null)
const reviewScope = ref<ProjectReviewScope[]>(['architecture', 'bugs', 'dependencies', 'tests'])
const busy = ref(false)
const error = ref<string | null>(null)
const stage = ref<ProjectWizardStage | null>(null)

const { adapterType, permissionMode, adapter, adapterOptions, permissionOptions } = useAgentSelection(runtime, 'review')

/**
 * 路径只有一个来源：输入框。选择器确认时把结果写进来，手输也写进同一处——
 * 若另存一份「已选路径」并让它优先，手输就会被静默忽略。
 */
const effectivePath = computed(() => pathInput.value.trim())
const canSubmit = computed(() => effectivePath.value !== '' && name.value.trim() !== '')

function basename(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? 'project'
}

/** 路径变化后同步项目名；用户手动改过名称就不再覆盖。 */
function syncNameFromPath(path: string): void {
  const trimmed = path.trim()
  if (nameTouched.value || trimmed === '') return
  name.value = basename(trimmed)
}

async function initialize(): Promise<void> {
  if (!open.value) return
  busy.value = true
  error.value = null
  stage.value = null
  try {
    const [directories, runtimeInfo] = await Promise.all([api.directories(), api.runtime()])
    pathInput.value = directories.path
    runtime.value = runtimeInfo
    adapterType.value = runtimeInfo.adapters.find(item => item.available && item.type === runtimeInfo.defaultAdapter)?.type
      ?? runtimeInfo.adapters.find(item => item.available)?.type
      ?? runtimeInfo.adapters[0]?.type
      ?? ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取本机目录'
  } finally { busy.value = false }
}

watch(open, value => { if (value) void initialize() })

function pickPath(path: string): void {
  pathInput.value = path
  syncNameFromPath(path)
}

function reset(): void {
  pathInput.value = ''
  pickerOpen.value = false
  name.value = ''
  nameTouched.value = false
  reviewScope.value = ['architecture', 'bugs', 'dependencies', 'tests']
  error.value = null
}

async function submit(startReview: boolean): Promise<void> {
  if (busy.value || !canSubmit.value) return
  busy.value = true
  error.value = null
  const path = effectivePath.value
  if (!nameTouched.value) name.value = basename(path)
  try {
    await props.createProject({
      name: name.value.trim(),
      path,
      startReview,
      ...(adapterType.value ? { adapterType: adapterType.value } : {}),
      ...(permissionMode.value && permissionMode.value !== 'default' ? { permissionMode: permissionMode.value } : {}),
      reviewScope: reviewScope.value,
    }, nextStage => { stage.value = nextStage })
    open.value = false
    reset()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '项目接入失败'
  } finally {
    busy.value = false
  }
}

const stageLabel: Record<ProjectWizardStage, string> = {
  registering: '正在登记项目…',
  registered: '项目已登记，继续配置…',
  'starting-review': '正在启动 AI 审查…',
}
</script>

<template>
  <BaseDialog
    v-model:open="open"
    :lazy-mount="true"
    :unmount-on-exit="true"
    eyebrow="PROJECT INTAKE"
    title="接入并审查项目"
    content-class="project-wizard"
    :close-disabled="busy"
    :can-close="() => !busy"
  >
    <template #trigger>
      <Dialog.Trigger v-if="!hideTrigger" class="button button-primary"><FolderPlus :size="16" /> 添加项目</Dialog.Trigger>
    </template>
    <p v-if="stage" class="wizard-stage" aria-live="polite">{{ stageLabel[stage] }}</p>
    <p v-if="error" class="inline-error wizard-error">{{ error }}<span class="wizard-retry-hint">项目已登记的步骤会被复用，可以直接重试。</span></p>

    <!-- 模块顺序与间距照抄原型：字段组(= .form-group) → 虚线分隔 → CLI AGENT 区块 → 两个 .m-panel。 -->
    <div class="wizard-single">
      <section class="wizard-section">
        <p class="section-kicker">项目目录</p>
        <div class="directory-field">
          <input
            v-model="pathInput"
            autocomplete="off"
            spellcheck="false"
            aria-label="项目目录"
            placeholder="选择或输入项目根目录的绝对路径"
            @change="syncNameFromPath(pathInput)"
          />
          <button class="button button-secondary" type="button" @click="pickerOpen = true"><FolderOpen :size="16" /> 浏览</button>
        </div>
      </section>

      <section class="wizard-section">
        <p class="section-kicker">项目名称</p>
        <input v-model="name" class="wizard-name-input" maxlength="120" placeholder="默认取目录名" @input="nameTouched = true" />
      </section>

      <section class="wizard-section">
        <p class="section-kicker">文档位置</p>
        <p class="rule-hint">项目文档默认放在项目仓库根的 <code>docs/</code> 目录，创建后可在「文档审阅」面板追加或移除位置。</p>
      </section>

      <div class="wizard-divider"></div>

      <p class="wizard-group-header">CLI AGENT 与审查范围</p>

      <div class="form-grid">
        <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="CLI Agent" /></label>
        <label>权限模式<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限模式" /></label>
      </div>

      <div class="wizard-panel">
        <p class="wizard-panel-title">审查范围</p>
        <div class="wizard-check-grid">
          <label class="custom-cb-wrapper"><input v-model="reviewScope" type="checkbox" value="architecture" /><span class="cb-box"></span><span class="cb-text">项目用途与架构</span></label>
          <label class="custom-cb-wrapper"><input v-model="reviewScope" type="checkbox" value="bugs" /><span class="cb-box"></span><span class="cb-text">缺陷与风险</span></label>
          <label class="custom-cb-wrapper"><input v-model="reviewScope" type="checkbox" value="dependencies" /><span class="cb-box"></span><span class="cb-text">依赖与安全</span></label>
          <label class="custom-cb-wrapper"><input v-model="reviewScope" type="checkbox" value="tests" /><span class="cb-box"></span><span class="cb-text">测试与交付基线</span></label>
        </div>
      </div>

      <div class="wizard-panel wizard-agent-card">
        <span class="wizard-agent-badge"><Bot :size="18" /></span>
        <span class="wizard-agent-identity">
          <strong>{{ adapterType || '未配置 Agent' }}</strong>
          <small class="wizard-agent-cwd"><span class="wizard-agent-cwd-label">cwd:</span> <span class="wizard-agent-cwd-value">{{ effectivePath || '未选择目录' }}</span></small>
        </span>
      </div>
    </div>

    <template #actions>
      <footer class="wizard-footer three-actions">
        <button class="button button-secondary" type="button" :disabled="busy || !canSubmit" @click="submit(false)"><FolderPlus :size="16" /> {{ busy ? '正在登记' : '仅登记' }}</button>
        <button class="button button-primary" type="button" :disabled="busy || !canSubmit || !adapter?.available || reviewScope.length === 0" @click="submit(true)"><ScanSearch :size="16" /> {{ busy ? '正在启动' : '登记并开始审查' }}</button>
      </footer>
    </template>
  </BaseDialog>

  <!-- 目录选择器与向导平级：两者各自 Teleport 到 body，选择器不是向导内容的一部分。 -->
  <DirectoryPickerDialog
    v-model:open="pickerOpen"
    title="选择项目目录"
    eyebrow="PROJECT DIRECTORY"
    :initial-path="effectivePath === '' ? undefined : effectivePath"
    @confirm="pickPath"
  />
</template>

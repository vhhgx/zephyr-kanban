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
  readonly customReviewInstruction?: string
}

export type ProjectWizardStage = 'registering' | 'registered' | 'starting-review'

const props = defineProps<{
  createProject: (input: ProjectWizardInput, onStage?: (stage: ProjectWizardStage) => void) => Promise<void>
  /* 由外部入口（如项目列的「添加项目」卡片）控制打开时，隐藏组件自带的触发按钮。 */
  hideTrigger?: boolean
}>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ close: [] }>()
const pathInput = ref('')
const pickerOpen = ref(false)
const name = ref('')
// 名称默认跟随目录路径的最后一段；用户手动改过就不再覆盖。
const nameTouched = ref(false)
const runtime = ref<RuntimeInfo | null>(null)
const reviewScope = ref<ProjectReviewScope[]>(['architecture', 'bugs', 'dependencies', 'tests'])
const reviewPromptOpen = ref(false)
const reviewPromptTouched = ref(false)
const customReviewPrompt = ref('')
const busy = ref(false)

const SCOPE_PROMPT_LINES: Readonly<Record<ProjectReviewScope, string>> = {
  architecture: '- 项目用途与架构：梳理项目定位、运行形态、技术栈、核心目录与模块边界。',
  bugs: '- 缺陷与风险：仅基于仓库代码证据列出真实缺陷与高价值风险，给出具体文件路径与行号/符号。',
  dependencies: '- 依赖与安全：检查依赖健康度、配置暴露与安全敏感的外部集成点。',
  tests: '- 测试与交付基线：检查自动化测试覆盖、构建脚本与交付就绪度。',
}

function buildDefaultReviewPrompt(scopes: readonly ProjectReviewScope[]): string {
  const effective = scopes.length > 0 ? scopes : (['architecture', 'bugs', 'dependencies', 'tests'] as const)
  return [
    '请仅基于当前仓库的代码与配置证据审查该项目。全程（包括过程说明、项目概览与所有缺陷卡）一律使用简体中文输出。',
    '审查范围：',
    ...effective.map(scope => SCOPE_PROMPT_LINES[scope]),
    '要求 overview 使用清晰的 Markdown 结构化分段（项目定位 / 技术栈与架构 / 核心业务流程 / 关键风险与基线），禁止写成不分行的文字墙。',
    '每条缺陷的 title 控制在 60 字以内，直接命名缺陷本身，推理与代码证据全部写进 body。',
  ].join('\n')
}

watch(reviewScope, next => {
  if (!reviewPromptTouched.value) {
    customReviewPrompt.value = buildDefaultReviewPrompt(next)
  }
}, { immediate: true, deep: true })

function resetReviewPrompt(): void {
  reviewPromptTouched.value = false
  customReviewPrompt.value = buildDefaultReviewPrompt(reviewScope.value)
}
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
  return path.split(/[/\\]/).filter(Boolean).pop() ?? 'project'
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
    syncNameFromPath(directories.path)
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
  reviewPromptOpen.value = false
  reviewPromptTouched.value = false
  customReviewPrompt.value = buildDefaultReviewPrompt(reviewScope.value)
  error.value = null
}

async function submit(startReview: boolean): Promise<void> {
  if (busy.value || !canSubmit.value) return
  busy.value = true
  error.value = null
  const path = effectivePath.value
  if (!nameTouched.value) name.value = basename(path)
  try {
    const trimmedPrompt = reviewPromptTouched.value ? customReviewPrompt.value.trim() : ''
    await props.createProject({
      name: name.value.trim(),
      path,
      startReview,
      ...(adapterType.value ? { adapterType: adapterType.value } : {}),
      ...(permissionMode.value && permissionMode.value !== 'default' ? { permissionMode: permissionMode.value } : {}),
      reviewScope: reviewScope.value,
      ...(trimmedPrompt !== '' ? { customReviewInstruction: trimmedPrompt } : {}),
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
    @close="emit('close')"
  >
    <template #trigger>
      <Dialog.Trigger v-if="!hideTrigger" class="button button-primary"><FolderPlus :size="16" /> 添加项目</Dialog.Trigger>
    </template>
    <p v-if="stage" class="wizard-stage" aria-live="polite">{{ stageLabel[stage] }}</p>
    <p v-if="error" class="inline-error wizard-error">{{ error }}<span class="wizard-retry-hint">项目已登记的步骤会被复用，可以直接重试。</span></p>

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
          <button class="button button-secondary" type="button" @click="pickerOpen = true"><FolderOpen :size="15" /> 浏览</button>
        </div>
      </section>

      <section class="wizard-section">
        <p class="section-kicker">项目名称</p>
        <input v-model="name" class="wizard-name-input" maxlength="120" placeholder="默认取目录名" @input="nameTouched = true" />
        <p class="rule-hint-inline">文档默认读取仓库根 <code>docs/</code> 目录，创建后可在「文档审阅」中增删。</p>
      </section>

      <div class="wizard-divider"></div>

      <section class="wizard-review-block">
        <p class="wizard-group-header">自动审查配置（可选）</p>

        <div class="form-grid">
          <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="CLI Agent" /></label>
          <label>权限模式<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限模式" /></label>
        </div>

        <div class="wizard-panel">
          <div class="wizard-panel-head">
            <p class="wizard-panel-title">审查范围</p>
            <button
              type="button"
              class="wizard-prompt-toggle"
              @click="reviewPromptOpen = !reviewPromptOpen"
            >
              {{ reviewPromptOpen ? '收起审查提示词' : '查看 / 修改审查提示词' }}
              <span v-if="reviewPromptTouched" class="wizard-prompt-dot" title="已自定义" />
            </button>
          </div>
          <div class="wizard-check-grid">
            <label class="custom-cb-wrapper"><input v-model="reviewScope" type="checkbox" value="architecture" /><span class="cb-box"></span><span class="cb-text">项目用途与架构</span></label>
            <label class="custom-cb-wrapper"><input v-model="reviewScope" type="checkbox" value="bugs" /><span class="cb-box"></span><span class="cb-text">缺陷与风险</span></label>
            <label class="custom-cb-wrapper"><input v-model="reviewScope" type="checkbox" value="dependencies" /><span class="cb-box"></span><span class="cb-text">依赖与安全</span></label>
            <label class="custom-cb-wrapper"><input v-model="reviewScope" type="checkbox" value="tests" /><span class="cb-box"></span><span class="cb-text">测试与交付基线</span></label>
          </div>
          <div v-if="reviewPromptOpen" class="wizard-prompt-editor">
            <div class="wizard-prompt-editor-head">
              <span>本次审查下发给 Agent 的提示词（可手动修改，JSON 输出契约由系统自动附加）</span>
              <button v-if="reviewPromptTouched" type="button" class="wizard-prompt-reset" @click="resetReviewPrompt">恢复默认</button>
            </div>
            <textarea
              v-model="customReviewPrompt"
              rows="6"
              maxlength="16000"
              spellcheck="false"
              aria-label="审查提示词"
              @input="reviewPromptTouched = true"
            />
          </div>
        </div>

        <div class="wizard-agent-summary">
          <Bot :size="14" class="wizard-agent-icon" />
          <strong>{{ adapterType || '未配置 Agent' }}</strong>
          <span class="wizard-agent-sep">·</span>
          <span class="wizard-agent-cwd"><span class="wizard-agent-cwd-label">cwd:</span> <code class="wizard-agent-cwd-value">{{ effectivePath || '未选择目录' }}</code></span>
        </div>
      </section>
    </div>

    <template #actions>
      <footer class="wizard-footer">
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

<style scoped>
.wizard-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.wizard-panel-head .wizard-panel-title {
  margin: 0;
}
.wizard-prompt-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: #ffffff;
  color: var(--ink-muted);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 140ms ease, color 140ms ease, background 140ms ease;
}
.wizard-prompt-toggle:hover {
  border-color: var(--accent);
  color: var(--accent-dark);
  background: rgba(var(--rgb-fea), .05);
}
.wizard-prompt-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}
.wizard-prompt-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--line-strong);
}
.wizard-prompt-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--ink-muted);
  font-size: 11.5px;
}
.wizard-prompt-reset {
  border: 0;
  background: transparent;
  color: var(--accent-dark);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.wizard-prompt-reset:hover { text-decoration: underline; }
.wizard-prompt-editor textarea {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: #ffffff;
  color: var(--ink);
  font: 12px/1.65 var(--font-mono);
  resize: vertical;
  outline: none;
  box-sizing: border-box;
}
.wizard-prompt-editor textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgb(16 185 129 / 12%);
}
</style>

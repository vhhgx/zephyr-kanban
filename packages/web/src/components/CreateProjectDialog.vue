<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { ArrowLeft, Bot, ChevronRight, Folder, FolderOpen, FolderPlus, ScanSearch, X } from '@lucide/vue'
import { api, type DirectoryListing, type RuntimeInfo } from '../api/client.ts'
import type { DocumentMode, ProjectReviewScope } from '@zephyr-kanban/core'
import { preferredPermissionMode, adapterSelectOptions, permissionSelectOptions } from '../agent-options.ts'
import AppSelect from './AppSelect.vue'

export interface ProjectWizardInput {
  readonly name: string
  readonly path: string
  readonly documentRoot: { readonly label: string; readonly path: string } | null
  readonly startReview: boolean
  readonly adapterType?: string
  readonly permissionMode?: string
  readonly reviewScope: readonly ProjectReviewScope[]
}

export type ProjectWizardStage = 'registering' | 'registered' | 'configuring-documents' | 'starting-review'

type DocumentRootMode = 'global' | 'custom' | 'none'

const props = defineProps<{
  createProject: (input: ProjectWizardInput, onStage?: (stage: ProjectWizardStage) => void) => Promise<void>
  /* 由外部入口（如项目列的「添加项目」卡片）控制打开时，隐藏组件自带的触发按钮。 */
  hideTrigger?: boolean
}>()
const open = defineModel<boolean>('open', { default: false })
const listing = ref<DirectoryListing | null>(null)
const selectedPath = ref('')
const pathInput = ref('')
const name = ref('')
// 名称默认跟随所选目录的最后一段；用户手动改过就不再覆盖。
const nameTouched = ref(false)
const documentRootMode = ref<DocumentRootMode>('none')
const documentRootLabel = ref('项目文档')
const documentRootPath = ref('')
const documentPathTouched = ref(false)
const globalDocumentRoot = ref<string | null>(null)
const globalDocumentMode = ref<DocumentMode>('project')
const runtime = ref<RuntimeInfo | null>(null)
const adapterType = ref('')
const permissionMode = ref('')
const reviewScope = ref<ProjectReviewScope[]>(['architecture', 'bugs', 'dependencies', 'tests'])
const busy = ref(false)
const error = ref<string | null>(null)
const stage = ref<ProjectWizardStage | null>(null)

const adapter = computed(() => runtime.value?.adapters.find(item => item.type === adapterType.value) ?? null)
const adapterOptions = computed(() => adapterSelectOptions(runtime.value))
const permissionOptions = computed(() => permissionSelectOptions(adapter.value))
watch(adapter, value => {
  if (value !== null && !value.permissionModes.includes(permissionMode.value)) permissionMode.value = preferredPermissionMode(value, 'review')
})

const effectivePath = computed(() => selectedPath.value || pathInput.value.trim())
const canSubmit = computed(() => effectivePath.value !== ''
  && name.value.trim() !== ''
  && (documentRootMode.value !== 'custom' || documentRootPath.value.trim() !== ''))

function basename(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? 'project'
}

function applyPathDefaults(path: string): void {
  if (!nameTouched.value) name.value = basename(path)
  if (!documentPathTouched.value) documentRootPath.value = `${path.replace(/\/+$/, '')}/docs`
}

watch(selectedPath, path => { if (path !== '') applyPathDefaults(path) })

async function initialize(): Promise<void> {
  if (!open.value) return
  busy.value = true
  error.value = null
  stage.value = null
  try {
    const [directories, runtimeInfo, settings] = await Promise.all([api.directories(), api.runtime(), api.settings()])
    listing.value = directories
    pathInput.value = directories.path
    runtime.value = runtimeInfo
    globalDocumentRoot.value = settings.defaultDocumentRoot
    globalDocumentMode.value = settings.documentMode
    // 全局模式驱动默认值：多项目统一 → 全局文档库；单项目 → 项目自身 docs/。用户仍可为本次接入单独覆盖。
    documentRootMode.value = settings.documentMode === 'central' && settings.defaultDocumentRoot !== null
      ? 'global'
      : 'custom'
    adapterType.value = runtimeInfo.adapters.find(item => item.available && item.type === runtimeInfo.defaultAdapter)?.type
      ?? runtimeInfo.adapters.find(item => item.available)?.type
      ?? runtimeInfo.adapters[0]?.type
      ?? ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取本机目录'
  } finally { busy.value = false }
}

watch(open, value => { if (value) void initialize() })

async function browse(path: string): Promise<void> {
  busy.value = true
  error.value = null
  stage.value = null
  try {
    listing.value = await api.directories(path)
    pathInput.value = listing.value.path
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '目录不可访问'
  } finally { busy.value = false }
}

function choose(path: string): void {
  selectedPath.value = path
  pathInput.value = path
}

function reset(): void {
  listing.value = null
  selectedPath.value = ''
  pathInput.value = ''
  name.value = ''
  nameTouched.value = false
  documentRootMode.value = 'none'
  documentRootLabel.value = '项目文档'
  documentRootPath.value = ''
  documentPathTouched.value = false
  globalDocumentRoot.value = null
  reviewScope.value = ['architecture', 'bugs', 'dependencies', 'tests']
  error.value = null
}

async function submit(startReview: boolean): Promise<void> {
  if (busy.value || !canSubmit.value) return
  busy.value = true
  error.value = null
  const path = effectivePath.value
  if (!nameTouched.value) name.value = basename(path)
  // 多项目模式：全局文档库下按项目源码目录名建子目录（v1 治理规则）。
  const documentRoot = documentRootMode.value === 'global' && globalDocumentRoot.value !== null
    ? { label: '全局文档库', path: `${globalDocumentRoot.value.replace(/\/+$/, '')}/${basename(path)}` }
    : documentRootMode.value === 'custom'
      ? { label: documentRootLabel.value.trim() || '项目文档', path: documentRootPath.value.trim() }
      : null
  try {
    await props.createProject({
      name: name.value.trim(),
      path,
      documentRoot,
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
  'configuring-documents': '正在配置文档目录…',
  'starting-review': '正在启动 AI 审查…',
}
</script>

<template>
  <Dialog.Root v-model:open="open" lazy-mount unmount-on-exit :close-on-interact-outside="false">
    <Dialog.Trigger v-if="!hideTrigger" class="button button-primary"><FolderPlus :size="16" /> 添加项目</Dialog.Trigger>
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner" @click.self="!busy && (open = false)">
        <Dialog.Content class="dialog-content project-wizard">
          <header class="dialog-header">
            <div><span class="eyebrow">PROJECT INTAKE</span><Dialog.Title>接入并审查项目</Dialog.Title></div>
            <Dialog.CloseTrigger class="icon-button" aria-label="关闭" title="关闭" :disabled="busy"><X :size="18" /></Dialog.CloseTrigger>
          </header>
          <p v-if="stage" class="wizard-stage" aria-live="polite">{{ stageLabel[stage] }}</p>
          <p v-if="error" class="inline-error wizard-error">{{ error }}<span class="wizard-retry-hint">项目已登记的步骤会被复用，可以直接重试。</span></p>

          <div class="wizard-single">
            <section class="wizard-section">
              <p class="section-kicker">项目目录</p>
              <div class="directory-address">
                <button class="icon-button" type="button" title="上级目录" aria-label="上级目录" :disabled="!listing?.parent" @click="listing?.parent && browse(listing.parent)"><ArrowLeft :size="16" /></button>
                <input v-model="pathInput" autocomplete="off" @keydown.enter.prevent="browse(pathInput)" />
                <button class="button button-secondary" type="button" @click="browse(pathInput)"><FolderOpen :size="15" /> 打开</button>
              </div>
              <div class="directory-shortcuts">
                <button v-for="shortcut in listing?.shortcuts ?? []" :key="shortcut.path" type="button" @click="browse(shortcut.path)">{{ shortcut.name }}</button>
              </div>
              <ol class="directory-list">
                <li v-for="directory in listing?.directories ?? []" :key="directory.path" :class="{ selected: selectedPath === directory.path }">
                  <button type="button" class="directory-select" @click="choose(directory.path)"><Folder :size="16" /><span>{{ directory.name }}</span></button>
                  <button type="button" class="directory-open" :aria-label="`打开 ${directory.name}`" @click="browse(directory.path)"><ChevronRight :size="16" /></button>
                </li>
              </ol>
              <code class="wizard-selected-path">{{ effectivePath || '请选择或输入项目根目录' }}</code>
            </section>

            <section class="wizard-section">
              <p class="section-kicker">项目名称</p>
              <input v-model="name" class="wizard-name-input" maxlength="120" placeholder="默认取目录名" @input="nameTouched = true" />
            </section>

            <section class="wizard-section">
              <p class="section-kicker">文档位置 <span class="wizard-mode-hint">全局模式：{{ globalDocumentMode === 'central' ? '多项目统一管理' : '单项目独立管理' }}</span></p>
              <label class="switch-row">
                <input v-model="documentRootMode" type="radio" value="global" :disabled="globalDocumentRoot === null" />
                使用全局文档库
                <code v-if="globalDocumentRoot !== null" class="wizard-global-path">{{ globalDocumentRoot }}/{{ effectivePath ? basename(effectivePath) : '<项目目录名>' }}/</code>
                <span v-else class="muted-copy">（未设置，可在左侧「设置」中配置）</span>
              </label>
              <label class="switch-row">
                <input v-model="documentRootMode" type="radio" value="custom" />
                单独配置
              </label>
              <div v-if="documentRootMode === 'custom'" class="form-grid">
                <label>文档位置名称<input v-model="documentRootLabel" maxlength="80" /></label>
                <label>文档绝对路径<input v-model="documentRootPath" @input="documentPathTouched = true" /></label>
              </div>
              <label class="switch-row">
                <input v-model="documentRootMode" type="radio" value="none" />
                不配置
              </label>
              <p class="rule-hint">规则：多项目统一存放在 全局文档库/&lt;项目目录名&gt;/ 下，子目录不存在时自动创建；单项目模式默认指向项目根目录下的 docs/；接入后可在「文档审阅」面板追加或移除位置。</p>
            </section>

            <section class="wizard-section review-setup">
              <p class="section-kicker">CLI Agent 与审查范围</p>
              <div class="form-grid">
                <label>CLI Agent<AppSelect v-model="adapterType" :options="adapterOptions" aria-label="CLI Agent" /></label>
                <label>权限模式<AppSelect v-model="permissionMode" :options="permissionOptions" aria-label="权限模式" /></label>
              </div>
              <fieldset><legend>审查范围</legend>
                <label><input v-model="reviewScope" type="checkbox" value="architecture" /> 项目用途与架构</label>
                <label><input v-model="reviewScope" type="checkbox" value="bugs" /> 缺陷与风险</label>
                <label><input v-model="reviewScope" type="checkbox" value="dependencies" /> 依赖与安全</label>
                <label><input v-model="reviewScope" type="checkbox" value="tests" /> 测试与交付基线</label>
              </fieldset>
              <div class="review-summary"><Bot :size="18" /><span><strong>{{ adapterType || '未配置 Agent' }}</strong><small>cwd: {{ effectivePath || '未选择目录' }}</small></span></div>
            </section>
          </div>

          <footer class="wizard-footer three-actions">
            <button class="button button-secondary" type="button" :disabled="busy || !canSubmit" @click="submit(false)"><FolderPlus :size="15" /> {{ busy ? '正在登记' : '仅登记' }}</button>
            <button class="button button-primary" type="button" :disabled="busy || !canSubmit || !adapter?.available || reviewScope.length === 0" @click="submit(true)"><ScanSearch :size="16" /> {{ busy ? '正在启动' : '登记并开始审查' }}</button>
          </footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

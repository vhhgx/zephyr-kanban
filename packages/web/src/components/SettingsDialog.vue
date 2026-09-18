<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Settings, X } from '@lucide/vue'
import type { CodexSandboxMode, DocumentMode, GitSplitGranularity } from '@zephyr-kanban/core'
import { api, type RuntimeInfo } from '../api/client.ts'
import { adapterSelectOptions } from '../agent-options.ts'
import AppSelect from './AppSelect.vue'

const CODEX_SANDBOX_OPTIONS = [
  { value: '', label: '自动检测（启动时探测 bwrap 可用性）' },
  { value: 'workspace-write', label: 'workspace-write（bwrap 沙箱）' },
  { value: 'read-only', label: 'read-only（只读沙箱）' },
  { value: 'danger-full-access', label: 'danger-full-access（无沙箱，bwrap 不可用时使用）' },
]

const emit = defineEmits<{ close: [] }>()
const documentMode = ref<DocumentMode>('project')
const defaultDocumentRoot = ref('')
const codexSandbox = ref<CodexSandboxMode | ''>('')
const defaultAdapter = ref('')
const gitSplitGranularity = ref<GitSplitGranularity>('task')
const gitGuideDismissed = ref(false)
const worktreeRetention = ref<'keep' | 'merge-and-delete'>('keep')
const runtime = ref<RuntimeInfo | null>(null)
const busy = ref(false)
const saved = ref(false)
const error = ref<string | null>(null)

// 沙箱是 Codex 专属项：只有默认 CLI 解析为 codex 时才展示（跟随 agent 的分组语义）。
const codexSectionVisible = computed(() => (defaultAdapter.value || runtime.value?.defaultAdapter || 'codex') === 'codex')

// AppSelect 的 v-model 是 string，这里用 computed 桥接回窄类型。
const codexSandboxModel = computed<string>({
  get: () => codexSandbox.value,
  set: value => { codexSandbox.value = value as CodexSandboxMode | '' },
})
// 界面上的开关语义是"显示引导"，存储字段是"已关闭引导"，取反桥接。
const guideEnabled = computed<boolean>({
  get: () => !gitGuideDismissed.value,
  set: value => { gitGuideDismissed.value = !value },
})
const defaultAdapterOptions = computed(() => [
  { value: '', label: `跟随启动参数（--adapter，当前：${runtime.value?.defaultAdapter ?? 'codex'}）` },
  ...adapterSelectOptions(runtime.value),
])

onMounted(async () => {
  try {
    const [settings, runtimeInfo] = await Promise.all([api.settings(), api.runtime().catch(() => null)])
    documentMode.value = settings.documentMode
    defaultDocumentRoot.value = settings.defaultDocumentRoot ?? ''
    codexSandbox.value = settings.codexSandbox ?? ''
    defaultAdapter.value = settings.defaultAdapter ?? ''
    gitSplitGranularity.value = settings.gitSplitGranularity
    gitGuideDismissed.value = settings.gitGuideDismissed
    worktreeRetention.value = settings.worktreeRetention
    runtime.value = runtimeInfo
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取全局设置'
  }
})

async function save(): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = null
  saved.value = false
  try {
    const trimmed = defaultDocumentRoot.value.trim()
    await api.updateSettings({
      documentMode: documentMode.value,
      defaultDocumentRoot: trimmed === '' ? null : trimmed,
      codexSandbox: codexSandbox.value === '' ? null : codexSandbox.value,
      defaultAdapter: defaultAdapter.value === '' ? null : defaultAdapter.value,
      gitSplitGranularity: gitSplitGranularity.value,
      gitGuideDismissed: gitGuideDismissed.value,
      worktreeRetention: worktreeRetention.value,
    })
    saved.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog.Root :open="true" @open-change="event => { if (!event.open) emit('close') }">
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner class="dialog-positioner">
        <Dialog.Content class="dialog-content settings-dialog">
          <header class="dialog-header">
            <div><span class="eyebrow">GLOBAL SETTINGS</span><Dialog.Title>全局设置</Dialog.Title></div>
            <Dialog.CloseTrigger class="icon-button" aria-label="关闭设置" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
          </header>
          <section class="settings-section">
            <div class="settings-field">
              <span>文档管理模式</span>
              <div class="segmented" role="radiogroup" aria-label="文档管理模式">
                <button type="button" role="radio" :aria-checked="documentMode === 'central'" :class="{ active: documentMode === 'central' }" @click="documentMode = 'central'">多项目统一管理</button>
                <button type="button" role="radio" :aria-checked="documentMode === 'project'" :class="{ active: documentMode === 'project' }" @click="documentMode = 'project'">单项目独立管理</button>
              </div>
              <small class="settings-field-hint">{{ documentMode === 'central' ? '所有项目文档集中存放在全局文档库，按项目目录名分子目录' : '文档放在各项目自身的 docs/ 目录' }}</small>
            </div>
            <label v-if="documentMode === 'central'" class="settings-field">
              <span>全局文档库路径</span>
              <input v-model="defaultDocumentRoot" placeholder="绝对路径，如 /home/me/docs" @keydown.enter.prevent="save" />
            </label>
            <label class="settings-field">
              <span>默认 CLI Agent</span>
              <AppSelect v-model="defaultAdapter" :options="defaultAdapterOptions" aria-label="默认 CLI Agent" />
              <small class="settings-field-hint">未显式指定 CLI 的新执行使用该默认值，保存后立即生效、无需重启；已有会话的卡片仍沿用会话所属 CLI。优先级：卡片会话 &gt; 执行时手动指定 &gt; 此设置 &gt; 启动参数。</small>
            </label>
            <label v-if="codexSectionVisible" class="settings-field">
              <span>Codex 执行沙箱</span>
              <AppSelect v-model="codexSandboxModel" :options="CODEX_SANDBOX_OPTIONS" aria-label="Codex 执行沙箱" />
              <small class="settings-field-hint">bwrap 受限环境（部分 NAS/容器内核）报 Operation not permitted 时选 danger-full-access；重启服务后生效。优先级：启动参数 --codex-sandbox &gt; 此设置 &gt; 自动检测。</small>
            </label>
            <div class="settings-field">
              <span>工作树拆分维度</span>
              <div class="segmented segmented-three" role="radiogroup" aria-label="工作树拆分维度">
                <button type="button" role="radio" :aria-checked="gitSplitGranularity === 'task'" :class="{ active: gitSplitGranularity === 'task' }" @click="gitSplitGranularity = 'task'">按任务卡</button>
                <button type="button" role="radio" :aria-checked="gitSplitGranularity === 'feature'" :class="{ active: gitSplitGranularity === 'feature' }" @click="gitSplitGranularity = 'feature'">按功能卡</button>
                <button type="button" role="radio" :aria-checked="gitSplitGranularity === 'document'" :class="{ active: gitSplitGranularity === 'document' }" @click="gitSplitGranularity = 'document'">按文档</button>
              </div>
              <small class="settings-field-hint">{{ gitSplitGranularity === 'task' ? '每个任务卡独立创建分支与工作树，互不影响。' : gitSplitGranularity === 'feature' ? '同一功能卡下的所有任务共享一个工作树，适合相互依赖的关联任务。' : '一份需求文档拆出的所有功能与任务共享一个工作树，整体验收后一次合并。' }} 授权浮窗可单次覆盖。</small>
            </div>
            <div class="settings-field">
              <span>工作树留存策略</span>
              <div class="segmented" role="radiogroup" aria-label="工作树留存策略">
                <button type="button" role="radio" :aria-checked="worktreeRetention === 'keep'" :class="{ active: worktreeRetention === 'keep' }" @click="worktreeRetention = 'keep'">保留</button>
                <button type="button" role="radio" :aria-checked="worktreeRetention === 'merge-and-delete'" :class="{ active: worktreeRetention === 'merge-and-delete' }" @click="worktreeRetention = 'merge-and-delete'">验收后自动合并并删除</button>
              </div>
              <small class="settings-field-hint">{{ worktreeRetention === 'keep' ? '验收通过后分支与工作树保留，由你自行决定何时合并清理。' : '验收通过后先干跑检查：合并无冲突才合入开发主分支并删除工作树；有冲突会保留现场并在卡片留言。' }}</small>
            </div>
            <label class="settings-field settings-toggle">
              <span>首次开发显示工作树引导</span>
              <input v-model="guideEnabled" type="checkbox" />
              <small class="settings-field-hint">勾选后，下次把卡片拖入开发列时会重新弹出工作树说明与维度选择。</small>
            </label>
            <div class="settings-rule">
              <p><strong>文档路径配置规则</strong></p>
              <ol>
                <li>单项目独立管理：文档放在项目自身的 <code>docs/</code> 目录。</li>
                <li>多项目统一管理：文档存放在 <code>全局文档库/&lt;项目目录名&gt;/</code>，子目录不存在时自动创建。</li>
                <li>添加项目时仍可覆盖全局默认，为该次接入单独选择存储方式。</li>
                <li>项目接入后，可在「文档审阅」面板中追加或移除该项目的文档位置。</li>
              </ol>
            </div>
            <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
            <p v-if="saved" class="settings-saved">已保存</p>
          </section>
          <footer class="dialog-actions">
            <Dialog.CloseTrigger class="button button-secondary">关闭</Dialog.CloseTrigger>
            <button class="button button-primary" type="button" :disabled="busy || (documentMode === 'central' && defaultDocumentRoot.trim() === '')" @click="save"><Settings :size="15" /> {{ busy ? '正在保存' : '保存设置' }}</button>
          </footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

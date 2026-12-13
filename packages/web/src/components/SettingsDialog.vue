<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { Copy, KeyRound, LogOut, RefreshCw, Settings, Trash2, X } from '@lucide/vue'
import type { GitSplitGranularity, PromptProfile } from '@zephyr-kanban/core'
import { api, type AccessTokenInfo, type AdapterModelOption, type AuthStatus, type RuntimeInfo, type RoutingDecision } from '../api/client.ts'
import { cachedSettings, loadRuntime, loadSettings, invalidateRuntime, invalidateSettings } from '../runtime-cache.ts'
import { adapterName, adapterSelectOptions, permissionModeLabel, permissionSelectOptions, THINKING_EFFORT_OPTIONS } from '../agent-options.ts'
import { applyPreferredFont } from '../fonts.ts'
import { useTerminalPrefsStore } from '../stores/terminal-prefs.ts'
import { collaboration } from '../collaboration.ts'
import { useBoardStore } from '../stores/board.ts'
import { useUiStore } from '../stores/ui.ts'
import AppSelect from './AppSelect.vue'

const terminalPrefs = useTerminalPrefsStore()
const ui = useUiStore()
const boardStore = useBoardStore()
type TerminalCursorStyle = 'block' | 'underline' | 'bar'
type SettingsTab = 'general' | 'prompts' | 'orchestration' | 'routing-log' | 'git' | 'terminal' | 'tokens'

const SETTINGS_TABS: readonly { key: SettingsTab; label: string }[] = [
  { key: 'general', label: '常规与模型' },
  { key: 'prompts', label: '提示词与习惯' },
  { key: 'orchestration', label: '编排与路由' },
  { key: 'routing-log', label: '路由日志' },
  { key: 'git', label: 'Git 与工作树' },
  { key: 'terminal', label: '终端外观' },
  { key: 'tokens', label: '访问令牌' },
]

const emit = defineEmits<{ close: [] }>()
const activeTab = ref<SettingsTab>('general')
const routingDecisions = ref<readonly RoutingDecision[]>([])
const routingLogLoading = ref(false)
const filterPurpose = ref<string>('')
const filterMode = ref<string>('')
const filterAdapter = ref<string>('')
const defaultAdapter = ref('')
const defaultPermissionModes = ref<Record<string, string>>({})
const defaultPermissionMode = ref('')
const defaultModels = ref<Record<string, string>>({})
const defaultModel = ref('')
const defaultThinkingEfforts = ref<Record<string, string>>({})
const defaultThinkingEffort = ref('')
const adapterModelsList = ref<readonly AdapterModelOption[]>([])
const adapterModelsSource = ref<'cli' | 'config' | 'preset' | null>(null)
const adapterSupportedEfforts = ref<readonly string[]>([])
const modelsLoading = ref(false)
const modelsError = ref<string | null>(null)
const gitSplitGranularity = ref<GitSplitGranularity>('feature')
const gitGuideDismissed = ref(false)
const worktreeRetention = ref<'keep' | 'merge-and-delete'>('keep')
const preferredFont = ref('')
const gitAutoCommitNonWorktree = ref(false)
const gitCommitTemplate = ref('')
// 终端外观：本地 ref 承担输入框的即时预览（空串/NaN 不能直接进 store），落库时归一化。
const terminalFontFamily = ref('')
const terminalFontSize = ref<string | number>('')
const terminalLineHeight = ref<string | number>('')
const terminalCursorStyle = ref<TerminalCursorStyle>('block')
const terminalCursorBlink = ref(true)
const runtime = ref<RuntimeInfo | null>(null)
const authStatus = ref<AuthStatus | null>(null)
// ---- 编排与路由配置（文档 §8 四分区）----
const orchestrationEnabled = ref(true)
const masterAdapter = ref('')
const masterModel = ref('')
const orchestrationMaxWorkers = ref<string | number>(3)
const orchestrationTimeoutMinutes = ref<string | number>(60)
/** 用途 → CLI/模型：以用途为键的本地可编辑表。 */
const purposeRoutings = ref<Record<string, { adapter: string; model: string }>>({})
/** 难度档 → CLI/模型：固定三档。 */
const difficultyConfigs = ref<Record<string, { adapter: string; model: string; timeoutMinutes: string | number }>>({})
const dailyTokenLimit = ref<string | number>('')
const overLimitBehavior = ref<'reject' | 'warn'>('reject')
const decisionRetentionDays = ref<string | number>(90)
// ---- 系统提示词与技术栈自动匹配模板 ----
interface EditablePromptProfile {
  id: string
  name: string
  enabled: boolean
  matchDepsText: string
  matchFilesText: string
  content: string
}
const systemPrompt = ref('')
const autoLoadRepoRules = ref(true)
const autoInjectEnvironment = ref(true)
const promptProfiles = ref<EditablePromptProfile[]>([])

const RECOMMENDED_SYSTEM_PROMPT = [
  '- 全程使用简体中文输出（思考、排查、结论与提交说明均用中文，仅代码标识符/路径/命令保留原文）。',
  '- 修改代码前先核实仓库真实实现与调用链，禁止凭通用经验臆断。',
  '- 仅运行 package.json 中已存在的脚本做验证；除非任务明确要求，严禁擅自安装新依赖或修改 package.json/lockfile。',
  '- 改动尽量聚焦最小影响面，完成后简明列出改动文件与验证结果。',
].join('\n')

function insertRecommendedSystemPrompt(): void {
  systemPrompt.value = systemPrompt.value.trim() === ''
    ? RECOMMENDED_SYSTEM_PROMPT
    : `${systemPrompt.value.trim()}\n\n${RECOMMENDED_SYSTEM_PROMPT}`
  persist()
}

function addPromptProfile(preset?: 'vue-nuxt' | 'prisma'): void {
  const id = `profile-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  if (preset === 'vue-nuxt') {
    promptProfiles.value.push({
      id,
      name: 'Vue 3 / Nuxt 开发习惯',
      enabled: true,
      matchDepsText: 'vue, nuxt',
      matchFilesText: 'nuxt.config.ts',
      content: '- Vue 组件统一使用 <script setup lang="ts"> 与 Composition API。\n- 优先复用项目已有组件、样式 token 与工具函数，不引入冗余依赖。\n- Nuxt 服务端接口放在 server/api/，保持参数校验与错误码口径一致。',
    })
  } else if (preset === 'prisma') {
    promptProfiles.value.push({
      id,
      name: 'Prisma 数据库习惯',
      enabled: true,
      matchDepsText: 'prisma, @prisma/client',
      matchFilesText: 'prisma/schema.prisma',
      content: '- 严禁执行 prisma migrate reset 或清空用户本地数据。\n- 修改 schema 后同步核对已有接口返回值与脱敏逻辑，避免泄露密钥或敏感字段。',
    })
  } else {
    promptProfiles.value.push({
      id,
      name: '新习惯模板',
      enabled: true,
      matchDepsText: '',
      matchFilesText: '',
      content: '',
    })
  }
  persist()
}

function removePromptProfile(id: string): void {
  promptProfiles.value = promptProfiles.value.filter(item => item.id !== id)
  persist()
}

function serializePromptProfiles(): readonly PromptProfile[] {
  return promptProfiles.value
    .filter(item => item.name.trim() !== '')
    .map(item => ({
      id: item.id,
      name: item.name.trim(),
      enabled: item.enabled,
      matchDeps: item.matchDepsText.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean),
      matchFiles: item.matchFilesText.split(/[,，\n]+/).map(s => s.trim()).filter(Boolean),
      content: item.content,
    }))
}
const tokens = ref<readonly AccessTokenInfo[]>([])
const tokenLabel = ref('')
const tokenScopes = ref<string[]>(['read', 'approve', 'write', 'terminal'])
const issuedToken = ref<{ token: string; label: string } | null>(null)
const tokenBusy = ref(false)
const copiedToken = ref(false)
const busy = ref(false)
const saved = ref(false)
const error = ref<string | null>(null)

// 选中的默认 CLI（空值 = 跟随启动参数/运行时默认）
const effectiveDefaultAdapter = computed(() => defaultAdapter.value || runtime.value?.defaultAdapter || 'codex')
// 其权限模式选项来自该适配器声明的档位，并附带清晰中文名与说明
const permissionModeOptions = computed(() => {
  const adapter = runtime.value?.adapters.find(item => item.type === effectiveDefaultAdapter.value) ?? null
  return [
    {
      value: '',
      label: `跟随 ${adapterName(effectiveDefaultAdapter.value)} 默认`,
      hint: permissionModeLabel(adapter?.defaultPermissionMode ?? 'default'),
    },
    ...permissionSelectOptions(adapter),
  ]
})

const modelSelectOptions = computed(() => {
  const options = [
    { value: '', label: `跟随 ${adapterName(effectiveDefaultAdapter.value)} 默认模型`, hint: '不额外传 --model' },
    ...adapterModelsList.value.map(item => ({
      value: item.id,
      label: item.isDefault ? `${item.label}（默认）` : item.label,
      ...(item.description ? { hint: item.description } : {}),
    })),
  ]
  const current = defaultModel.value.trim()
  if (current !== '' && !options.some(item => item.value === current)) {
    options.splice(1, 0, { value: current, label: current, hint: '当前已配置（自定义）' })
  }
  return options
})

const thinkingEffortOptions = computed(() => {
  const supported = new Set(adapterSupportedEfforts.value)
  if (supported.size === 0) return [THINKING_EFFORT_OPTIONS[0]!]
  return THINKING_EFFORT_OPTIONS.filter(item => item.value === '' || supported.has(item.value))
})

async function fetchAdapterModels(refresh = false): Promise<void> {
  const target = effectiveDefaultAdapter.value
  if (!target) return
  modelsLoading.value = true
  modelsError.value = null
  try {
    const res = await api.adapterModels(target, refresh)
    if (effectiveDefaultAdapter.value !== target) return
    adapterModelsList.value = res.models
    adapterModelsSource.value = res.source
    adapterSupportedEfforts.value = res.supportedEfforts
    modelsError.value = res.error ?? null
  } catch (cause) {
    if (effectiveDefaultAdapter.value !== target) return
    modelsError.value = cause instanceof Error ? cause.message : '获取模型列表失败'
    adapterModelsList.value = []
  } finally {
    modelsLoading.value = false
  }
}

// 界面上的开关语义是"显示引导"，存储字段是"已关闭引导"，取反桥接。
const guideEnabled = computed<boolean>(() => !gitGuideDismissed.value)

function toggleGuideEnabled(): void {
  gitGuideDismissed.value = !gitGuideDismissed.value
  persist()
}

function toggleTerminalCursorBlink(): void {
  terminalCursorBlink.value = !terminalCursorBlink.value
  persistTerminal()
}

function toggleGitAutoCommitNonWorktree(): void {
  gitAutoCommitNonWorktree.value = !gitAutoCommitNonWorktree.value
  persist()
}

const defaultAdapterOptions = computed(() => [
  { value: '', label: `跟随启动参数（--adapter，当前：${runtime.value?.defaultAdapter ?? 'codex'}）` },
  ...adapterSelectOptions(runtime.value),
])

onMounted(async () => {
  try {
    const [settings, runtimeInfo, auth, tokenList] = await Promise.all([
      loadSettings(),
      loadRuntime().catch(() => null),
      api.authStatus().catch(() => null),
      api.tokens().catch(() => [] as AccessTokenInfo[]),
    ])
    authStatus.value = auth
    tokens.value = tokenList
    defaultAdapter.value = settings.defaultAdapter ?? ''
    gitSplitGranularity.value = settings.gitSplitGranularity
    gitGuideDismissed.value = settings.gitGuideDismissed
    worktreeRetention.value = settings.worktreeRetention
    runtime.value = runtimeInfo
    defaultPermissionModes.value = { ...settings.defaultPermissionModes }
    defaultPermissionMode.value = settings.defaultPermissionModes[effectiveDefaultAdapter.value] ?? ''
    defaultModels.value = { ...(settings.defaultModels ?? {}) }
    defaultModel.value = defaultModels.value[effectiveDefaultAdapter.value] ?? ''
    defaultThinkingEfforts.value = { ...(settings.defaultThinkingEfforts ?? {}) }
    defaultThinkingEffort.value = defaultThinkingEfforts.value[effectiveDefaultAdapter.value] ?? ''
    void fetchAdapterModels(false)
    preferredFont.value = settings.preferredFont ?? ''
    applyPreferredFont(settings.preferredFont)
    gitAutoCommitNonWorktree.value = settings.gitAutoCommitNonWorktree
    gitCommitTemplate.value = settings.gitCommitTemplate
    terminalFontFamily.value = settings.terminalFontFamily ?? ''
    terminalFontSize.value = settings.terminalFontSize === null ? '' : String(settings.terminalFontSize)
    terminalLineHeight.value = settings.terminalLineHeight === null ? '' : String(settings.terminalLineHeight)
    terminalCursorStyle.value = settings.terminalCursorStyle ?? 'block'
    terminalCursorBlink.value = settings.terminalCursorBlink ?? true
    terminalPrefs.hydrate({
      fontFamily: settings.terminalFontFamily,
      fontSize: settings.terminalFontSize,
      lineHeight: settings.terminalLineHeight,
      cursorStyle: settings.terminalCursorStyle,
      cursorBlink: settings.terminalCursorBlink,
    })
    orchestrationEnabled.value = settings.orchestrationEnabled
    masterAdapter.value = settings.masterAdapter ?? ''
    masterModel.value = settings.masterModel ?? ''
    orchestrationMaxWorkers.value = settings.orchestrationMaxWorkers
    orchestrationTimeoutMinutes.value = settings.orchestrationTimeoutMinutes
    purposeRoutings.value = Object.fromEntries(
      Object.entries(settings.purposeRoutings).map(([purpose, routing]) => [
        purpose,
        { adapter: routing.adapter, model: routing.model ?? '' },
      ]),
    )
    difficultyConfigs.value = Object.fromEntries(
      Object.entries(settings.difficultyConfigs).map(([difficulty, config]) => [
        difficulty,
        {
          adapter: config.adapter ?? '',
          model: config.model ?? '',
          timeoutMinutes: config.timeoutMinutes ?? '',
        },
      ]),
    )
    dailyTokenLimit.value = settings.dailyTokenLimit === null ? '' : String(settings.dailyTokenLimit)
    overLimitBehavior.value = settings.overLimitBehavior
    decisionRetentionDays.value = settings.decisionRetentionDays
    systemPrompt.value = settings.systemPrompt ?? ''
    autoLoadRepoRules.value = settings.autoLoadRepoRules !== false
    autoInjectEnvironment.value = settings.autoInjectEnvironment !== false
    promptProfiles.value = (settings.promptProfiles ?? []).map(item => ({
      id: item.id,
      name: item.name,
      enabled: item.enabled,
      matchDepsText: item.matchDeps.join(', '),
      matchFilesText: item.matchFiles.join(', '),
      content: item.content,
    }))
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取全局设置'
  }
})

// 仅在本机回环以外（真的存在登录会话）时提供登出
const canLogout = computed(() => authStatus.value !== null && authStatus.value.configured && !authStatus.value.loopback)

/**
 * 设置逐字段即时落库：抽屉里没有"保存"步骤，任何一次改动都直接写回。
 * 同一时刻只允许一个请求在飞，飞行期间的改动合并为落地后的一次补发。
 */
function persist(): void {
  void runPersist()
}

let saving = false
let pending = false

async function runPersist(): Promise<void> {
  if (saving) { pending = true; return }
  saving = true
  busy.value = true
  error.value = null
  saved.value = false
  try {
    // 当前档位写回所选 CLI；选「跟随默认」时清除该 CLI 的覆盖。
    const modes = { ...defaultPermissionModes.value }
    if (defaultPermissionMode.value === '') delete modes[effectiveDefaultAdapter.value]
    else modes[effectiveDefaultAdapter.value] = defaultPermissionMode.value
    const models = { ...defaultModels.value }
    const trimmedModel = defaultModel.value.trim()
    if (trimmedModel === '') delete models[effectiveDefaultAdapter.value]
    else models[effectiveDefaultAdapter.value] = trimmedModel
    const efforts = { ...defaultThinkingEfforts.value }
    if (defaultThinkingEffort.value === '') delete efforts[effectiveDefaultAdapter.value]
    else efforts[effectiveDefaultAdapter.value] = defaultThinkingEffort.value
    const prevDefaultAdapter = cachedSettings.value?.defaultAdapter ?? null
    const updated = await api.updateSettings({
      defaultAdapter: defaultAdapter.value === '' ? null : defaultAdapter.value,
      gitSplitGranularity: gitSplitGranularity.value,
      gitGuideDismissed: gitGuideDismissed.value,
      worktreeRetention: worktreeRetention.value,
      defaultPermissionModes: modes,
      defaultModels: models,
      defaultThinkingEfforts: efforts,
      preferredFont: preferredFont.value.trim() === '' ? null : preferredFont.value.trim(),
      gitAutoCommitNonWorktree: gitAutoCommitNonWorktree.value,
      gitCommitTemplate: gitCommitTemplate.value.trim() === '' ? null : gitCommitTemplate.value.trim(),
      terminalFontFamily: terminalFontFamily.value.trim() === '' ? null : terminalFontFamily.value.trim(),
      terminalFontSize: parseFontSize(terminalFontSize.value),
      terminalLineHeight: parseLineHeight(terminalLineHeight.value),
      terminalCursorStyle: terminalCursorStyle.value,
      terminalCursorBlink: terminalCursorBlink.value,
      orchestrationEnabled: orchestrationEnabled.value,
      masterAdapter: masterAdapter.value.trim() === '' ? null : masterAdapter.value.trim(),
      masterModel: masterModel.value.trim() === '' ? null : masterModel.value.trim(),
      orchestrationMaxWorkers: parsePositiveInt(orchestrationMaxWorkers.value, 3),
      orchestrationTimeoutMinutes: parsePositiveInt(orchestrationTimeoutMinutes.value, 60),
      purposeRoutings: buildPurposeRoutings(),
      difficultyConfigs: buildDifficultyConfigs(),
      dailyTokenLimit: parseOptionalPositiveInt(dailyTokenLimit.value),
      overLimitBehavior: overLimitBehavior.value,
      decisionRetentionDays: parsePositiveInt(decisionRetentionDays.value, 90),
      systemPrompt: systemPrompt.value,
      promptProfiles: serializePromptProfiles(),
      autoLoadRepoRules: autoLoadRepoRules.value,
      autoInjectEnvironment: autoInjectEnvironment.value,
    })
    defaultPermissionModes.value = modes
    defaultModels.value = models
    defaultThinkingEfforts.value = efforts
    // 直接用服务端返回的最新设置刷新缓存；仅当默认 CLI 变更时才刷新运行时探测缓存。
    invalidateSettings(updated)
    if (updated.defaultAdapter !== prevDefaultAdapter) {
      invalidateRuntime()
      void loadRuntime().then(info => { runtime.value = info }).catch(() => {})
    }
    saved.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败'
  } finally {
    saving = false
    busy.value = false
    if (pending) { pending = false; void runPersist() }
  }
}

/** 切换默认 CLI：先把权限模式、默认模型与思考强度回显成该 CLI 已保存的配置，再落库（顺序不能反）。 */
function onAdapterChange(): void {
  defaultPermissionMode.value = defaultPermissionModes.value[effectiveDefaultAdapter.value] ?? ''
  defaultModel.value = defaultModels.value[effectiveDefaultAdapter.value] ?? ''
  defaultThinkingEffort.value = defaultThinkingEfforts.value[effectiveDefaultAdapter.value] ?? ''
  void fetchAdapterModels(false)
  persist()
}

/**
 * 用途清单：与 core 的 `ROUTABLE_PURPOSES` 一一对应。
 * 前端只负责展示与收集，未知键由服务端丢弃，因此这里必须与服务端保持一致。
 */
const PURPOSE_OPTIONS = [
  { value: 'development', label: '开发实现', hint: '拖入开发中后的编码执行' },
  { value: 'rework', label: '返工修复', hint: '评论触发的代码返工' },
  { value: 'document-edit', label: '文档批改', hint: '文档审阅卡的评论批改' },
  { value: 'requirement-draft', label: '需求成文', hint: '需求讨论整理为规格' },
  { value: 'task-split', label: '拆任务', hint: '把功能拆成任务卡' },
  { value: 'project-audit', label: '项目审计', hint: '多模型审查的 audit 角色' },
  { value: 'audit-arbiter', label: '审查仲裁', hint: '多模型审查的 arbiter 角色' },
  { value: 'memo-digest', label: '备忘分析', hint: '备忘卡的内容分析' },
] as const

const DIFFICULTY_OPTIONS = [
  { value: 'light', label: '轻量', hint: '单文件、无验收清单、历史无返工' },
  { value: 'standard', label: '标准', hint: '多文件、有 checklist、常规返工' },
  { value: 'heavy', label: '重型', hint: '跨模块、历史返工 ≥ 1、允许拆 worker' },
] as const

function parsePositiveInt(value: string | number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.trunc(parsed)
}

function parseOptionalPositiveInt(value: string | number): number | null {
  if (value === '' || value === null) return null
  const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return Math.trunc(parsed)
}

/** 只提交填了 CLI 的用途：空行等价于「该用途不覆盖」，交由服务端回落。 */
function buildPurposeRoutings() {
  const result: Record<string, { adapter: string; model?: string }> = {}
  for (const [purpose, routing] of Object.entries(purposeRoutings.value)) {
    const adapter = routing.adapter.trim()
    if (adapter === '') continue
    const model = routing.model.trim()
    result[purpose] = { adapter, ...(model === '' ? {} : { model }) }
  }
  return result
}

/** 难度档同理：只提交有配置的档位。 */
function buildDifficultyConfigs() {
  const result: Record<string, { adapter?: string; model?: string; timeoutMinutes?: number }> = {}
  for (const [difficulty, config] of Object.entries(difficultyConfigs.value)) {
    const adapter = config.adapter.trim()
    const model = config.model.trim()
    const timeout = parseOptionalPositiveInt(config.timeoutMinutes)
    if (adapter === '' && model === '' && timeout === null) continue
    result[difficulty] = {
      ...(adapter === '' ? {} : { adapter }),
      ...(model === '' ? {} : { model }),
      ...(timeout === null ? {} : { timeoutMinutes: timeout }),
    }
  }
  return result
}

/** 用途下拉的 CLI 选项：复用运行时适配器清单，未安装的会被服务端拒绝，这里仍可填写以便先存后用。 */
const adapterOptions = computed(() => [
  { value: '', label: '不覆盖' },
  ...adapterSelectOptions(runtime.value),
])

const masterAdapterOptions = computed(() => [
  { value: '', label: `跟随默认（${runtime.value?.defaultAdapter ?? 'codex'}）` },
  ...adapterSelectOptions(runtime.value),
])

function setRouteAdapter(purpose: string, adapter: string): void {
  const current = purposeRoutings.value[purpose] ?? { adapter: '', model: '' }
  purposeRoutings.value = { ...purposeRoutings.value, [purpose]: { ...current, adapter } }
  persist()
}

function setRouteModel(purpose: string, model: string): void {
  const current = purposeRoutings.value[purpose] ?? { adapter: '', model: '' }
  purposeRoutings.value = { ...purposeRoutings.value, [purpose]: { ...current, model } }
  persist()
}

function setDifficultyAdapter(difficulty: string, adapter: string): void {
  const current = difficultyConfigs.value[difficulty] ?? { adapter: '', model: '', timeoutMinutes: '' }
  difficultyConfigs.value = { ...difficultyConfigs.value, [difficulty]: { ...current, adapter } }
  persist()
}

function setDifficultyModel(difficulty: string, model: string): void {
  const current = difficultyConfigs.value[difficulty] ?? { adapter: '', model: '', timeoutMinutes: '' }
  difficultyConfigs.value = { ...difficultyConfigs.value, [difficulty]: { ...current, model } }
  persist()
}

function setDifficultyTimeout(difficulty: string, timeout: string | number): void {
  const current = difficultyConfigs.value[difficulty] ?? { adapter: '', model: '', timeoutMinutes: '' }
  difficultyConfigs.value = { ...difficultyConfigs.value, [difficulty]: { ...current, timeoutMinutes: timeout } }
  persist()
}

function setOrchestrationEnabled(value: boolean): void {
  orchestrationEnabled.value = value
  persist()
}

function setSplitGranularity(value: GitSplitGranularity): void {
  if (gitSplitGranularity.value === value) return
  gitSplitGranularity.value = value
  persist()
}

function setWorktreeRetention(value: 'keep' | 'merge-and-delete'): void {
  if (worktreeRetention.value === value) return
  worktreeRetention.value = value
  persist()
}

/** 字号输入归一化：非整数或越界（6..40）一律视为「跟随默认」，回 null。
 *  `v-model` 在 type=number 上会直接给出 number，空串则给 ''，两种都要接住。 */
function parseFontSize(input: string | number): number | null {
  return parseIntInRange(input, 6, 40)
}

/** 行高输入归一化：百分数 80..200（UI 上按倍数显示，如 1.2 → 120）；越界回 null。 */
function parseLineHeight(input: string | number): number | null {
  return parseIntInRange(input, 80, 200)
}

function parseIntInRange(input: string | number, min: number, max: number): number | null {
  if (typeof input === 'number') return Number.isInteger(input) && input >= min && input <= max ? input : null
  const parsed = Number.parseInt(input.trim(), 10)
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : null
}

// 终端外观：输入即预览（改 store 立见效果，已开终端即时套用），change 时才写回服务端。
// 预览走 watch 而不是 input 事件——v-model 与自定义 @input 的执行顺序没有保证，
// 在 @input 里读 ref 可能读到上一次的值。
watch([terminalFontFamily, terminalFontSize, terminalLineHeight, terminalCursorStyle, terminalCursorBlink], () => {
  terminalPrefs.set({
    fontFamily: terminalFontFamily.value.trim() === '' ? null : terminalFontFamily.value.trim(),
    fontSize: parseFontSize(terminalFontSize.value),
    lineHeight: parseLineHeight(terminalLineHeight.value),
    cursorStyle: terminalCursorStyle.value,
    cursorBlink: terminalCursorBlink.value,
  })
})

function persistTerminal(): void {
  persist()
}

function setCursorStyle(value: TerminalCursorStyle): void {
  if (terminalCursorStyle.value === value) return
  terminalCursorStyle.value = value
  persist()
}

// 字体输入即本地预览（改 CSS 变量立见效果），失焦时才写回服务端设置。
function previewFont(): void {
  applyPreferredFont(preferredFont.value)
}

function persistFont(): void {
  applyPreferredFont(preferredFont.value)
  persist()
}

async function createToken(): Promise<void> {
  if (tokenBusy.value || tokenLabel.value.trim() === '' || tokenScopes.value.length === 0) return
  tokenBusy.value = true
  error.value = null
  try {
    const issued = await api.createToken(tokenLabel.value.trim(), tokenScopes.value)
    issuedToken.value = { token: issued.token, label: issued.label }
    copiedToken.value = false
    tokenLabel.value = ''
    tokens.value = await api.tokens()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '创建令牌失败'
  } finally {
    tokenBusy.value = false
  }
}

async function revokeToken(id: string): Promise<void> {
  if (tokenBusy.value) return
  tokenBusy.value = true
  error.value = null
  try {
    await api.revokeToken(id)
    tokens.value = await api.tokens()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '吊销令牌失败'
  } finally {
    tokenBusy.value = false
  }
}

async function copyToken(): Promise<void> {
  if (issuedToken.value === null) return
  try {
    await navigator.clipboard.writeText(issuedToken.value.token)
    copiedToken.value = true
  } catch { /* 剪贴板不可用则手动复制 */ }
}

async function logout(): Promise<void> {
  await api.logout().catch(() => {})
  window.location.reload()
}

const purposes = [
  { value: '', label: '全部用途' },
  { value: 'development', label: '开发实现' },
  { value: 'rework', label: '返工修复' },
  { value: 'document-edit', label: '文档编辑' },
  { value: 'requirement-draft', label: '需求起草' },
  { value: 'task-split', label: '任务拆分' },
  { value: 'project-audit', label: '项目审查' },
  { value: 'audit-arbiter', label: '审查仲裁' },
  { value: 'memo-digest', label: '备忘摘要' },
]

const modes = [
  { value: '', label: '全部模式' },
  { value: 'rule', label: '规则路由' },
  { value: 'agent', label: 'Agent决策' },
  { value: 'manual', label: '手动指定' },
]

async function loadRoutingDecisions(): Promise<void> {
  routingLogLoading.value = true
  error.value = null
  const filters: {
    projectId?: string
    purpose?: string
    mode?: string
    adapter?: string
    limit: number
  } = { limit: 100 }

  if (filterPurpose.value) filters.purpose = filterPurpose.value
  if (filterMode.value) filters.mode = filterMode.value
  if (filterAdapter.value.trim()) filters.adapter = filterAdapter.value.trim()

  try {
    routingDecisions.value = await api.routingDecisions(filters)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '加载路由决策日志失败'
  } finally {
    routingLogLoading.value = false
  }
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function getModeLabel(mode: string): string {
  return modes.find(m => m.value === mode)?.label ?? mode
}

function getPurposeLabel(purpose: string): string {
  return purposes.find(p => p.value === purpose)?.label ?? purpose
}

watch(activeTab, tab => {
  if (tab === 'routing-log') void loadRoutingDecisions()
})
</script>

<template>
  <Dialog.Root open :modal="false" :close-on-interact-outside="false" @open-change="event => { if (!event.open) emit('close') }">
    <Teleport to="body">
      <Dialog.Positioner class="settings-drawer-overlay" @pointerdown.self.stop @click.self.stop="emit('close')">
        <Dialog.Content class="settings-drawer settings-dialog">
          <header class="settings-drawer-header">
            <div>
              <span class="settings-drawer-eyebrow">GLOBAL SETTINGS</span>
              <Dialog.Title class="settings-drawer-title">全局设置</Dialog.Title>
            </div>
            <Dialog.CloseTrigger class="settings-drawer-close" aria-label="关闭设置" title="关闭"><X :size="18" /></Dialog.CloseTrigger>
          </header>

          <nav class="settings-tabs" role="tablist" aria-label="设置分组">
            <button
              v-for="tab in SETTINGS_TABS"
              :key="tab.key"
              type="button"
              role="tab"
              class="settings-tab"
              :class="{ active: activeTab === tab.key }"
              :aria-selected="activeTab === tab.key"
              @click="activeTab = tab.key"
            >
              {{ tab.label }}
            </button>
          </nav>

          <div v-if="error || busy || saved" class="settings-feedback-bar">
            <p v-if="error" class="inline-error settings-feedback-error" role="alert">{{ error }}</p>
            <p v-else-if="busy || saved" class="settings-saved settings-feedback-status" aria-live="polite">
              {{ busy ? '正在保存…' : '已保存' }}
            </p>
          </div>

          <section class="settings-section" role="tabpanel">
            <!-- ============ Tab 1：常规与模型 ============ -->
            <template v-if="activeTab === 'general'">
              <label class="settings-field">
                <span>默认 CLI Agent</span>
                <AppSelect v-model="defaultAdapter" :options="defaultAdapterOptions" aria-label="默认 CLI Agent" @change="onAdapterChange" />
                <small class="settings-field-hint">未显式指定 CLI 的新执行使用该默认值，保存后立即生效、无需重启；已有会话的卡片仍沿用会话所属 CLI。优先级：卡片会话 &gt; 执行时手动指定 &gt; 此设置 &gt; 启动参数。</small>
              </label>

              <label class="settings-field">
                <span>默认权限模式</span>
                <AppSelect v-model="defaultPermissionMode" :options="permissionModeOptions" aria-label="默认权限模式" @change="persist" />
                <small class="settings-field-hint">跟随上方选择的 CLI 联动：为每个 CLI 单独记住默认档位；未显式指定权限的新执行使用该档位，保存后立即生效。</small>
              </label>

              <div class="settings-field">
                <div class="settings-field-head">
                  <span>默认模型</span>
                  <button
                    class="button button-secondary settings-fetch-models-btn"
                    type="button"
                    :disabled="modelsLoading"
                    @click="fetchAdapterModels(true)"
                  >
                    <RefreshCw :size="13" :class="{ 'is-spinning': modelsLoading }" />
                    {{ modelsLoading ? '获取中…' : '获取模型列表' }}
                  </button>
                </div>
                <AppSelect v-model="defaultModel" :options="modelSelectOptions" aria-label="默认模型" @change="persist" />
                <input
                  v-model="defaultModel"
                  class="std-input settings-model-custom"
                  placeholder="也可直接输入自定义模型 ID（留空则跟随 CLI 默认）"
                  maxlength="200"
                  aria-label="自定义默认模型"
                  @change="persist"
                />
                <small v-if="modelsError" class="settings-field-hint settings-field-warn">{{ modelsError }}（仍可在上方手动输入模型 ID）</small>
                <small v-else class="settings-field-hint">
                  已为 {{ adapterName(effectiveDefaultAdapter) }} 加载 {{ adapterModelsList.length }} 个可选模型（来源：{{ adapterModelsSource === 'cli' ? 'CLI 实时查询' : adapterModelsSource === 'config' ? '本机配置 + 官方预设' : '官方常用预设' }}）；按 CLI 单独记住，保存后立即生效。
                </small>
              </div>

              <label class="settings-field">
                <span>默认思考强度</span>
                <AppSelect
                  v-model="defaultThinkingEffort"
                  :options="thinkingEffortOptions"
                  :disabled="adapterSupportedEfforts.length === 0"
                  aria-label="默认思考强度"
                  @change="persist"
                />
                <small v-if="adapterSupportedEfforts.length === 0" class="settings-field-hint">
                  {{ adapterName(effectiveDefaultAdapter) }} CLI 暂不支持通过命令行参数指定思考强度。
                </small>
                <small v-else class="settings-field-hint">
                  控制模型推理深度（当前 CLI 支持：{{ adapterSupportedEfforts.join(' / ') }}）；按 CLI 单独记住，保存后立即生效。
                </small>
              </label>

              <div class="settings-field">
                <span>看板卡片大小</span>
                <div class="settings-segment" role="group" aria-label="看板卡片大小">
                  <button
                    type="button"
                    class="settings-segment-btn"
                    :class="{ active: ui.columnWidth === 'sm' }"
                    :aria-pressed="ui.columnWidth === 'sm'"
                    @click="ui.columnWidth = 'sm'"
                  >小 · 260px</button>
                  <button
                    type="button"
                    class="settings-segment-btn"
                    :class="{ active: ui.columnWidth === 'md' }"
                    :aria-pressed="ui.columnWidth === 'md'"
                    @click="ui.columnWidth = 'md'"
                  >中 · 300px</button>
                  <button
                    type="button"
                    class="settings-segment-btn"
                    :class="{ active: ui.columnWidth === 'lg' }"
                    :aria-pressed="ui.columnWidth === 'lg'"
                    @click="ui.columnWidth = 'lg'"
                  >大 · 360px</button>
                </div>
                <small class="settings-field-hint">调整看板每列与卡片的展示宽度，保存于当前浏览器并立即生效。</small>
              </div>

              <label class="settings-field">
                <span>界面字体</span>
                <input
                  v-model="preferredFont"
                  class="std-input"
                  placeholder="留空使用默认字体栈"
                  maxlength="200"
                  aria-label="界面字体"
                  @input="previewFont"
                  @change="persistFont"
                />
                <small class="settings-field-hint">填入本机已安装的字体名称即全局优先生效（如：思源黑体、霞鹜文楷、JetBrains Sans）；未安装时自动回退默认栈。输入即预览，失焦保存。本应用不加载任何字体文件，字体全部来自你的系统。</small>
              </label>

              <div class="settings-rule">
                <p><strong>文档路径配置规则</strong></p>
                <ol>
                  <li>项目文档默认放在项目仓库根的 <code>docs/</code> 目录，新建项目时自动挂载。</li>
                  <li>项目接入后，可在「文档审阅」面板中追加或移除该项目的文档位置。</li>
                </ol>
              </div>
            </template>

            <!-- ============ Tab 1.5：提示词与习惯 ============ -->
            <template v-else-if="activeTab === 'prompts'">
              <div class="settings-prompt-toggles">
                <label class="settings-checkbox-row">
                  <input v-model="autoLoadRepoRules" type="checkbox" @change="persist" />
                  <span>
                    <strong>自动读取项目根目录 AGENTS.md / CLAUDE.md</strong>
                    <small>统一注入所有 CLI（Claude / Codex / Command Code / Kimi），避免不同工具各自为政</small>
                  </span>
                </label>
                <label class="settings-checkbox-row">
                  <input v-model="autoInjectEnvironment" type="checkbox" @change="persist" />
                  <span>
                    <strong>自动探测并注入运行环境画像</strong>
                    <small>零 LLM 耗时探测 OS/PowerShell、仓库换行符（LF/CRLF）、包管理器与 package.json 实际脚本</small>
                  </span>
                </label>
              </div>

              <label class="settings-field">
                <div class="settings-field-head">
                  <span>全局系统提示词（类似全局 CLAUDE.md / AGENTS.md）</span>
                  <button type="button" class="settings-inline-btn" @click="insertRecommendedSystemPrompt">插入推荐中文基线</button>
                </div>
                <textarea
                  v-model="systemPrompt"
                  class="std-textarea prompt-textarea"
                  rows="6"
                  maxlength="16384"
                  placeholder="在这里写下适用于所有项目的个人开发习惯与硬约束（支持 Markdown）…"
                  @change="persist"
                />
                <small class="settings-field-hint">
                  已填写 {{ systemPrompt.length }} 字符（约 {{ Math.ceil(systemPrompt.length / 3) }} tokens）。每次执行自动注入在最前层。
                </small>
              </label>

              <div class="prompt-profiles-section">
                <div class="settings-field-head">
                  <span>技术栈自动匹配模板（做类似项目时自动注入）</span>
                  <div class="prompt-profile-presets">
                    <button type="button" class="settings-inline-btn" @click="addPromptProfile('vue-nuxt')">+ Vue / Nuxt</button>
                    <button type="button" class="settings-inline-btn" @click="addPromptProfile('prisma')">+ Prisma</button>
                    <button type="button" class="settings-inline-btn" @click="addPromptProfile()">+ 自定义</button>
                  </div>
                </div>
                <p class="settings-field-hint">
                  按项目 package.json 依赖名或根目录特征文件自动命中并注入（均留空则对所有项目生效）。
                </p>

                <div v-if="promptProfiles.length === 0" class="prompt-profiles-empty">
                  还没有技术栈习惯模板，点击上方按钮快速添加。
                </div>

                <div v-for="profile in promptProfiles" :key="profile.id" class="prompt-profile-card">
                  <div class="prompt-profile-head">
                    <label class="prompt-profile-enable">
                      <input v-model="profile.enabled" type="checkbox" @change="persist" />
                    </label>
                    <input
                      v-model="profile.name"
                      class="std-input prompt-profile-name"
                      placeholder="模板名称（如 Vue 3 + Nuxt）"
                      maxlength="80"
                      @change="persist"
                    />
                    <button type="button" class="icon-button prompt-profile-del" title="删除模板" aria-label="删除模板" @click="removePromptProfile(profile.id)">
                      <Trash2 :size="14" />
                    </button>
                  </div>
                  <div class="prompt-profile-matchers">
                    <label>
                      <span>匹配依赖（逗号分隔）</span>
                      <input v-model="profile.matchDepsText" class="std-input" placeholder="如 vue, nuxt, react" @change="persist" />
                    </label>
                    <label>
                      <span>匹配文件（逗号分隔）</span>
                      <input v-model="profile.matchFilesText" class="std-input" placeholder="如 prisma/schema.prisma, go.mod" @change="persist" />
                    </label>
                  </div>
                  <textarea
                    v-model="profile.content"
                    class="std-textarea prompt-textarea"
                    rows="4"
                    maxlength="8192"
                    placeholder="命中该项目时自动注入的习惯与规范（Markdown）…"
                    @change="persist"
                  />
                </div>
              </div>
            </template>

            <!-- ============ Tab 2：编排与路由 ============ -->
            <template v-else-if="activeTab === 'orchestration'">
              <!-- 分区一：编排总开关与主 Agent -->
              <section class="settings-group" aria-label="编排与主 Agent">
                <header class="settings-group-header">
                  <h3 class="settings-group-title">编排与主 Agent</h3>
                  <button v-if="boardStore.defaultProjectId" class="button" type="button" @click="collaboration = {project:boardStore.defaultProjectId,settings:true}; emit('close')">多 Agent 协同设置</button>
                  <p class="settings-group-hint">
                    启用后，开发卡按 Solo 或 Lead 模式执行，由引擎验证并等待人工验收。关闭后沿用单 Agent 工作流。
                  </p>
                </header>

                <div class="settings-toggle-row">
                  <div class="settings-toggle-copy">
                    <span class="settings-toggle-label">启用编排模式</span>
                    <span class="settings-toggle-desc">主 Agent 判断「谁来做、怎么做」，不判断「能不能做」；卡片流转仍受状态机约束。</span>
                  </div>
                  <button
                    type="button"
                    class="settings-switch"
                    role="switch"
                    :aria-checked="orchestrationEnabled"
                    aria-label="启用编排模式"
                    :class="{ on: orchestrationEnabled }"
                    @click="setOrchestrationEnabled(!orchestrationEnabled)"
                  />
                </div>

                <label class="settings-field">
                  <span>主 Agent CLI</span>
                  <AppSelect
                    v-model="masterAdapter"
                    :options="masterAdapterOptions"
                    aria-label="主 Agent CLI"
                    @change="persist"
                  />
                  <small class="settings-field-hint">负责拆解与分派。留空时跟随默认 CLI。主 Agent 不建卡、不移卡、不审批。</small>
                </label>

                <label class="settings-field">
                  <span>主 Agent 模型</span>
                  <input
                    v-model="masterModel"
                    class="std-input"
                    placeholder="留空使用该 CLI 默认模型"
                    maxlength="200"
                    aria-label="主 Agent 模型"
                    @change="persist"
                  />
                  <small class="settings-field-hint">自由文本：多数 CLI 无模型枚举命令，换名即过期，因此不做下拉强制枚举。</small>
                </label>

                <div class="settings-inline-fields">
                  <label class="settings-field">
                    <span>单组 worker 上限</span>
                    <input
                      class="std-input"
                      type="number"
                      min="1"
                      max="5"
                      step="1"
                      :value="String(orchestrationMaxWorkers)"
                      aria-label="单组 worker 上限"
                      @change="event => { orchestrationMaxWorkers = (event.target as HTMLInputElement).value; persist() }"
                    />
                    <small class="settings-field-hint">1–5，硬上限 5；超出会被夹紧。</small>
                  </label>
                  <label class="settings-field">
                    <span>组超时（分钟）</span>
                    <input
                      class="std-input"
                      type="number"
                      min="1"
                      max="1440"
                      step="1"
                      :value="String(orchestrationTimeoutMinutes)"
                      aria-label="组超时分钟"
                      @change="event => { orchestrationTimeoutMinutes = (event.target as HTMLInputElement).value; persist() }"
                    />
                    <small class="settings-field-hint">超时后停止未完成 worker，用已完成部分做 synth。</small>
                  </label>
                </div>
              </section>

              <!-- 分区二：用途 → CLI / 模型 -->
              <section class="settings-group" aria-label="用途路由">
                <header class="settings-group-header">
                  <h3 class="settings-group-title">用途 → CLI / 模型</h3>
                  <p class="settings-group-hint">
                    按「这件事在干什么」分配执行者。优先级：请求显式指定 &gt; 卡片既有会话 &gt; 此处用途映射 &gt; 难度档映射 &gt; 全局默认。
                    卡片已有会话时不会被切换 CLI（换 CLI 会失去续跑能力）。
                  </p>
                </header>

                <div class="route-table" role="table" aria-label="用途路由映射">
                  <div class="route-col-headers route-col-headers-two" aria-hidden="true">
                    <span>CLI</span>
                    <span>模型</span>
                  </div>
                  <div
                    v-for="purpose in PURPOSE_OPTIONS"
                    :key="purpose.value"
                    class="route-row"
                    role="row"
                  >
                    <span class="route-purpose" role="cell">
                      <strong>{{ purpose.label }}</strong>
                      <small>{{ purpose.hint }}</small>
                    </span>
                    <AppSelect
                      :model-value="purposeRoutings[purpose.value]?.adapter ?? ''"
                      :options="adapterOptions"
                      :aria-label="`${purpose.label} 使用的 CLI`"
                      @update:model-value="value => setRouteAdapter(purpose.value, String(value))"
                    />
                    <input
                      class="std-input route-model-input"
                      :value="purposeRoutings[purpose.value]?.model ?? ''"
                      :placeholder="purposeRoutings[purpose.value]?.adapter ? 'CLI 默认模型' : '先选 CLI'"
                      :disabled="(purposeRoutings[purpose.value]?.adapter ?? '') === ''"
                      maxlength="200"
                      :aria-label="`${purpose.label} 使用的模型`"
                      @change="event => setRouteModel(purpose.value, (event.target as HTMLInputElement).value)"
                    />
                  </div>
                </div>
              </section>

              <!-- 分区三：难度档映射 -->
              <section class="settings-group" aria-label="难度档映射">
                <header class="settings-group-header">
                  <h3 class="settings-group-title">难度档映射</h3>
                  <p class="settings-group-hint">
                    用途未配置时按难度档选择执行者。难度由规则先算（文件数、验收清单条数、历史失败次数），规则无法判定时才可交主 Agent。
                  </p>
                </header>

                <div class="route-table" role="table" aria-label="难度档映射">
                  <div class="route-col-headers route-col-headers-three" aria-hidden="true">
                    <span>CLI</span>
                    <span>模型</span>
                    <span>超时(分钟)</span>
                  </div>
                  <div
                    v-for="difficulty in DIFFICULTY_OPTIONS"
                    :key="difficulty.value"
                    class="route-row"
                    role="row"
                  >
                    <span class="route-purpose" role="cell">
                      <strong>{{ difficulty.label }}</strong>
                      <small>{{ difficulty.hint }}</small>
                    </span>
                    <AppSelect
                      :model-value="difficultyConfigs[difficulty.value]?.adapter ?? ''"
                      :options="adapterOptions"
                      :aria-label="`${difficulty.label} 使用的 CLI`"
                      @update:model-value="value => setDifficultyAdapter(difficulty.value, String(value))"
                    />
                    <input
                      class="std-input route-model-input"
                      :value="difficultyConfigs[difficulty.value]?.model ?? ''"
                      :placeholder="difficultyConfigs[difficulty.value]?.adapter ? 'CLI 默认模型' : '先选 CLI'"
                      :disabled="(difficultyConfigs[difficulty.value]?.adapter ?? '') === ''"
                      maxlength="200"
                      :aria-label="`${difficulty.label} 使用的模型`"
                      @change="event => setDifficultyModel(difficulty.value, (event.target as HTMLInputElement).value)"
                    />
                    <input
                      class="std-input"
                      type="number"
                      min="1"
                      max="1440"
                      :value="difficultyConfigs[difficulty.value]?.timeoutMinutes ?? ''"
                      placeholder="超时(分钟)"
                      title="超时时间（分钟），留空使用默认值"
                      :aria-label="`${difficulty.label} 超时(分钟)`"
                      @change="event => setDifficultyTimeout(difficulty.value, (event.target as HTMLInputElement).value)"
                    />
                  </div>
                </div>
              </section>

              <!-- 分区四：预算与上限 -->
              <section class="settings-group" aria-label="预算与上限">
                <header class="settings-group-header">
                  <h3 class="settings-group-title">预算与上限</h3>
                  <p class="settings-group-hint">
                    控制成本与日志增长。日 token 未设置时不限；超限只影响新的编排请求，不中断已在跑的执行。
                  </p>
                </header>

                <div class="settings-inline-fields">
                  <label class="settings-field">
                    <span>日 token 上限</span>
                    <input
                      class="std-input"
                      type="number"
                      min="1"
                      step="1000"
                      placeholder="留空不设限"
                      :value="dailyTokenLimit === '' ? '' : String(dailyTokenLimit)"
                      aria-label="日 token 上限"
                      @change="event => { dailyTokenLimit = (event.target as HTMLInputElement).value; persist() }"
                    />
                    <small class="settings-field-hint">按自然日汇总所有执行。</small>
                  </label>
                  <label class="settings-field">
                    <span>决策日志保留天数</span>
                    <input
                      class="std-input"
                      type="number"
                      min="1"
                      max="3650"
                      step="1"
                      :value="String(decisionRetentionDays)"
                      aria-label="决策日志保留天数"
                      @change="event => { decisionRetentionDays = (event.target as HTMLInputElement).value; persist() }"
                    />
                    <small class="settings-field-hint">默认 90 天；到期由清理任务删除。</small>
                  </label>
                </div>

                <div class="settings-field">
                  <span>超限行为</span>
                  <div class="segmented" role="radiogroup" aria-label="超限行为">
                    <button
                      type="button"
                      role="radio"
                      :aria-checked="overLimitBehavior === 'reject'"
                      :class="{ active: overLimitBehavior === 'reject' }"
                      @click="overLimitBehavior = 'reject'; persist()"
                    >拒绝新编排</button>
                    <button
                      type="button"
                      role="radio"
                      :aria-checked="overLimitBehavior === 'warn'"
                      :class="{ active: overLimitBehavior === 'warn' }"
                      @click="overLimitBehavior = 'warn'; persist()"
                    >仅告警</button>
                  </div>
                  <small class="settings-field-hint">
                    {{ overLimitBehavior === 'reject' ? '达到上限后新编排直接拒绝，已在跑的执行不受影响。' : '达到上限仍允许启动，只在执行历史标记超限。' }}
                  </small>
                </div>
              </section>
            </template>

            <!-- ============ Tab 3：路由日志 ============ -->
            <template v-else-if="activeTab === 'routing-log'">
              <section class="settings-group routing-log-panel" aria-label="路由决策日志">
                <header class="settings-group-header">
                  <h3 class="settings-group-title">路由决策日志</h3>
                  <p class="settings-group-hint">查看所有执行的路由决策记录，包括用途、难度档、模式、适配器与模型选择。</p>
                </header>

                <div class="routing-log-filters">
                  <div class="routing-log-filter-item">
                    <AppSelect
                      v-model="filterPurpose"
                      :options="purposes"
                      aria-label="按用途筛选"
                      @change="loadRoutingDecisions"
                    />
                  </div>
                  <div class="routing-log-filter-item">
                    <AppSelect
                      v-model="filterMode"
                      :options="modes"
                      aria-label="按模式筛选"
                      @change="loadRoutingDecisions"
                    />
                  </div>
                  <input
                    v-model="filterAdapter"
                    type="text"
                    class="std-input routing-log-adapter-input"
                    placeholder="适配器类型…"
                    aria-label="按适配器筛选"
                    @change="loadRoutingDecisions"
                  />
                  <button
                    type="button"
                    class="button button-secondary routing-log-refresh"
                    :disabled="routingLogLoading"
                    @click="loadRoutingDecisions"
                  >
                    <RefreshCw :size="14" :class="{ spin: routingLogLoading }" />
                    {{ routingLogLoading ? '刷新中' : '刷新' }}
                  </button>
                </div>

                <div v-if="routingDecisions.length > 0" class="routing-log-table-wrap">
                  <table class="routing-log-table">
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>用途</th>
                        <th>难度</th>
                        <th>模式</th>
                        <th>适配器</th>
                        <th>模型</th>
                        <th>耗时</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="d in routingDecisions" :key="d.id">
                        <td class="routing-log-time">{{ formatTime(d.createdAt) }}</td>
                        <td>{{ getPurposeLabel(d.purpose) }}</td>
                        <td>{{ d.difficulty ?? '—' }}</td>
                        <td>{{ getModeLabel(d.mode) }}</td>
                        <td class="routing-log-mono">{{ d.adapter }}</td>
                        <td class="routing-log-mono routing-log-muted" :title="d.model ?? undefined">{{ d.model ?? '—' }}</td>
                        <td class="routing-log-ter">{{ d.latencyMs !== null ? `${d.latencyMs}ms` : '—' }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div v-else class="routing-log-empty">
                  {{ routingLogLoading ? '正在加载决策记录…' : '暂无决策记录' }}
                </div>

                <p class="routing-log-count">共 {{ routingDecisions.length }} 条记录</p>
              </section>
            </template>

            <!-- ============ Tab 4：Git 与工作树 ============ -->
            <template v-else-if="activeTab === 'git'">
              <div class="settings-field">
                <span>工作树拆分维度</span>
                <div class="segmented segmented-three" role="radiogroup" aria-label="工作树拆分维度">
                  <button type="button" role="radio" :aria-checked="gitSplitGranularity === 'task'" :class="{ active: gitSplitGranularity === 'task' }" @click="setSplitGranularity('task')">按任务卡</button>
                  <button type="button" role="radio" :aria-checked="gitSplitGranularity === 'feature'" :class="{ active: gitSplitGranularity === 'feature' }" @click="setSplitGranularity('feature')">按功能卡</button>
                  <button type="button" role="radio" :aria-checked="gitSplitGranularity === 'document'" :class="{ active: gitSplitGranularity === 'document' }" @click="setSplitGranularity('document')">按文档</button>
                </div>
                <small class="settings-field-hint">{{ gitSplitGranularity === 'task' ? '每个任务卡独立创建分支与工作树，互不影响。' : gitSplitGranularity === 'feature' ? '同一功能卡下的所有任务共享一个工作树，适合相互依赖的关联任务。' : '一份需求文档拆出的所有功能与任务共享一个工作树，整体验收后一次合并。' }} 授权浮窗可单次覆盖。</small>
              </div>

              <div class="settings-field">
                <span>工作树留存策略</span>
                <div class="segmented" role="radiogroup" aria-label="工作树留存策略">
                  <button type="button" role="radio" :aria-checked="worktreeRetention === 'keep'" :class="{ active: worktreeRetention === 'keep' }" @click="setWorktreeRetention('keep')">保留</button>
                  <button type="button" role="radio" :aria-checked="worktreeRetention === 'merge-and-delete'" :class="{ active: worktreeRetention === 'merge-and-delete' }" @click="setWorktreeRetention('merge-and-delete')">验收后自动合并并删除</button>
                </div>
                <small class="settings-field-hint">{{ worktreeRetention === 'keep' ? '协同模式下验收和合并验证通过后自动合并，保留分支。关闭编排时沿用手动合并。' : '协同模式下验证通过后合并并清理，合并失败时保留分支并创建修复卡。' }}</small>
              </div>

              <div class="settings-toggle-row">
                <div class="settings-toggle-copy">
                  <span class="settings-toggle-label">首次开发显示工作树引导</span>
                  <span class="settings-toggle-desc">开启后，下次把卡片拖入开发列时会重新弹出工作树说明与维度选择。</span>
                </div>
                <button
                  type="button"
                  class="settings-switch"
                  role="switch"
                  :aria-checked="guideEnabled"
                  aria-label="首次开发显示工作树引导"
                  :class="{ on: guideEnabled }"
                  @click="toggleGuideEnabled"
                />
              </div>

              <div class="settings-toggle-row">
                <div class="settings-toggle-copy">
                  <span class="settings-toggle-label">非隔离执行后自动提交</span>
                  <span class="settings-toggle-desc">工作树隔离执行总是自动提交（否则改动裸放工作树，验收合并拿不到）。此项控制直接在项目目录执行时是否也自动提交——会直接改你的主干，默认关闭。</span>
                </div>
                <button
                  type="button"
                  class="settings-switch"
                  role="switch"
                  :aria-checked="gitAutoCommitNonWorktree"
                  aria-label="非隔离执行后自动提交"
                  :class="{ on: gitAutoCommitNonWorktree }"
                  @click="toggleGitAutoCommitNonWorktree"
                />
              </div>

              <label class="settings-field">
                <span>自动提交 message 模板</span>
                <input
                  v-model="gitCommitTemplate"
                  class="std-input"
                  placeholder="{type}({scope}): {title}"
                  maxlength="200"
                  aria-label="自动提交 message 模板"
                  @change="persist"
                />
                <small class="settings-field-hint">占位符：{type} 由卡片类型映射（bug→fix、feature/task→feat、requirement→docs、其它→chore）、{scope} 卡片编号（ZK-N）、{title} 卡片标题。提交正文自动附 Card 编号与执行者（CLI + 权限档），留空恢复默认。</small>
              </label>
            </template>

            <!-- ============ Tab 5：终端外观 ============ -->
            <template v-else-if="activeTab === 'terminal'">
              <label class="settings-field">
                <span>终端字体</span>
                <input
                  v-model="terminalFontFamily"
                  class="std-input"
                  placeholder="留空使用默认等宽栈"
                  maxlength="200"
                  aria-label="终端字体"
                  @change="persistTerminal"
                />
                <small class="settings-field-hint">终端专用等宽字体（如：Cascadia Mono、JetBrains Mono、Fira Code）。留空使用内置等宽栈；未安装时回退。汉字始终用内置 CJK 等宽回退保持 2 格对齐。</small>
              </label>

              <div class="settings-inline-fields">
                <label class="settings-field">
                  <span>终端字号</span>
                  <input
                    v-model="terminalFontSize"
                    class="std-input"
                    type="number"
                    min="6"
                    max="40"
                    step="1"
                    placeholder="默认 12"
                    aria-label="终端字号"
                    @change="persistTerminal"
                  />
                  <small class="settings-field-hint">6–40 px，留空或越界按默认 12 计。改字号后终端会自动重新计算行列。</small>
                </label>

                <label class="settings-field">
                  <span>终端行高</span>
                  <input
                    v-model="terminalLineHeight"
                    class="std-input"
                    type="number"
                    min="80"
                    max="200"
                    step="5"
                    placeholder="默认 100（即 1.0）"
                    aria-label="终端行高"
                    @change="persistTerminal"
                  />
                  <small class="settings-field-hint">百分数 80–200（100 = 1.0 倍，120 = 1.2 倍），留空或越界按默认 100 计。</small>
                </label>
              </div>

              <div class="settings-field">
                <span>终端光标样式</span>
                <div class="segmented segmented-three" role="radiogroup" aria-label="终端光标样式">
                  <button type="button" role="radio" :aria-checked="terminalCursorStyle === 'block'" :class="{ active: terminalCursorStyle === 'block' }" @click="setCursorStyle('block')">方块</button>
                  <button type="button" role="radio" :aria-checked="terminalCursorStyle === 'underline'" :class="{ active: terminalCursorStyle === 'underline' }" @click="setCursorStyle('underline')">下划线</button>
                  <button type="button" role="radio" :aria-checked="terminalCursorStyle === 'bar'" :class="{ active: terminalCursorStyle === 'bar' }" @click="setCursorStyle('bar')">竖线</button>
                </div>
                <small class="settings-field-hint">方块 / 下划线（_）/ 竖线。已打开的终端即时切换。</small>
              </div>

              <div class="settings-toggle-row">
                <div class="settings-toggle-copy">
                  <span class="settings-toggle-label">终端光标闪烁</span>
                  <span class="settings-toggle-desc">关闭后光标常亮不闪。</span>
                </div>
                <button
                  type="button"
                  class="settings-switch"
                  role="switch"
                  :aria-checked="terminalCursorBlink"
                  aria-label="终端光标闪烁"
                  :class="{ on: terminalCursorBlink }"
                  @click="toggleTerminalCursorBlink"
                />
              </div>
            </template>

            <!-- ============ Tab 6：访问令牌 ============ -->
            <template v-else-if="activeTab === 'tokens'">
              <div v-if="canLogout" class="settings-field">
                <span>登录会话</span>
                <button class="button button-secondary settings-logout" type="button" @click="logout"><LogOut :size="15" /> 退出登录</button>
                <small class="settings-field-hint">退出后当前浏览器需要重新输入口令才能访问看板。</small>
              </div>

              <div class="settings-field">
                <span>访问令牌</span>
                <small class="settings-field-hint">移动端 / 局域网访问用的 API 令牌；吊销后立即失效。创建后令牌只完整显示一次。</small>
                <div v-if="issuedToken" class="token-issued">
                  <code>{{ issuedToken.token }}</code>
                  <button class="button button-secondary" type="button" @click="copyToken"><Copy :size="14" /> {{ copiedToken ? '已复制' : '复制' }}</button>
                </div>
                <ol v-if="tokens.length" class="token-list">
                  <li v-for="token in tokens" :key="token.id" :class="{ revoked: token.revokedAt !== null }">
                    <span class="token-info">
                      <strong><KeyRound :size="13" /> {{ token.label }}</strong>
                      <small>{{ token.scopes.join(', ') }} · {{ new Date(token.createdAt).toLocaleDateString() }}{{ token.lastUsedAt ? ' · 最近使用 ' + new Date(token.lastUsedAt).toLocaleDateString() : '' }}{{ token.revokedAt !== null ? ' · 已吊销' : '' }}</small>
                    </span>
                    <button v-if="token.revokedAt === null" class="button button-secondary token-revoke" type="button" :disabled="tokenBusy" @click="revokeToken(token.id)"><Trash2 :size="13" /> 吊销</button>
                  </li>
                </ol>
                <div class="token-create">
                  <input v-model="tokenLabel" placeholder="令牌备注（如：手机端）" maxlength="80" />
                  <div class="token-scopes">
                    <label v-for="scope in ['read', 'approve', 'write', 'terminal', 'admin']" :key="scope">
                      <input v-model="tokenScopes" type="checkbox" :value="scope" /> {{ scope }}
                    </label>
                  </div>
                  <button class="button button-primary" type="button" :disabled="tokenBusy || tokenLabel.trim() === '' || tokenScopes.length === 0" @click="createToken"><KeyRound :size="14" /> 创建令牌</button>
                </div>
              </div>
            </template>
          </section>

          <footer class="settings-drawer-footer">
            <span class="settings-autosave-hint">修改即时自动保存</span>
            <div class="settings-drawer-actions">
              <button class="button button-primary" type="button" @click="emit('close')"><Settings :size="15" /> 完成</button>
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

<style scoped>
.settings-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 20px 0;
  border-bottom: 1px solid var(--line);
  overflow-x: auto;
  scrollbar-width: none;
  flex: 0 0 auto;
}
.settings-tabs::-webkit-scrollbar {
  display: none;
}

.settings-tab {
  position: relative;
  flex: 0 0 auto;
  padding: 8px 12px 10px;
  border: 0;
  border-radius: 6px 6px 0 0;
  background: transparent;
  color: var(--ink-muted);
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: color 160ms ease, background 160ms ease;
}

.settings-tab:hover {
  color: var(--ink);
  background: rgb(0 0 0 / 3%);
}

.settings-tab.active {
  color: var(--accent);
  font-weight: 600;
}

.settings-tab.active::after {
  content: '';
  position: absolute;
  right: 8px;
  bottom: 0;
  left: 8px;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: var(--accent);
}

.settings-feedback-bar {
  flex: 0 0 auto;
  padding: 8px 24px;
  border-bottom: 1px solid var(--line);
  background: rgb(250 250 250 / 92%);
}

.settings-feedback-error,
.settings-feedback-status {
  margin: 0;
}

.settings-section {
  align-content: start;
}

.settings-autosave-hint {
  color: var(--ink-ter);
  font-size: 11px;
}

.route-col-headers {
  display: grid;
  gap: 8px 10px;
  padding: 0 0 6px;
  border-bottom: 1px solid var(--line);
  color: var(--ink-ter);
  font-size: 11px;
  font-weight: 600;
}

.route-col-headers-two {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}

.route-col-headers-three {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(68px, 0.65fr);
}

.routing-log-panel {
  gap: 14px;
}

.routing-log-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.routing-log-filter-item {
  flex: 1 1 130px;
  min-width: 120px;
}

.routing-log-adapter-input {
  flex: 1 1 130px;
  min-width: 120px;
  height: 36px;
}

.routing-log-refresh {
  flex: 0 0 auto;
  min-height: 36px;
  padding: 0 14px;
}

.routing-log-table-wrap {
  overflow-x: auto;
  overflow-y: auto;
  max-height: 440px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--canvas);
}

.routing-log-table {
  width: 100%;
  min-width: 540px;
  border-collapse: collapse;
  font-size: 12px;
}

.routing-log-table thead {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--canvas);
  border-bottom: 1px solid var(--line-strong);
}

.routing-log-table th {
  padding: 8px 10px;
  text-align: left;
  font-weight: 600;
  color: var(--ink-muted);
  white-space: nowrap;
}

.routing-log-table tbody tr {
  border-bottom: 1px solid var(--line);
}

.routing-log-table tbody tr:last-child {
  border-bottom: 0;
}

.routing-log-table td {
  padding: 8px 10px;
  color: var(--ink);
  vertical-align: top;
}

.routing-log-time {
  white-space: nowrap;
}

.routing-log-mono {
  font-family: var(--font-mono);
}

.routing-log-muted {
  color: var(--ink-muted);
}

.routing-log-ter {
  color: var(--ink-ter);
  white-space: nowrap;
}

.routing-log-empty {
  padding: 36px 16px;
  border-radius: 8px;
  background: var(--canvas);
  text-align: center;
  color: var(--ink-muted);
  font-size: 13px;
}

.routing-log-count {
  margin: 0;
  color: var(--ink-muted);
  font-size: 12px;
}

.settings-prompt-toggles {
  display: grid;
  gap: 8px;
}
.settings-checkbox-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fafbfc;
  cursor: pointer;
}
.settings-checkbox-row input {
  margin-top: 2px;
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}
.settings-checkbox-row span {
  display: grid;
  gap: 2px;
}
.settings-checkbox-row strong {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
}
.settings-checkbox-row small {
  font-size: 11.5px;
  color: var(--ink-muted);
  line-height: 1.5;
}
.settings-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.settings-inline-btn {
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: #ffffff;
  color: var(--ink-muted);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.settings-inline-btn:hover {
  border-color: var(--accent);
  color: var(--accent-dark);
  background: var(--accent-soft);
}
.prompt-textarea {
  width: 100%;
  padding: 9px 11px;
  font-family: var(--font-sans);
  font-size: 12.5px;
  line-height: 1.6;
  resize: vertical;
}
.prompt-profiles-section {
  display: grid;
  gap: 10px;
}
.prompt-profile-presets {
  display: flex;
  gap: 6px;
}
.prompt-profiles-empty {
  padding: 18px;
  border: 1px dashed var(--line-strong);
  border-radius: 10px;
  text-align: center;
  color: var(--ink-ter);
  font-size: 12px;
}
.prompt-profile-card {
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: #ffffff;
}
.prompt-profile-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.prompt-profile-enable input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}
.prompt-profile-name {
  flex: 1;
  font-weight: 600;
}
.prompt-profile-del {
  width: 30px;
  height: 30px;
  color: var(--danger);
}
.prompt-profile-matchers {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.prompt-profile-matchers label {
  display: grid;
  gap: 4px;
}
.prompt-profile-matchers span {
  font-size: 11.5px;
  color: var(--ink-muted);
}
.settings-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.settings-fetch-models-btn {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  gap: 5px;
}
.settings-model-custom {
  margin-top: 2px;
  font-family: var(--font-mono);
  font-size: 12.5px;
}
.settings-field-warn {
  color: #b45309;
}
.settings-segment {
  display: inline-grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #f4f5f7;
}
.settings-segment-btn {
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, box-shadow 140ms ease;
}
.settings-segment-btn:hover {
  color: var(--ink);
}
.settings-segment-btn.active {
  background: #ffffff;
  color: var(--ink);
  font-weight: 600;
  box-shadow: 0 1px 3px rgb(15 23 42 / 9%);
}
.is-spinning {
  animation: settings-spin 0.9s linear infinite;
}
@keyframes settings-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>

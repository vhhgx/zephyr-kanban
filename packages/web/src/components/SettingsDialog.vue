<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import {
  Cpu,
  FileText,
  GitBranch,
  Layers,
  PenLine,
  RotateCcw,
  Search,
  Settings,
  Shield,
  Terminal,
  X,
} from '@lucide/vue'
import type { Config, GlobalSettings, UpdateSettingsInput } from '@zephyr-kanban/core'
import {
  api,
  request,
  type AccessTokenInfo,
  type AuthStatus,
  type RuntimeInfo,
} from '../api/client.ts'
import {
  invalidateRuntime,
  invalidateSettings,
  loadRuntime,
  loadSettings,
} from '../runtime-cache.ts'
import { applyPreferredFont } from '../fonts.ts'
import { useBoardStore } from '../stores/board.ts'
import { useTerminalPrefsStore } from '../stores/terminal-prefs.ts'
import {
  SETTINGS_CATEGORIES,
  SETTINGS_SEARCH_INDEX,
  resolveInitialCategory,
  type EditablePromptProfile,
  type SettingsCategoryId,
  type SettingsInitialTab,
  type UndoAction,
} from './settings/settings-meta.ts'
import SettingsCliSection, { type CachedAdapterModels } from './settings/SettingsCliSection.vue'
import SettingsPromptsSection from './settings/SettingsPromptsSection.vue'
import SettingsOrchestrationSection from './settings/SettingsOrchestrationSection.vue'
import SettingsGitSection from './settings/SettingsGitSection.vue'
import SettingsAppearanceSection from './settings/SettingsAppearanceSection.vue'
import SettingsSecuritySection from './settings/SettingsSecuritySection.vue'
import SettingsRoutingLogDrawer from './settings/SettingsRoutingLogDrawer.vue'
import './settings/settings-modal.css'

interface CollabPayload {
  config: Config
  overrides: Partial<Config>
  adapters: { type: string; level: string }[]
  templates: string[]
}

const props = defineProps<{ initialTab?: SettingsInitialTab }>()
const emit = defineEmits<{ close: []; collaborationSettings: [] }>()

const boardStore = useBoardStore()
const terminalPrefs = useTerminalPrefsStore()

const activeCat = ref<SettingsCategoryId>(resolveInitialCategory(props.initialTab))
const scope = ref<string>('global')
const searchQuery = ref('')
const logDrawerOpen = ref(props.initialTab === 'routing-log')
const promptsDirty = ref(false)
const activeAnchorId = ref('')

const searchInputRef = ref<HTMLInputElement | null>(null)
const mainBodyRef = ref<HTMLElement | null>(null)

// ===== 服务端状态 =====
const loading = ref(true)
const saving = ref(false)
const statusText = ref('就绪 · 常规选项改动即时增量同步，大段提示词手动保存')
const statusKind = ref<'idle' | 'saved' | 'busy' | 'error'>('idle')
const error = ref<string | null>(null)
const lastUndo = ref<UndoAction | null>(null)
let statusTimer: ReturnType<typeof setTimeout> | null = null

const settings = ref<GlobalSettings | null>(null)
const runtime = ref<RuntimeInfo | null>(null)
const authStatus = ref<AuthStatus | null>(null)
const tokens = ref<readonly AccessTokenInfo[]>([])
const tokenBusy = ref(false)
const issuedToken = ref<{ token: string; label: string } | null>(null)

const collabConfig = ref<Config | null>(null)
const collabOverrides = ref<Partial<Config>>({})
const collabAdapters = ref<readonly { type: string; level: string }[]>([])
const collabTemplates = ref<readonly string[]>([])
const modelsByAdapter = ref<Record<string, CachedAdapterModels>>({})

const isProjectScope = computed(() => scope.value !== 'global')
const currentProjectName = computed(() => {
  if (!isProjectScope.value) return ''
  return boardStore.projects.find(p => p.id === scope.value)?.name ?? scope.value
})
const overrideCount = computed(() => (isProjectScope.value ? Object.keys(collabOverrides.value).length : 0))
const canLogout = computed(() => authStatus.value !== null && authStatus.value.configured && !authStatus.value.loopback)

const currentCategory = computed(
  () => SETTINGS_CATEGORIES.find(c => c.id === activeCat.value) ?? SETTINGS_CATEGORIES[0]!,
)

const navGroup1 = SETTINGS_CATEGORIES.filter(c => c.group === 1)
const navGroup2 = SETTINGS_CATEGORIES.filter(c => c.group === 2)

const categoryIcons: Record<SettingsCategoryId, typeof Cpu> = {
  cli: Cpu,
  prompts: PenLine,
  orchestration: Layers,
  git: GitBranch,
  appearance: Terminal,
  security: Shield,
}

const searchHits = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return []
  return SETTINGS_SEARCH_INDEX.filter(item =>
    item.title.toLowerCase().includes(q) ||
    item.desc.toLowerCase().includes(q) ||
    item.keywords.toLowerCase().includes(q),
  )
})

const editablePromptProfiles = computed<EditablePromptProfile[]>(() =>
  (settings.value?.promptProfiles ?? []).map(item => ({
    id: item.id,
    name: item.name,
    enabled: item.enabled,
    matchDepsText: item.matchDeps.join(', '),
    matchFilesText: item.matchFiles.join(', '),
    content: item.content,
  })),
)

const editablePurposeRoutings = computed<Record<string, { adapter: string; model: string }>>(() =>
  Object.fromEntries(
    Object.entries(settings.value?.purposeRoutings ?? {}).map(([purpose, routing]) => [
      purpose,
      { adapter: routing.adapter, model: routing.model ?? '' },
    ]),
  ),
)

const editableDifficultyConfigs = computed<Record<string, { adapter: string; model: string; timeoutMinutes: string | number }>>(() =>
  Object.fromEntries(
    Object.entries(settings.value?.difficultyConfigs ?? {}).map(([difficulty, config]) => [
      difficulty,
      {
        adapter: config.adapter ?? '',
        model: config.model ?? '',
        timeoutMinutes: config.timeoutMinutes ?? '',
      },
    ]),
  ),
)

// ===== 状态栏提示 =====
function showStatus(kind: 'idle' | 'saved' | 'busy' | 'error', text: string): void {
  statusKind.value = kind
  statusText.value = text
  if (statusTimer) clearTimeout(statusTimer)
  if (kind === 'saved') {
    statusTimer = setTimeout(() => {
      if (statusKind.value === 'saved') {
        statusKind.value = 'idle'
        statusText.value = '所有常规修改已同步 · 仅提交变更字段'
      }
    }, 3600)
  }
}

function showNotice(message: string): void {
  showStatus('saved', message)
}

// ===== 数据加载 =====
function collabQuery(targetScope = scope.value): string {
  return targetScope === 'global' ? '' : `?project=${encodeURIComponent(targetScope)}`
}

async function loadCollaboration(targetScope = scope.value): Promise<void> {
  try {
    const payload = await request<CollabPayload>(`/api/v1/collaboration${collabQuery(targetScope)}`)
    if (scope.value !== targetScope) return
    collabConfig.value = payload.config
    collabOverrides.value = payload.overrides ?? {}
    collabAdapters.value = payload.adapters ?? []
    collabTemplates.value = payload.templates ?? []
  } catch {
    // 协同配置接口不可用时保持已有状态，不阻断其它设置页
  }
}

async function fetchAdapterModels(adapter: string, refresh = false): Promise<void> {
  if (!adapter) return
  const existing = modelsByAdapter.value[adapter]
  modelsByAdapter.value = {
    ...modelsByAdapter.value,
    [adapter]: {
      models: existing?.models ?? [],
      source: existing?.source ?? null,
      supportedEfforts: existing?.supportedEfforts ?? [],
      loading: true,
      error: null,
    },
  }
  try {
    const res = await api.adapterModels(adapter, refresh)
    modelsByAdapter.value = {
      ...modelsByAdapter.value,
      [adapter]: {
        models: res.models,
        source: res.source,
        supportedEfforts: res.supportedEfforts,
        loading: false,
        error: res.error ?? null,
      },
    }
    if (refresh) showNotice(`已刷新 ${adapter} 可用模型列表（${res.models.length} 个）`)
  } catch (cause) {
    modelsByAdapter.value = {
      ...modelsByAdapter.value,
      [adapter]: {
        models: existing?.models ?? [],
        source: existing?.source ?? null,
        supportedEfforts: existing?.supportedEfforts ?? [],
        loading: false,
        error: cause instanceof Error ? cause.message : '获取模型列表失败',
      },
    }
  }
}

onMounted(async () => {
  loading.value = true
  error.value = null
  try {
    const [loadedSettings, runtimeInfo, auth, tokenList] = await Promise.all([
      loadSettings(),
      loadRuntime().catch(() => null),
      api.authStatus().catch(() => null),
      api.tokens().catch(() => [] as AccessTokenInfo[]),
      loadCollaboration('global'),
    ])
    settings.value = loadedSettings
    runtime.value = runtimeInfo
    authStatus.value = auth
    tokens.value = tokenList

    applyPreferredFont(loadedSettings.preferredFont)
    terminalPrefs.hydrate({
      fontFamily: loadedSettings.terminalFontFamily,
      fontSize: loadedSettings.terminalFontSize,
      lineHeight: loadedSettings.terminalLineHeight,
      cursorStyle: loadedSettings.terminalCursorStyle,
      cursorBlink: loadedSettings.terminalCursorBlink,
    })

    const initialAdapter = loadedSettings.defaultAdapter || runtimeInfo?.defaultAdapter || 'codex'
    void fetchAdapterModels(initialAdapter, false)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取全局设置'
    showStatus('error', error.value)
  } finally {
    loading.value = false
    await nextTick()
    syncAnchorHighlight()
  }
})

watch(scope, nextScope => {
  lastUndo.value = null
  void loadCollaboration(nextScope)
  showNotice(
    nextScope === 'global'
      ? '已切换至「全局默认」作用域'
      : `已切换至项目「${currentProjectName.value}」覆盖模式`,
  )
})

// ===== 工具：安全深拷贝响应式代理对象 =====
function clonePlain<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

// ===== 增量保存：全局设置 =====
async function updateGlobalSettings(
  patch: UpdateSettingsInput,
  label: string,
  recordUndo = true,
): Promise<void> {
  const prevSettings = settings.value
  const prevPatch: Record<string, unknown> = {}
  if (recordUndo && prevSettings) {
    for (const key of Object.keys(patch) as (keyof UpdateSettingsInput)[]) {
      if (key in prevSettings) {
        prevPatch[key] = clonePlain(prevSettings[key as keyof GlobalSettings])
      }
    }
  }

  saving.value = true
  error.value = null
  showStatus('busy', `正在保存「${label}」…`)
  try {
    const prevAdapter = prevSettings?.defaultAdapter ?? null
    const updated = await api.updateSettings(patch)
    settings.value = updated
    invalidateSettings(updated)
    if ('preferredFont' in patch) applyPreferredFont(updated.preferredFont)
    if (
      'terminalFontFamily' in patch ||
      'terminalFontSize' in patch ||
      'terminalLineHeight' in patch ||
      'terminalCursorStyle' in patch ||
      'terminalCursorBlink' in patch
    ) {
      terminalPrefs.hydrate({
        fontFamily: updated.terminalFontFamily,
        fontSize: updated.terminalFontSize,
        lineHeight: updated.terminalLineHeight,
        cursorStyle: updated.terminalCursorStyle,
        cursorBlink: updated.terminalCursorBlink,
      })
    }
    if (updated.defaultAdapter !== prevAdapter) {
      invalidateRuntime()
      void loadRuntime().then(info => { runtime.value = info }).catch(() => {})
    }
    if (recordUndo && Object.keys(prevPatch).length > 0) {
      lastUndo.value = {
        label,
        restore: async () => {
          await updateGlobalSettings(prevPatch as UpdateSettingsInput, `撤销「${label}」`, false)
        },
      }
    }
    showStatus('saved', `已增量保存「${label}」`)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '保存失败'
    error.value = message
    showStatus('error', message)
  } finally {
    saving.value = false
  }
}

// ===== 增量保存：协同配置（支持全局与项目作用域） =====
async function updateCollabField(
  key: keyof Config,
  value: unknown,
  label: string,
  recordUndo = true,
): Promise<void> {
  if (!collabConfig.value) return
  const targetScope = scope.value
  const prevExisted = Object.hasOwn(collabOverrides.value, key)
  const prevVal = prevExisted ? clonePlain(collabOverrides.value[key]) : clonePlain(collabConfig.value[key])

  saving.value = true
  error.value = null
  showStatus('busy', `正在保存「${label}」…`)
  try {
    if (targetScope === 'global') {
      const updated = await request<Config>('/api/v1/collaboration/config', {
        method: 'PATCH',
        body: JSON.stringify({ [key]: value }),
      })
      collabConfig.value = updated
      collabOverrides.value = { ...collabOverrides.value, [key]: value }
    } else {
      const nextOverrides = { ...collabOverrides.value, [key]: value }
      const updated = await request<Config>(`/api/v1/collaboration/config${collabQuery(targetScope)}`, {
        method: 'PUT',
        body: JSON.stringify(nextOverrides),
      })
      collabConfig.value = updated
      collabOverrides.value = nextOverrides
    }

    if (recordUndo) {
      lastUndo.value = {
        label,
        restore: async () => {
          if (targetScope !== scope.value) return
          if (targetScope !== 'global' && !prevExisted) {
            await resetCollabKey(key, label, false)
          } else {
            await updateCollabField(key, prevVal, `撤销「${label}」`, false)
          }
        },
      }
    }
    showStatus('saved', `已增量保存「${label}」`)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '保存协同策略失败'
    error.value = message
    showStatus('error', message)
  } finally {
    saving.value = false
  }
}

async function resetCollabKey(key: keyof Config, label: string, recordUndo = true): Promise<void> {
  if (!isProjectScope.value) return
  const targetScope = scope.value
  const prevVal = clonePlain(collabOverrides.value[key])
  const nextOverrides = { ...collabOverrides.value }
  delete nextOverrides[key]

  saving.value = true
  error.value = null
  showStatus('busy', `正在恢复「${label}」继承…`)
  try {
    const updated = await request<Config>(`/api/v1/collaboration/config${collabQuery(targetScope)}`, {
      method: 'PUT',
      body: JSON.stringify(nextOverrides),
    })
    collabConfig.value = updated
    collabOverrides.value = nextOverrides
    if (recordUndo && prevVal !== undefined) {
      lastUndo.value = {
        label: `恢复「${label}」继承`,
        restore: async () => {
          if (targetScope === scope.value) await updateCollabField(key, prevVal, label, false)
        },
      }
    }
    showStatus('saved', `已恢复「${label}」继承全局`)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '恢复继承失败'
    error.value = message
    showStatus('error', message)
  } finally {
    saving.value = false
  }
}

async function resetAllProjectOverrides(): Promise<void> {
  if (!isProjectScope.value || overrideCount.value === 0) return
  if (!window.confirm(`确定清空项目「${currentProjectName.value}」的全部 ${overrideCount.value} 项覆盖配置并恢复继承全局吗？`)) return
  saving.value = true
  error.value = null
  try {
    const updated = await request<Config>(`/api/v1/collaboration/config${collabQuery()}`, {
      method: 'PUT',
      body: JSON.stringify({}),
    })
    collabConfig.value = updated
    collabOverrides.value = {}
    lastUndo.value = null
    showStatus('saved', `已清空项目「${currentProjectName.value}」的全部覆盖项`)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '清空覆盖项失败'
    error.value = message
    showStatus('error', message)
  } finally {
    saving.value = false
  }
}

async function updateUnifiedTimeout(minutes: number): Promise<void> {
  if (isProjectScope.value) {
    await updateCollabField('timeoutMinutes', minutes, '整卡执行超时')
    return
  }
  await updateGlobalSettings({ orchestrationTimeoutMinutes: minutes }, '整卡执行超时')
  if (collabConfig.value) {
    await updateCollabField('timeoutMinutes', minutes, '整卡执行超时', false)
  }
}

async function runUndo(): Promise<void> {
  const action = lastUndo.value
  if (!action || saving.value) return
  lastUndo.value = null
  await action.restore()
}

// ===== Token 与登出 =====
async function handleCreateToken(label: string, scopes: string[]): Promise<void> {
  if (tokenBusy.value) return
  tokenBusy.value = true
  error.value = null
  try {
    const issued = await api.createToken(label, scopes)
    issuedToken.value = { token: issued.token, label: issued.label }
    tokens.value = await api.tokens()
    showStatus('saved', `已创建访问令牌「${label}」`)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '创建令牌失败'
    error.value = message
    showStatus('error', message)
  } finally {
    tokenBusy.value = false
  }
}

async function handleRevokeToken(id: string): Promise<void> {
  if (tokenBusy.value) return
  tokenBusy.value = true
  error.value = null
  try {
    await api.revokeToken(id)
    tokens.value = await api.tokens()
    showStatus('saved', '已吊销访问令牌')
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '吊销令牌失败'
    error.value = message
    showStatus('error', message)
  } finally {
    tokenBusy.value = false
  }
}

async function handleLogout(): Promise<void> {
  await api.logout().catch(() => {})
  window.location.reload()
}

async function exportConfigJson(): Promise<void> {
  const payload = isProjectScope.value
    ? { scope: scope.value, projectName: currentProjectName.value, overrides: collabOverrides.value }
    : { globalSettings: settings.value, collaborationConfig: collabConfig.value }
  try {
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2))
    showStatus('saved', '已复制当前作用域配置 JSON 到剪贴板')
  } catch {
    showStatus('error', '无法写入剪贴板')
  }
}

// ===== 导航、锚点与关闭拦截 =====
function switchCategory(cat: SettingsCategoryId): void {
  if (promptsDirty.value && activeCat.value === 'prompts' && cat !== 'prompts') {
    if (!window.confirm('提示词编辑器中有未保存的修改，切换分类将丢弃草稿，确定继续吗？')) return
    promptsDirty.value = false
  }
  searchQuery.value = ''
  activeCat.value = cat
  void nextTick(() => {
    if (mainBodyRef.value) mainBodyRef.value.scrollTop = 0
    syncAnchorHighlight()
  })
}

function jumpToSearchResult(cat: SettingsCategoryId, anchorId?: string): void {
  searchQuery.value = ''
  activeCat.value = cat
  void nextTick(() => {
    if (anchorId) jumpToAnchor(anchorId)
    else syncAnchorHighlight()
  })
}

function jumpToAnchor(anchorId: string): void {
  const target = mainBodyRef.value?.querySelector<HTMLElement>(`#${anchorId}`)
  if (target) {
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    activeAnchorId.value = anchorId
  }
}

function syncAnchorHighlight(): void {
  const body = mainBodyRef.value
  const anchors = currentCategory.value.anchors
  if (!body || !anchors.length) return
  const bodyTop = body.getBoundingClientRect().top
  let matched = anchors[0]!.id
  for (const anchor of anchors) {
    const el = body.querySelector<HTMLElement>(`#${anchor.id}`)
    if (el && el.getBoundingClientRect().top - bodyTop <= 56) {
      matched = anchor.id
    }
  }
  activeAnchorId.value = matched
}

function requestClose(): void {
  if (promptsDirty.value) {
    if (!window.confirm('提示词编辑器中有未保存的修改，确定关闭设置中心吗？')) return
  }
  emit('close')
}

function onKeydown(event: KeyboardEvent): void {
  const tag = (document.activeElement as HTMLElement | null)?.tagName
  if (event.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
    event.preventDefault()
    searchInputRef.value?.focus()
    return
  }
  if (event.key === 'Escape') {
    event.stopPropagation()
    if (logDrawerOpen.value) {
      logDrawerOpen.value = false
    } else {
      requestClose()
    }
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (statusTimer) clearTimeout(statusTimer)
})
</script>

<template>
  <Dialog.Root
    open
    :modal="false"
    :close-on-interact-outside="false"
    :close-on-escape="false"
    @open-change="event => { if (!event.open) requestClose() }"
  >
    <Teleport to="body">
      <Dialog.Positioner class="sc-overlay" @pointerdown.self.stop @click.self.stop="requestClose">
        <Dialog.Content class="sc-modal settings-dialog">
          <!-- 左侧固定导航栏 -->
          <aside class="sc-sidebar">
            <div class="sc-sidebar-head">
              <div class="sc-sidebar-title-wrap">
                <span class="sc-sidebar-icon">
                  <Settings :size="16" />
                </span>
                <div>
                  <Dialog.Title class="sc-sidebar-title">设置中心</Dialog.Title>
                  <span class="sc-sidebar-eyebrow">ZEPHYR KANBAN</span>
                </div>
              </div>
            </div>

            <!-- 统一作用域切换器 -->
            <div class="sc-scope-box">
              <div class="sc-scope-label-row">
                <span>配置作用域</span>
                <span class="sc-scope-badge" :class="{ 'is-project': isProjectScope }">
                  {{ !isProjectScope ? '全局默认' : (overrideCount > 0 ? `覆盖 ${overrideCount} 项` : '全继承') }}
                </span>
              </div>
              <select
                v-model="scope"
                class="sc-scope-select"
                aria-label="选择配置作用域"
              >
                <option value="global">全局默认（所有项目继承）</option>
                <option v-for="project in boardStore.projects" :key="project.id" :value="project.id">
                  项目：{{ project.name }}
                </option>
              </select>
            </div>

            <!-- 跨分类实时搜索 -->
            <div class="sc-search-wrap">
              <Search :size="14" class="sc-search-icon" />
              <input
                ref="searchInputRef"
                v-model="searchQuery"
                type="text"
                class="sc-search-input"
                placeholder="搜索设置项（如：超时、模型、字体）"
                aria-label="搜索设置项"
              />
              <span v-if="!searchQuery" class="sc-search-kbd">/</span>
              <button
                v-else
                type="button"
                class="sc-search-clear"
                aria-label="清空搜索"
                @click="searchQuery = ''"
              >
                <X :size="13" />
              </button>
            </div>

            <!-- 6 个一级分组 -->
            <nav class="sc-nav-scroll" aria-label="设置分类">
              <div>
                <div class="sc-nav-group-label">模型与执行</div>
                <div class="sc-nav-list">
                  <button
                    v-for="cat in navGroup1"
                    :key="cat.id"
                    type="button"
                    class="sc-nav-item"
                    :class="{ active: !searchQuery.trim() && activeCat === cat.id }"
                    @click="switchCategory(cat.id)"
                  >
                    <component :is="categoryIcons[cat.id]" :size="16" />
                    <span>{{ cat.label }}</span>
                    <span
                      v-if="cat.id === 'prompts' && (settings?.promptProfiles?.length ?? 0) > 0"
                      class="sc-nav-pill muted"
                    >{{ settings?.promptProfiles.length }} 模板</span>
                  </button>
                </div>
              </div>

              <div>
                <div class="sc-nav-group-label">工作流与系统</div>
                <div class="sc-nav-list">
                  <button
                    v-for="cat in navGroup2"
                    :key="cat.id"
                    type="button"
                    class="sc-nav-item"
                    :class="{ active: !searchQuery.trim() && activeCat === cat.id }"
                    @click="switchCategory(cat.id)"
                  >
                    <component :is="categoryIcons[cat.id]" :size="16" />
                    <span>{{ cat.label }}</span>
                    <span
                      v-if="cat.id === 'security' && settings?.orchestrationAllowDangerousPermissionModes"
                      class="sc-nav-pill danger"
                    >已开高危</span>
                  </button>
                </div>
              </div>
            </nav>

            <!-- 底部解耦入口：路由监控日志 & 协同工作台 -->
            <div class="sc-sidebar-footer">
              <button type="button" class="sc-sidebar-ext-btn" @click="logDrawerOpen = true">
                <FileText :size="14" />
                <span>路由决策日志</span>
                <span class="sc-ext-tag">监控面板 ↗</span>
              </button>
              <button
                v-if="boardStore.projects.length > 0"
                type="button"
                class="sc-sidebar-ext-btn"
                @click="emit('collaborationSettings'); emit('close')"
              >
                <GitBranch :size="14" />
                <span>多 Agent 协同工作台</span>
                <span class="sc-ext-tag">任务/槽位 ↗</span>
              </button>
            </div>
          </aside>

          <!-- 右侧主内容区 -->
          <main class="sc-main-pane">
            <header class="sc-main-header">
              <div class="sc-main-header-left">
                <div class="sc-main-title-row">
                  <h2 class="sc-main-title">
                    {{ searchQuery.trim() ? `搜索结果：「${searchQuery.trim()}」` : currentCategory.label }}
                  </h2>
                  <span v-if="!searchQuery.trim() && isProjectScope && overrideCount > 0" class="sc-tag sc-tag-override">
                    项目 {{ currentProjectName }} 已覆盖 {{ overrideCount }} 项
                  </span>
                </div>
                <p class="sc-main-desc">
                  {{ searchQuery.trim()
                    ? '跨全部 6 个分类实时检索，点击前往对应分区直接修改。'
                    : currentCategory.desc }}
                </p>
                <div v-if="!searchQuery.trim()" class="sc-anchor-bar">
                  <button
                    v-for="anchor in currentCategory.anchors"
                    :key="anchor.id"
                    type="button"
                    class="sc-anchor-pill"
                    :class="{ active: activeAnchorId === anchor.id }"
                    @click="jumpToAnchor(anchor.id)"
                  >{{ anchor.label }}</button>
                </div>
              </div>
              <button
                type="button"
                class="sc-close-btn"
                title="关闭 (Esc)"
                aria-label="关闭设置"
                @click="requestClose"
              >
                <X :size="18" />
              </button>
            </header>

            <div ref="mainBodyRef" class="sc-main-body" @scroll.passive="syncAnchorHighlight">
              <div v-if="error" class="sc-error-banner" role="alert">
                <span>{{ error }}</span>
                <button type="button" class="sc-btn sm" @click="error = null">忽略</button>
              </div>

              <div v-if="loading" class="sc-empty-box">正在加载设置…</div>

              <!-- 跨分类搜索视图 -->
              <template v-else-if="searchQuery.trim()">
                <div v-if="searchHits.length === 0" class="sc-empty-box">
                  没有找到包含「<strong>{{ searchQuery.trim() }}</strong>」的设置项。<br />
                  <span style="font-size:12px;">试试搜索：模型、超时、字体、工作树、审批、令牌</span>
                </div>
                <template v-else>
                  <div class="sc-search-summary">
                    <span>共找到 <strong>{{ searchHits.length }}</strong> 个匹配设置项</span>
                    <button type="button" class="sc-btn ghost sm" @click="searchQuery = ''">清空搜索</button>
                  </div>
                  <section class="sc-card">
                    <div class="sc-card-body">
                      <div v-for="hit in searchHits" :key="hit.key" class="sc-row">
                        <div class="sc-meta">
                          <div class="sc-title-line">
                            <span class="sc-title">{{ hit.title }}</span>
                            <button
                              type="button"
                              class="sc-search-hit-cat"
                              @click="jumpToSearchResult(hit.cat, hit.anchorId)"
                            >{{ SETTINGS_CATEGORIES.find(c => c.id === hit.cat)?.label }} →</button>
                          </div>
                          <p class="sc-desc">{{ hit.desc }}</p>
                        </div>
                        <div class="sc-control align-end">
                          <button type="button" class="sc-btn sm" @click="jumpToSearchResult(hit.cat, hit.anchorId)">
                            前往配置
                          </button>
                        </div>
                      </div>
                    </div>
                  </section>
                </template>
              </template>

              <!-- 正常分区视图 -->
              <template v-else-if="settings">
                <div v-if="isProjectScope" class="sc-scope-banner">
                  <div>
                    当前正在编辑项目 <strong>{{ currentProjectName }}</strong> 的专属配置：协同/验收/角色/工作树槽位项支持项目覆盖（绿色左边框标示），其余项仅全局生效。
                  </div>
                  <button type="button" class="sc-scope-banner-btn" @click="scope = 'global'">切回全局默认</button>
                </div>

                <SettingsCliSection
                  v-if="activeCat === 'cli'"
                  :is-project-scope="isProjectScope"
                  :assistant-memory="settings.assistantMemory"
                  :saving="saving"
                  :runtime="runtime"
                  :default-adapter="settings.defaultAdapter ?? ''"
                  :default-models="settings.defaultModels"
                  :default-permission-modes="settings.defaultPermissionModes"
                  :default-thinking-efforts="settings.defaultThinkingEfforts"
                  :master-adapter="settings.masterAdapter ?? ''"
                  :master-model="settings.masterModel ?? ''"
                  :purpose-routings="editablePurposeRoutings"
                  :difficulty-configs="editableDifficultyConfigs"
                  :collab-config="collabConfig"
                  :collab-overrides="collabOverrides"
                  :collab-adapters="collabAdapters"
                  :models-by-adapter="modelsByAdapter"
                  @update-global="updateGlobalSettings"
                  @update-collab="updateCollabField"
                  @reset-collab="resetCollabKey"
                  @fetch-models="fetchAdapterModels"
                />

                <SettingsPromptsSection
                  v-else-if="activeCat === 'prompts'"
                  :scope="scope"
                  :auto-load-repo-rules="settings.autoLoadRepoRules !== false"
                  :auto-inject-environment="settings.autoInjectEnvironment !== false"
                  :system-prompt="settings.systemPrompt ?? ''"
                  :prompt-profiles="editablePromptProfiles"
                  :collab-templates="collabTemplates"
                  @update-global="updateGlobalSettings"
                  @dirty-change="promptsDirty = $event"
                  @saved="label => showStatus('saved', `已保存「${label}」`)"
                  @error="msg => { error = msg; showStatus('error', msg) }"
                />

                <SettingsOrchestrationSection
                  v-else-if="activeCat === 'orchestration'"
                  :is-project-scope="isProjectScope"
                  :orchestration-enabled="settings.orchestrationEnabled"
                  :orchestration-max-workers="settings.orchestrationMaxWorkers"
                  :orchestration-timeout-minutes="settings.orchestrationTimeoutMinutes"
                  :daily-token-limit="settings.dailyTokenLimit"
                  :over-limit-behavior="settings.overLimitBehavior"
                  :decision-retention-days="settings.decisionRetentionDays"
                  :collab-config="collabConfig"
                  :collab-overrides="collabOverrides"
                  @update-global="updateGlobalSettings"
                  @update-collab="updateCollabField"
                  @reset-collab="resetCollabKey"
                  @update-unified-timeout="updateUnifiedTimeout"
                  @toast="showNotice"
                />

                <SettingsGitSection
                  v-else-if="activeCat === 'git'"
                  :is-project-scope="isProjectScope"
                  :branch-merge="settings.branchMerge"
                  :acceptance-policy="settings.acceptancePolicy"
                  :git-split-granularity="settings.gitSplitGranularity"
                  :worktree-retention="settings.worktreeRetention"
                  :git-guide-dismissed="settings.gitGuideDismissed"
                  :git-auto-commit-non-worktree="settings.gitAutoCommitNonWorktree"
                  :git-commit-template="settings.gitCommitTemplate"
                  :collab-config="collabConfig"
                  :collab-overrides="collabOverrides"
                  @update-global="updateGlobalSettings"
                  @update-collab="updateCollabField"
                  @reset-collab="resetCollabKey"
                  @toast="showNotice"
                />

                <SettingsAppearanceSection
                  v-else-if="activeCat === 'appearance'"
                  :is-project-scope="isProjectScope"
                  :preferred-font="settings.preferredFont ?? ''"
                  :terminal-font-family="settings.terminalFontFamily ?? ''"
                  :terminal-font-size="settings.terminalFontSize"
                  :terminal-line-height="settings.terminalLineHeight"
                  :terminal-cursor-style="settings.terminalCursorStyle ?? 'block'"
                  :terminal-cursor-blink="settings.terminalCursorBlink ?? true"
                  @update-global="updateGlobalSettings"
                  @toast="showNotice"
                />

                <SettingsSecuritySection
                  v-else-if="activeCat === 'security'"
                  :is-project-scope="isProjectScope"
                  :allow-dangerous-permission-modes="settings.orchestrationAllowDangerousPermissionModes === true"
                  :can-logout="canLogout"
                  :tokens="tokens"
                  :token-busy="tokenBusy"
                  :issued-token="issuedToken"
                  @update-global="updateGlobalSettings"
                  @create-token="handleCreateToken"
                  @revoke-token="handleRevokeToken"
                  @logout="handleLogout"
                  @toast="showNotice"
                />
              </template>
            </div>

            <!-- 底部状态栏 -->
            <footer class="sc-main-footer">
              <div class="sc-save-status" aria-live="polite">
                <span
                  class="sc-status-dot"
                  :class="{
                    idle: statusKind === 'idle',
                    busy: statusKind === 'busy',
                    err: statusKind === 'error',
                  }"
                />
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">{{ statusText }}</span>
                <button
                  v-if="lastUndo"
                  type="button"
                  class="sc-btn ghost sm"
                  :disabled="saving"
                  @click="runUndo"
                >
                  <RotateCcw :size="12" />
                  撤销上次修改
                </button>
              </div>
              <div class="sc-footer-actions">
                <button
                  v-if="isProjectScope && overrideCount > 0"
                  type="button"
                  class="sc-btn ghost"
                  :disabled="saving"
                  @click="resetAllProjectOverrides"
                >恢复全部继承</button>
                <button type="button" class="sc-btn" @click="exportConfigJson">导出 JSON</button>
                <button type="button" class="sc-btn primary" @click="requestClose">完成</button>
              </div>
            </footer>
          </main>

          <!-- 独立解耦的路由决策日志侧滑面板 -->
          <SettingsRoutingLogDrawer
            :open="logDrawerOpen"
            :project-id="isProjectScope ? scope : undefined"
            @close="logDrawerOpen = false"
          />
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

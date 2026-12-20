<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RefreshCw } from '@lucide/vue'
import type { Config, GlobalSettings, UpdateSettingsInput } from '@zephyr-kanban/core'
import SettingsAssistantMemory from './SettingsAssistantMemory.vue'
import type { AdapterModelOption, RuntimeAdapter, RuntimeInfo } from '../../api/client.ts'
import { adapterName, permissionModeLabel, permissionSelectOptions } from '../../agent-options.ts'
import { COLLAB_ROLE_LABELS, DIFFICULTY_OPTIONS, PURPOSE_OPTIONS } from './settings-meta.ts'

export interface CachedAdapterModels {
  models: readonly AdapterModelOption[]
  source: 'cli' | 'config' | 'preset' | null
  supportedEfforts: readonly string[]
  loading: boolean
  error: string | null
}

const props = defineProps<{
  isProjectScope: boolean
  assistantMemory: GlobalSettings['assistantMemory']
  saving: boolean
  runtime: RuntimeInfo | null
  defaultAdapter: string
  defaultModels: Readonly<Record<string, string>>
  defaultPermissionModes: Readonly<Record<string, string>>
  defaultThinkingEfforts: Readonly<Record<string, string>>
  masterAdapter: string
  masterModel: string
  purposeRoutings: Readonly<Record<string, { adapter: string; model: string }>>
  difficultyConfigs: Readonly<Record<string, { adapter: string; model: string; timeoutMinutes: string | number }>>
  collabConfig: Config | null
  collabOverrides: Partial<Config>
  collabAdapters: readonly { type: string; level: string }[]
  modelsByAdapter: Readonly<Record<string, CachedAdapterModels>>
}>()

const emit = defineEmits<{
  updateGlobal: [patch: UpdateSettingsInput, label: string]
  updateCollab: [key: keyof Config, value: unknown, label: string]
  resetCollab: [key: keyof Config, label: string]
  fetchModels: [adapter: string, refresh?: boolean]
}>()

const effectiveDefaultAdapter = computed(() => props.defaultAdapter || props.runtime?.defaultAdapter || 'codex')
const selectedCliTab = ref<string>(effectiveDefaultAdapter.value)

const runtimeAdapters = computed<readonly RuntimeAdapter[]>(() => {
  if (props.runtime?.adapters?.length) return props.runtime.adapters
  return [
    { type: 'codex', available: true, version: null, permissionModes: ['read-only', 'workspace-write', 'danger-full-access'], defaultPermissionMode: 'workspace-write', silentModes: { review: 'read-only', write: 'workspace-write' } },
    { type: 'claude', available: true, version: null, permissionModes: ['plan', 'acceptEdits', 'bypassPermissions'], defaultPermissionMode: 'acceptEdits', silentModes: { review: 'plan', write: 'acceptEdits' } },
  ]
})

watch(
  () => [effectiveDefaultAdapter.value, runtimeAdapters.value.length] as const,
  ([def]) => {
    if (!runtimeAdapters.value.some(a => a.type === selectedCliTab.value)) {
      selectedCliTab.value = runtimeAdapters.value.some(a => a.type === def) ? def : (runtimeAdapters.value[0]?.type ?? 'codex')
    }
  },
  { immediate: true },
)

watch(
  selectedCliTab,
  adapter => {
    if (adapter && !props.modelsByAdapter[adapter]) {
      emit('fetchModels', adapter, false)
    }
  },
  { immediate: true },
)

const selectedAdapterMeta = computed<RuntimeAdapter | null>(
  () => runtimeAdapters.value.find(item => item.type === selectedCliTab.value) ?? null,
)

const selectedModelsState = computed<CachedAdapterModels>(() =>
  props.modelsByAdapter[selectedCliTab.value] ?? {
    models: [],
    source: null,
    supportedEfforts: [],
    loading: false,
    error: null,
  },
)

const selectedPermissionOptions = computed(() => {
  const adapter = selectedAdapterMeta.value
  return [
    {
      value: '',
      label: `跟随 ${adapterName(selectedCliTab.value)} 默认（${permissionModeLabel(adapter?.defaultPermissionMode ?? 'default')}）`,
    },
    ...permissionSelectOptions(adapter).map(opt => ({
      value: opt.value,
      label: opt.hint ? `${opt.label}（${opt.value}）` : opt.label,
    })),
  ]
})

const masterTargetAdapter = computed(() => props.masterAdapter || effectiveDefaultAdapter.value)
const masterModelSuggestions = computed(() => props.modelsByAdapter[masterTargetAdapter.value]?.models ?? [])

watch(
  masterTargetAdapter,
  adapter => {
    if (adapter && !props.modelsByAdapter[adapter]) emit('fetchModels', adapter, false)
  },
  { immediate: true },
)

function adapterModelsFor(adapter: string): readonly AdapterModelOption[] {
  if (!adapter) return []
  return props.modelsByAdapter[adapter]?.models ?? []
}

function selectCliTab(type: string): void {
  selectedCliTab.value = type
  if (!props.modelsByAdapter[type]) emit('fetchModels', type, false)
}

function onDefaultAdapterChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  emit('updateGlobal', { defaultAdapter: value === '' ? null : value }, '兜底默认 CLI')
}

function onCliModelChange(event: Event): void {
  const value = (event.target as HTMLInputElement).value.trim()
  const next = { ...props.defaultModels }
  if (value === '') delete next[selectedCliTab.value]
  else next[selectedCliTab.value] = value
  emit('updateGlobal', { defaultModels: next }, `${adapterName(selectedCliTab.value)} 默认模型`)
}

function onCliPermissionChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  const next = { ...props.defaultPermissionModes }
  if (value === '') delete next[selectedCliTab.value]
  else next[selectedCliTab.value] = value
  emit('updateGlobal', { defaultPermissionModes: next }, `${adapterName(selectedCliTab.value)} 权限模式`)
}

function onCliEffortChange(effort: string): void {
  const next = { ...props.defaultThinkingEfforts }
  if (effort === '') delete next[selectedCliTab.value]
  else next[selectedCliTab.value] = effort
  emit('updateGlobal', { defaultThinkingEfforts: next }, `${adapterName(selectedCliTab.value)} 思考强度`)
}

function onMasterAdapterChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  if (value && !props.modelsByAdapter[value]) emit('fetchModels', value, false)
  emit('updateGlobal', { masterAdapter: value === '' ? null : value }, '主控 Agent CLI')
}

function onMasterModelChange(event: Event): void {
  const value = (event.target as HTMLInputElement).value.trim()
  emit('updateGlobal', { masterModel: value === '' ? null : value }, '主控 Agent 模型')
}

function buildPurposePayload(nextMap: Record<string, { adapter: string; model: string }>) {
  const result: Record<string, { adapter: string; model?: string }> = {}
  for (const [purpose, item] of Object.entries(nextMap)) {
    const adapter = item.adapter.trim()
    if (!adapter) continue
    const model = item.model.trim()
    result[purpose] = model ? { adapter, model } : { adapter }
  }
  return result
}

function onPurposeAdapterChange(purpose: string, label: string, event: Event): void {
  const adapter = (event.target as HTMLSelectElement).value
  if (adapter && !props.modelsByAdapter[adapter]) emit('fetchModels', adapter, false)
  const prev = props.purposeRoutings[purpose] ?? { adapter: '', model: '' }
  const nextMap = { ...props.purposeRoutings, [purpose]: { adapter, model: adapter ? prev.model : '' } }
  emit('updateGlobal', { purposeRoutings: buildPurposePayload(nextMap) }, `用途「${label}」路由`)
}

function onPurposeModelChange(purpose: string, label: string, event: Event): void {
  const model = (event.target as HTMLInputElement).value.trim()
  const prev = props.purposeRoutings[purpose] ?? { adapter: '', model: '' }
  const nextMap = { ...props.purposeRoutings, [purpose]: { ...prev, model } }
  emit('updateGlobal', { purposeRoutings: buildPurposePayload(nextMap) }, `用途「${label}」模型`)
}

function buildDifficultyPayload(nextMap: Record<string, { adapter: string; model: string; timeoutMinutes: string | number }>) {
  const result: Record<string, { adapter?: string; model?: string; timeoutMinutes?: number }> = {}
  for (const [key, item] of Object.entries(nextMap)) {
    const adapter = item.adapter.trim()
    const model = item.model.trim()
    const rawTimeout = item.timeoutMinutes
    const parsedTimeout = rawTimeout === '' || rawTimeout === null ? null : Number.parseInt(String(rawTimeout), 10)
    const timeout = parsedTimeout !== null && Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? Math.min(parsedTimeout, 1440) : null
    if (!adapter && !model && timeout === null) continue
    result[key] = {
      ...(adapter ? { adapter } : {}),
      ...(model ? { model } : {}),
      ...(timeout !== null ? { timeoutMinutes: timeout } : {}),
    }
  }
  return result
}

function onDifficultyChange(
  difficulty: string,
  field: 'adapter' | 'model' | 'timeoutMinutes',
  event: Event,
): void {
  const value = (event.target as HTMLInputElement | HTMLSelectElement).value
  if (field === 'adapter' && value && !props.modelsByAdapter[value]) emit('fetchModels', value, false)
  const prev = props.difficultyConfigs[difficulty] ?? { adapter: '', model: '', timeoutMinutes: '' }
  const nextItem = {
    ...prev,
    [field]: field === 'model' ? value.trim() : value,
  }
  if (field === 'adapter' && value === '') nextItem.model = ''
  const nextMap = { ...props.difficultyConfigs, [difficulty]: nextItem }
  emit('updateGlobal', { difficultyConfigs: buildDifficultyPayload(nextMap) }, '难度档路由')
}

const rolesOverridden = computed(() => props.isProjectScope && Object.hasOwn(props.collabOverrides, 'roles'))

function onCollabRoleAdapter(role: string, event: Event): void {
  if (!props.collabConfig) return
  const adapter = (event.target as HTMLSelectElement).value
  if (adapter && !props.modelsByAdapter[adapter]) emit('fetchModels', adapter, false)
  const nextRoles = { ...props.collabConfig.roles }
  if (!adapter) delete nextRoles[role]
  else nextRoles[role] = { adapter, ...(nextRoles[role]?.model ? { model: nextRoles[role]!.model } : {}) }
  emit('updateCollab', 'roles', nextRoles, `协同角色「${COLLAB_ROLE_LABELS[role] ?? role}」`)
}

function onCollabRoleModel(role: string, event: Event): void {
  if (!props.collabConfig) return
  const current = props.collabConfig.roles[role]
  if (!current) return
  const model = (event.target as HTMLInputElement).value.trim()
  const nextRoles = {
    ...props.collabConfig.roles,
    [role]: model ? { adapter: current.adapter, model } : { adapter: current.adapter },
  }
  emit('updateCollab', 'roles', nextRoles, `协同角色「${COLLAB_ROLE_LABELS[role] ?? role}」模型`)
}

const roleCandidateAdapters = computed(() => {
  if (props.collabAdapters.length) return props.collabAdapters
  return runtimeAdapters.value.map(a => ({ type: a.type, level: a.available ? 'A' : 'C' }))
})
</script>

<template>
  <!-- 卡片 1：默认 CLI 与按 CLI 独立配置 -->
  <section id="sec-default-cli" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>默认 CLI 与单工具独立配置</h3>
        <p>上方决定全局兜底 CLI；下方可自由切换并配置任意 CLI 的模型、权限与思考强度，不再强迫修改默认 CLI。</p>
      </div>
    </div>
    <div class="sc-card-body padded">
      <div class="sc-row" :class="{ 'global-locked': isProjectScope }" style="padding-top: 2px;">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">兜底默认 CLI Agent</span>
            <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
          </div>
          <p class="sc-desc">优先级：卡片既有会话 &gt; 手动指定 &gt; 用途/难度路由 &gt; 此默认值 &gt; 启动参数。</p>
        </div>
        <div class="sc-control">
          <select
            class="sc-select"
            aria-label="兜底默认 CLI Agent"
            :value="defaultAdapter"
            :disabled="isProjectScope"
            @change="onDefaultAdapterChange"
          >
            <option value="">跟随启动参数（当前：{{ adapterName(runtime?.defaultAdapter ?? 'codex') }}）</option>
            <option
              v-for="item in runtimeAdapters"
              :key="item.type"
              :value="item.type"
              :disabled="!item.available"
            >
              {{ adapterName(item.type) }}{{ item.available ? (item.version ? ` · ${item.version}` : '') : '（未检测到本机安装）' }}
            </option>
          </select>
        </div>
      </div>

      <!-- 按 CLI 独立配置 Tabs -->
      <div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:13px;">按 CLI 独立配置默认参数</strong>
          <span style="font-size:11.5px;color:var(--sc-ink-muted);">
            切换标签仅查看/编辑该 CLI，不会改变上方的全局默认 CLI
          </span>
        </div>

        <div class="sc-cli-pills" role="tablist" aria-label="选择要配置的 CLI" style="margin-bottom:12px;">
          <button
            v-for="item in runtimeAdapters"
            :key="item.type"
            type="button"
            role="tab"
            class="sc-cli-pill"
            :class="{ active: selectedCliTab === item.type }"
            :aria-selected="selectedCliTab === item.type"
            @click="selectCliTab(item.type)"
          >
            <span class="sc-cli-dot" :class="{ offline: !item.available }" />
            <span>{{ adapterName(item.type) }}</span>
            <span v-if="effectiveDefaultAdapter === item.type" class="sc-cli-default-mark">当前默认</span>
          </button>
        </div>

        <div class="sc-cli-panel">
          <div class="sc-row wide-control" :class="{ 'global-locked': isProjectScope }">
            <div class="sc-meta">
              <div class="sc-title-line">
                <span class="sc-title">{{ adapterName(selectedCliTab) }} 默认模型</span>
                <button
                  type="button"
                  class="sc-btn sm"
                  :disabled="selectedModelsState.loading"
                  @click="emit('fetchModels', selectedCliTab, true)"
                >
                  <RefreshCw :size="12" :class="{ 'sc-spin': selectedModelsState.loading }" />
                  {{ selectedModelsState.loading ? '拉取中…' : '刷新模型列表' }}
                </button>
                <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
              </div>
              <p v-if="selectedModelsState.error" class="sc-desc" style="color:var(--sc-warn);">
                {{ selectedModelsState.error }}（仍可直接输入自定义模型 ID）
              </p>
              <p v-else class="sc-desc">
                已加载 {{ selectedModelsState.models.length }} 个可选模型（来源：{{
                  selectedModelsState.source === 'cli' ? 'CLI 实时查询' :
                  selectedModelsState.source === 'config' ? '本机配置 + 官方预设' :
                  '官方常用预设'
                }}），支持下拉直选或手动输入自定义模型 ID。
              </p>
            </div>
            <div class="sc-control">
              <input
                class="sc-input mono"
                :list="`sc-models-${selectedCliTab}`"
                :value="defaultModels[selectedCliTab] ?? ''"
                :disabled="isProjectScope"
                maxlength="200"
                :aria-label="`${adapterName(selectedCliTab)} 默认模型`"
                :placeholder="`跟随 ${adapterName(selectedCliTab)} 默认模型`"
                @change="onCliModelChange"
              />
              <datalist :id="`sc-models-${selectedCliTab}`">
                <option v-for="m in selectedModelsState.models" :key="m.id" :value="m.id">
                  {{ m.label }}{{ m.isDefault ? '（默认）' : '' }}
                </option>
              </datalist>
            </div>
          </div>

          <div class="sc-row wide-control" :class="{ 'global-locked': isProjectScope }">
            <div class="sc-meta">
              <div class="sc-title-line">
                <span class="sc-title">{{ adapterName(selectedCliTab) }} 默认权限模式</span>
              </div>
              <p class="sc-desc">未显式指定权限的新执行使用此档位，按 CLI 独立记住。</p>
            </div>
            <div class="sc-control">
              <select
                class="sc-select"
                :value="defaultPermissionModes[selectedCliTab] ?? ''"
                :disabled="isProjectScope"
                :aria-label="`${adapterName(selectedCliTab)} 默认权限模式`"
                @change="onCliPermissionChange"
              >
                <option v-for="opt in selectedPermissionOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </div>
          </div>

          <div class="sc-row wide-control" :class="{ 'global-locked': isProjectScope }">
            <div class="sc-meta">
              <div class="sc-title-line">
                <span class="sc-title">{{ adapterName(selectedCliTab) }} 默认思考强度</span>
              </div>
              <p class="sc-desc">
                {{ selectedModelsState.supportedEfforts.length
                  ? `控制模型推理深度，当前支持：${selectedModelsState.supportedEfforts.join(' / ')}`
                  : `${adapterName(selectedCliTab)} CLI 暂不支持通过命令行参数指定思考强度。` }}
              </p>
            </div>
            <div class="sc-control">
              <div v-if="selectedModelsState.supportedEfforts.length" class="sc-segmented" role="group" :aria-label="`${adapterName(selectedCliTab)} 默认思考强度`">
                <button
                  type="button"
                  :disabled="isProjectScope"
                  :class="{ active: (defaultThinkingEfforts[selectedCliTab] ?? '') === '' }"
                  @click="onCliEffortChange('')"
                >默认</button>
                <button
                  v-for="effort in selectedModelsState.supportedEfforts"
                  :key="effort"
                  type="button"
                  :disabled="isProjectScope"
                  :class="{ active: defaultThinkingEfforts[selectedCliTab] === effort }"
                  @click="onCliEffortChange(effort)"
                >{{ effort }}</button>
              </div>
              <span v-else style="font-size:12px;color:var(--sc-ink-muted);">不可配置</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>

  <SettingsAssistantMemory
    v-if="assistantMemory"
    :value="assistantMemory"
    :project-scope="isProjectScope"
    :saving="saving"
    :isolation="runtime?.assistantMemoryIsolation"
    @save="emit('updateGlobal', { assistantMemory: $event }, 'AI 助手内存保护')"
  />

  <!-- 卡片 2：主控 Agent 与用途路由 -->
  <section id="sec-purpose-route" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>主控 Agent 与用途路由</h3>
        <p>按任务用途精确指定执行 CLI 与模型；模型输入框自动复用对应 CLI 的候选模型列表。</p>
      </div>
      <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
    </div>
    <div class="sc-card-body padded">
      <div class="sc-row wide-control" :class="{ 'global-locked': isProjectScope }" style="padding-top:0;">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">主控 Agent（Lead / 拆解与分派）</span>
          </div>
          <p class="sc-desc">负责任务分诊、计划制定与变更审查，不建卡、不移卡、不绕过状态机。</p>
        </div>
        <div class="sc-control" style="display:grid;grid-template-columns:138px minmax(0,1fr);gap:8px;">
          <select
            class="sc-select"
            aria-label="主 Agent CLI"
            :value="masterAdapter"
            :disabled="isProjectScope"
            @change="onMasterAdapterChange"
          >
            <option value="">跟随默认</option>
            <option v-for="item in runtimeAdapters" :key="item.type" :value="item.type" :disabled="!item.available">
              {{ adapterName(item.type) }}
            </option>
          </select>
          <input
            class="sc-input mono"
            list="sc-master-models"
            aria-label="主 Agent 模型"
            :value="masterModel"
            :disabled="isProjectScope"
            maxlength="200"
            placeholder="留空使用 CLI 默认模型"
            @change="onMasterModelChange"
          />
          <datalist id="sc-master-models">
            <option v-for="m in masterModelSuggestions" :key="m.id" :value="m.id">{{ m.label }}</option>
          </datalist>
        </div>
      </div>

      <div style="overflow-x:auto;" :class="{ 'global-locked': isProjectScope }">
        <table class="sc-route-grid" aria-label="用途路由映射">
          <thead>
            <tr>
              <th style="width:36%;">执行用途</th>
              <th style="width:28%;">指定 CLI</th>
              <th>指定模型（支持下拉联想）</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="purpose in PURPOSE_OPTIONS" :key="purpose.value">
              <td class="sc-route-name">
                <strong>{{ purpose.label }}</strong>
                <small>{{ purpose.hint }}</small>
              </td>
              <td>
                <select
                  class="sc-select"
                  :value="purposeRoutings[purpose.value]?.adapter ?? ''"
                  :disabled="isProjectScope"
                  :aria-label="`${purpose.label} 使用的 CLI`"
                  @change="onPurposeAdapterChange(purpose.value, purpose.label, $event)"
                >
                  <option value="">不覆盖（走难度/默认）</option>
                  <option v-for="item in runtimeAdapters" :key="item.type" :value="item.type" :disabled="!item.available">
                    {{ adapterName(item.type) }}
                  </option>
                </select>
              </td>
              <td>
                <input
                  class="sc-input mono"
                  :list="`sc-pm-${purpose.value}`"
                  :value="purposeRoutings[purpose.value]?.model ?? ''"
                  :disabled="isProjectScope || !(purposeRoutings[purpose.value]?.adapter)"
                  :placeholder="purposeRoutings[purpose.value]?.adapter ? 'CLI 默认模型（点击可选）' : '请先选择 CLI'"
                  maxlength="200"
                  :aria-label="`${purpose.label} 使用的模型`"
                  @change="onPurposeModelChange(purpose.value, purpose.label, $event)"
                />
                <datalist :id="`sc-pm-${purpose.value}`">
                  <option
                    v-for="m in adapterModelsFor(purposeRoutings[purpose.value]?.adapter ?? '')"
                    :key="m.id"
                    :value="m.id"
                  >{{ m.label }}</option>
                </datalist>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- 卡片 3：难度档兜底路由 + 协同角色覆盖 -->
  <section id="sec-diff-route" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>难度档兜底路由</h3>
        <p>当用途未单独覆盖时，按规则自动评估的任务复杂度选择模型与独立超时。</p>
      </div>
      <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
    </div>
    <div class="sc-card-body padded">
      <div style="overflow-x:auto;" :class="{ 'global-locked': isProjectScope }">
        <table class="sc-route-grid" aria-label="难度档映射">
          <thead>
            <tr>
              <th style="width:34%;">难度档位</th>
              <th style="width:24%;">CLI</th>
              <th style="width:26%;">模型</th>
              <th>超时（分）</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="diff in DIFFICULTY_OPTIONS" :key="diff.value">
              <td class="sc-route-name">
                <strong>{{ diff.label }}</strong>
                <small>{{ diff.hint }}</small>
              </td>
              <td>
                <select
                  class="sc-select"
                  :value="difficultyConfigs[diff.value]?.adapter ?? ''"
                  :disabled="isProjectScope"
                  :aria-label="`${diff.label} 使用的 CLI`"
                  @change="onDifficultyChange(diff.value, 'adapter', $event)"
                >
                  <option value="">不覆盖</option>
                  <option v-for="item in runtimeAdapters" :key="item.type" :value="item.type" :disabled="!item.available">
                    {{ adapterName(item.type) }}
                  </option>
                </select>
              </td>
              <td>
                <input
                  class="sc-input mono"
                  :list="`sc-dm-${diff.value}`"
                  :value="difficultyConfigs[diff.value]?.model ?? ''"
                  :disabled="isProjectScope || !(difficultyConfigs[diff.value]?.adapter)"
                  :placeholder="difficultyConfigs[diff.value]?.adapter ? '默认模型' : '先选 CLI'"
                  maxlength="200"
                  :aria-label="`${diff.label} 使用的模型`"
                  @change="onDifficultyChange(diff.value, 'model', $event)"
                />
                <datalist :id="`sc-dm-${diff.value}`">
                  <option
                    v-for="m in adapterModelsFor(difficultyConfigs[diff.value]?.adapter ?? '')"
                    :key="m.id"
                    :value="m.id"
                  >{{ m.label }}</option>
                </datalist>
              </td>
              <td>
                <input
                  class="sc-input"
                  type="number"
                  min="1"
                  max="1440"
                  :value="difficultyConfigs[diff.value]?.timeoutMinutes ?? ''"
                  :disabled="isProjectScope"
                  placeholder="默认"
                  :aria-label="`${diff.label} 超时(分钟)`"
                  @change="onDifficultyChange(diff.value, 'timeoutMinutes', $event)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- 卡片 4：协同角色模型覆盖（支持项目级覆盖！） -->
  <section v-if="collabConfig" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>协同角色模型覆盖（支持项目级覆盖）</h3>
        <p>为拆分者、主 Agent、前后端、文档、测试角色单独指定 CLI 与模型；未指定时沿用上方路由。</p>
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <span v-if="rolesOverridden" class="sc-tag sc-tag-override">已覆盖</span>
        <button
          v-if="rolesOverridden"
          type="button"
          class="sc-reset-link"
          @click="emit('resetCollab', 'roles', '协同角色配置')"
        >恢复继承</button>
        <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
      </div>
    </div>
    <div class="sc-card-body padded">
      <div style="overflow-x:auto;">
        <table class="sc-route-grid" aria-label="协同角色模型覆盖">
          <thead>
            <tr>
              <th style="width:28%;">协同角色</th>
              <th style="width:32%;">指定 CLI</th>
              <th>指定模型</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(label, role) in COLLAB_ROLE_LABELS" :key="role">
              <td class="sc-route-name">
                <strong>{{ label }}</strong>
                <small>{{ role === 'lead' || role === 'split' ? '需只读能力（不可用等级 C）' : `角色标识：${role}` }}</small>
              </td>
              <td>
                <select
                  class="sc-select"
                  :value="collabConfig.roles[role]?.adapter ?? ''"
                  :aria-label="`${label} CLI`"
                  @change="onCollabRoleAdapter(role, $event)"
                >
                  <option value="">沿用路由</option>
                  <option
                    v-for="a in roleCandidateAdapters"
                    :key="a.type"
                    :value="a.type"
                    :disabled="['lead', 'split'].includes(role) && a.level === 'C'"
                  >
                    {{ adapterName(a.type) }} · 等级 {{ a.level }}
                  </option>
                </select>
              </td>
              <td>
                <input
                  class="sc-input mono"
                  :list="`sc-role-${role}`"
                  :value="collabConfig.roles[role]?.model ?? ''"
                  :disabled="!collabConfig.roles[role]"
                  :placeholder="collabConfig.roles[role] ? '默认模型（点击可选）' : '跟随路由'"
                  :aria-label="`${label} 模型`"
                  @change="onCollabRoleModel(role, $event)"
                />
                <datalist :id="`sc-role-${role}`">
                  <option
                    v-for="m in adapterModelsFor(collabConfig.roles[role]?.adapter ?? '')"
                    :key="m.id"
                    :value="m.id"
                  >{{ m.label }}</option>
                </datalist>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>

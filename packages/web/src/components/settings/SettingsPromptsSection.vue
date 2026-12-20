<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { History, RotateCcw, Trash2 } from '@lucide/vue'
import type { PromptProfile, UpdateSettingsInput } from '@zephyr-kanban/core'
import { request } from '../../api/client.ts'
import { RECOMMENDED_SYSTEM_PROMPT, type EditablePromptProfile } from './settings-meta.ts'

interface TemplateVersion {
  version: number
  body: string
  hash: string
  created_at: number
}

const props = defineProps<{
  scope: string
  autoLoadRepoRules: boolean
  autoInjectEnvironment: boolean
  systemPrompt: string
  promptProfiles: readonly EditablePromptProfile[]
  collabTemplates: readonly string[]
}>()

const emit = defineEmits<{
  updateGlobal: [patch: UpdateSettingsInput, label: string]
  dirtyChange: [dirty: boolean]
  saved: [label: string]
  error: [message: string]
}>()

const isProjectScope = computed(() => props.scope !== 'global')

// ===== 全局系统提示词：显式保存草稿 =====
const systemPromptDraft = ref(props.systemPrompt)
watch(() => props.systemPrompt, next => {
  systemPromptDraft.value = next
})
const sysDirty = computed(() => systemPromptDraft.value !== props.systemPrompt)

function saveSystemPrompt(): void {
  emit('updateGlobal', { systemPrompt: systemPromptDraft.value }, '全局系统提示词')
}

function discardSystemPrompt(): void {
  systemPromptDraft.value = props.systemPrompt
}

function insertRecommended(): void {
  systemPromptDraft.value = systemPromptDraft.value.trim() === ''
    ? RECOMMENDED_SYSTEM_PROMPT
    : `${systemPromptDraft.value.trim()}\n\n${RECOMMENDED_SYSTEM_PROMPT}`
}

// ===== 技术栈自动匹配模板（默认折叠摘要，点击展开） =====
const localProfiles = ref<EditablePromptProfile[]>([])
const expandedProfileId = ref<string | null>(null)

watch(
  () => props.promptProfiles,
  list => {
    localProfiles.value = list.map(item => ({ ...item }))
    if (expandedProfileId.value && !list.some(item => item.id === expandedProfileId.value)) {
      expandedProfileId.value = null
    }
  },
  { immediate: true, deep: true },
)

function serializeProfiles(list: readonly EditablePromptProfile[]): readonly PromptProfile[] {
  return list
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

function persistProfiles(label: string): void {
  emit('updateGlobal', { promptProfiles: serializeProfiles(localProfiles.value) }, label)
}

function addProfile(preset?: 'vue-nuxt' | 'prisma'): void {
  const id = `profile-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  if (preset === 'vue-nuxt') {
    localProfiles.value.push({
      id,
      name: 'Vue 3 / Nuxt 开发习惯',
      enabled: true,
      matchDepsText: 'vue, nuxt',
      matchFilesText: 'nuxt.config.ts',
      content: '- Vue 组件统一使用 <script setup lang="ts"> 与 Composition API。\n- 优先复用项目已有组件、样式 token 与工具函数，不引入冗余依赖。\n- Nuxt 服务端接口放在 server/api/，保持参数校验与错误码口径一致。',
    })
  } else if (preset === 'prisma') {
    localProfiles.value.push({
      id,
      name: 'Prisma 数据库习惯',
      enabled: true,
      matchDepsText: 'prisma, @prisma/client',
      matchFilesText: 'prisma/schema.prisma',
      content: '- 严禁执行 prisma migrate reset 或清空用户本地数据。\n- 修改 schema 后同步核对已有接口返回值与脱敏逻辑，避免泄露密钥或敏感字段。',
    })
  } else {
    localProfiles.value.push({
      id,
      name: '新习惯模板',
      enabled: true,
      matchDepsText: '',
      matchFilesText: '',
      content: '',
    })
  }
  expandedProfileId.value = id
  persistProfiles('新增技术栈模板')
}

function toggleProfileEnabled(id: string): void {
  const item = localProfiles.value.find(p => p.id === id)
  if (!item) return
  item.enabled = !item.enabled
  persistProfiles(`模板「${item.name || '未命名'}」开关`)
}

function removeProfile(id: string): void {
  localProfiles.value = localProfiles.value.filter(p => p.id !== id)
  if (expandedProfileId.value === id) expandedProfileId.value = null
  persistProfiles('删除技术栈模板')
}

function profileChips(profile: EditablePromptProfile): string[] {
  return [
    ...profile.matchDepsText.split(/[,，\s]+/),
    ...profile.matchFilesText.split(/[,，\n]+/),
  ].map(s => s.trim()).filter(Boolean)
}

// ===== 协同角色模板（直接接入 /api/v1/collaboration/templates/:name，支持全局/项目作用域） =====
const TEMPLATE_LABELS: Readonly<Record<string, string>> = {
  'solo.execute': '独立执行 (solo.execute)',
  'split.feature': '拆分功能 (split.feature)',
  'lead.triage': '任务分诊 (lead.triage)',
  'lead.analyze': '制定计划 (lead.analyze)',
  'worker.backend': '后端开发 (worker.backend)',
  'worker.frontend': '前端开发 (worker.frontend)',
  'worker.docs': '文档编写 (worker.docs)',
  'worker.test': '测试验证 (worker.test)',
  'lead.review': '审查变更 (lead.review)',
  'lead.rework': '问题返工 (lead.rework)',
  'lead.answer': '解答实现问题 (lead.answer)',
  'lead.reject': '验收驳回 (lead.reject)',
  'lead.handoff': '任务交接 (lead.handoff)',
  'protocol.repair': '修复输出格式 (protocol.repair)',
}

const REQUIRED_VARS = [
  { key: '{{card.title}}', label: '{{card.title}}' },
  { key: '{{acceptance}}', label: '{{acceptance}}' },
  { key: '{{context}}', label: '{{context}}' },
] as const

const templateNames = computed(() =>
  props.collabTemplates.length ? props.collabTemplates : Object.keys(TEMPLATE_LABELS),
)
const selectedRoleKey = ref('solo.execute')
const roleVersion = ref<TemplateVersion | null>(null)
const roleHistory = ref<TemplateVersion[]>([])
const roleDraft = ref('')
const roleLoading = ref(false)
const roleSaving = ref(false)
const roleError = ref('')
const showHistory = ref(false)
const roleEditorRef = ref<HTMLTextAreaElement | null>(null)

const roleDirty = computed(() => !!roleVersion.value && roleDraft.value !== roleVersion.value.body)
const missingVars = computed(() => REQUIRED_VARS.filter(v => !roleDraft.value.includes(v.key)))
const roleSourceLabel = computed(() => {
  if (roleHistory.value[0]?.body) return `版本 ${roleHistory.value[0].version}`
  if (roleVersion.value?.version) return isProjectScope.value ? '继承全局' : `版本 ${roleVersion.value.version}`
  return '内置默认'
})

function roleTemplateUrl(): string {
  const base = `/api/v1/collaboration/templates/${encodeURIComponent(selectedRoleKey.value)}`
  return isProjectScope.value ? `${base}?project=${encodeURIComponent(props.scope)}` : base
}

async function loadRoleTemplate(): Promise<void> {
  roleLoading.value = true
  roleError.value = ''
  showHistory.value = false
  try {
    const result = await request<{ current: TemplateVersion; versions: TemplateVersion[] }>(roleTemplateUrl())
    roleVersion.value = result.current
    roleHistory.value = result.versions
    roleDraft.value = result.current.body
  } catch (cause) {
    roleError.value = cause instanceof Error ? cause.message : '加载角色模板失败'
    roleVersion.value = null
    roleHistory.value = []
  } finally {
    roleLoading.value = false
  }
}

watch(() => [props.scope, selectedRoleKey.value] as const, () => {
  void loadRoleTemplate()
}, { immediate: true })

function onSelectRoleTemplate(event: Event): void {
  const next = (event.target as HTMLSelectElement).value
  if (next === selectedRoleKey.value) return
  if (roleDirty.value && !window.confirm('切换模板将丢弃当前未保存的角色提示词，继续吗？')) {
    ;(event.target as HTMLSelectElement).value = selectedRoleKey.value
    return
  }
  selectedRoleKey.value = next
}

async function insertRoleVar(key: string): Promise<void> {
  const el = roleEditorRef.value
  if (!el) {
    roleDraft.value += key
    return
  }
  const start = el.selectionStart ?? roleDraft.value.length
  const end = el.selectionEnd ?? roleDraft.value.length
  roleDraft.value = roleDraft.value.slice(0, start) + key + roleDraft.value.slice(end)
  await nextTick()
  el.focus()
  el.setSelectionRange(start + key.length, start + key.length)
}

async function saveRoleTemplate(reset = false): Promise<void> {
  if (reset) {
    const msg = isProjectScope.value
      ? '清除当前项目的此角色模板，恢复继承全局提示词？'
      : '恢复此角色模板为系统内置提示词？'
    if (!window.confirm(msg)) return
  }
  roleSaving.value = true
  roleError.value = ''
  try {
    await request(roleTemplateUrl(), {
      method: 'PUT',
      body: JSON.stringify({ body: reset ? '' : roleDraft.value }),
    })
    await loadRoleTemplate()
    emit('saved', reset ? `已恢复角色模板 ${selectedRoleKey.value}` : `角色模板 ${selectedRoleKey.value}`)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '保存角色模板失败'
    roleError.value = message
    emit('error', message)
  } finally {
    roleSaving.value = false
  }
}

function discardRoleTemplate(): void {
  if (roleVersion.value) roleDraft.value = roleVersion.value.body
}

watch([sysDirty, roleDirty], ([a, b]) => {
  emit('dirtyChange', a || b)
}, { immediate: true })
</script>

<template>
  <!-- 注入顺序总览 -->
  <div class="sc-pipeline-strip" aria-label="提示词注入顺序">
    <span style="font-weight:600;color:var(--sc-ink-sec);margin-right:2px;">注入顺序：</span>
    <span class="sc-pipe-step"><span class="sc-pipe-num">1</span>全局系统提示词</span>
    <span class="sc-pipe-arrow">→</span>
    <span class="sc-pipe-step"><span class="sc-pipe-num">2</span>技术栈自动模板</span>
    <span class="sc-pipe-arrow">→</span>
    <span class="sc-pipe-step"><span class="sc-pipe-num">3</span>仓库规则 &amp; 环境</span>
    <span class="sc-pipe-arrow">→</span>
    <span class="sc-pipe-step"><span class="sc-pipe-num">4</span>协同角色模板</span>
  </div>

  <!-- 卡片 1：自动注入 -->
  <section id="sec-prompt-auto" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>上下文自动注入</h3>
        <p>让不同 CLI 共享同一套仓库规范与本机环境事实，减少反复试错。</p>
      </div>
      <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
    </div>
    <div class="sc-card-body">
      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">自动读取仓库根目录 AGENTS.md / CLAUDE.md</span>
          </div>
          <p class="sc-desc">统一注入所有 CLI（Claude / Codex / Command Code / Kimi），避免不同工具各自为政。</p>
        </div>
        <div class="sc-control align-end">
          <button
            type="button"
            class="sc-switch"
            role="switch"
            :aria-checked="autoLoadRepoRules"
            aria-label="自动读取仓库根目录 AGENTS.md / CLAUDE.md"
            :disabled="isProjectScope"
            @click="emit('updateGlobal', { autoLoadRepoRules: !autoLoadRepoRules }, '自动读取仓库规则')"
          />
        </div>
      </div>

      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">自动探测并注入运行环境画像</span>
          </div>
          <p class="sc-desc">零 LLM 耗时探测 OS / Shell、仓库换行符（LF/CRLF）、包管理器与 package.json 实际脚本。</p>
        </div>
        <div class="sc-control align-end">
          <button
            type="button"
            class="sc-switch"
            role="switch"
            :aria-checked="autoInjectEnvironment"
            aria-label="自动探测并注入运行环境画像"
            :disabled="isProjectScope"
            @click="emit('updateGlobal', { autoInjectEnvironment: !autoInjectEnvironment }, '自动注入运行环境')"
          />
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片 2：全局系统提示词（显式保存） -->
  <section id="sec-prompt-global" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>全局系统提示词（类似全局 CLAUDE.md / AGENTS.md）</h3>
        <p>长文本编辑采用显式「保存提示词」，避免编辑到一半失焦误提交。</p>
      </div>
      <button
        type="button"
        class="sc-btn sm"
        :disabled="isProjectScope"
        @click="insertRecommended"
      >+ 插入推荐中文基线</button>
    </div>
    <div class="sc-card-body padded">
      <textarea
        v-model="systemPromptDraft"
        class="sc-textarea"
        rows="6"
        maxlength="16384"
        :disabled="isProjectScope"
        aria-label="全局系统提示词"
        placeholder="在这里写下适用于所有项目的个人开发习惯与硬约束（支持 Markdown）…"
      />
      <div class="sc-editor-footer">
        <div>
          <span v-if="sysDirty" class="sc-dirty-dot">有未保存的编辑</span>
          <span v-else>
            已保存 · {{ systemPromptDraft.length }} 字符（约 {{ Math.ceil(systemPromptDraft.length / 3) }} tokens）
          </span>
        </div>
        <div class="sc-editor-actions">
          <button type="button" class="sc-btn ghost sm" :disabled="!sysDirty || isProjectScope" @click="discardSystemPrompt">
            放弃改动
          </button>
          <button type="button" class="sc-btn primary sm" :disabled="!sysDirty || isProjectScope" @click="saveSystemPrompt">
            保存提示词
          </button>
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片 3：技术栈自动匹配模板（默认折叠摘要行） -->
  <section id="sec-prompt-profiles" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>技术栈自动匹配模板</h3>
        <p>按项目 package.json 依赖名或根目录特征文件自动命中并注入（均留空则对所有项目生效）。</p>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button type="button" class="sc-btn sm" :disabled="isProjectScope" @click="addProfile('vue-nuxt')">+ Vue / Nuxt</button>
        <button type="button" class="sc-btn sm" :disabled="isProjectScope" @click="addProfile('prisma')">+ Prisma</button>
        <button type="button" class="sc-btn sm" :disabled="isProjectScope" @click="addProfile()">+ 自定义</button>
      </div>
    </div>
    <div class="sc-card-body padded">
      <div v-if="localProfiles.length === 0" class="sc-empty-box">
        还没有技术栈习惯模板，点击右上角按钮快速添加。
      </div>

      <div
        v-for="profile in localProfiles"
        :key="profile.id"
        class="sc-profile-card"
        :class="{ 'is-collapsed': expandedProfileId !== profile.id }"
      >
        <div class="sc-profile-head">
          <button
            type="button"
            class="sc-switch"
            role="switch"
            :aria-checked="profile.enabled"
            :aria-label="`启停模板 ${profile.name}`"
            :disabled="isProjectScope"
            @click="toggleProfileEnabled(profile.id)"
          />
          <input
            v-if="expandedProfileId === profile.id"
            v-model="profile.name"
            class="sc-input"
            style="font-weight:600;flex:1;"
            placeholder="模板名称（如 Vue 3 + Nuxt）"
            maxlength="80"
            :disabled="isProjectScope"
            @change="persistProfiles(`模板「${profile.name}」`)"
          />
          <div v-else class="sc-profile-summary-meta">
            <span class="sc-profile-summary-title">{{ profile.name || '未命名模板' }}</span>
            <span v-for="chip in profileChips(profile)" :key="chip" class="sc-profile-chip">{{ chip }}</span>
            <span v-if="profileChips(profile).length === 0" class="sc-profile-chip">全部项目</span>
          </div>
          <button
            type="button"
            class="sc-btn sm"
            @click="expandedProfileId = expandedProfileId === profile.id ? null : profile.id"
          >{{ expandedProfileId === profile.id ? '收起' : '编辑' }}</button>
          <button
            type="button"
            class="sc-btn danger sm"
            :disabled="isProjectScope"
            aria-label="删除模板"
            @click="removeProfile(profile.id)"
          ><Trash2 :size="13" /></button>
        </div>

        <div v-if="expandedProfileId === profile.id" class="sc-profile-body">
          <div class="sc-profile-matchers">
            <label>
              匹配依赖（逗号分隔）
              <input
                v-model="profile.matchDepsText"
                class="sc-input mono"
                placeholder="如 vue, nuxt, react"
                :disabled="isProjectScope"
                @change="persistProfiles(`模板「${profile.name}」`)"
              />
            </label>
            <label>
              匹配文件（逗号分隔）
              <input
                v-model="profile.matchFilesText"
                class="sc-input mono"
                placeholder="如 prisma/schema.prisma, go.mod"
                :disabled="isProjectScope"
                @change="persistProfiles(`模板「${profile.name}」`)"
              />
            </label>
          </div>
          <textarea
            v-model="profile.content"
            class="sc-textarea"
            rows="4"
            maxlength="8192"
            :disabled="isProjectScope"
            placeholder="命中该项目时自动注入的习惯与规范（Markdown）…"
            @change="persistProfiles(`模板「${profile.name}」`)"
          />
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片 4：协同角色模板（支持全局与项目级覆盖） -->
  <section id="sec-prompt-roles" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>
          协同角色模板
          <span class="sc-tag sc-tag-override" style="margin-left:6px;">{{ roleSourceLabel }}</span>
        </h3>
        <p>支持全局与项目级版本化管理，自动校验必需模板变量，输出协议由引擎自动附加。</p>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <select
          class="sc-select"
          style="width:240px;"
          aria-label="选择协同角色模板"
          :value="selectedRoleKey"
          :disabled="roleLoading || roleSaving"
          @change="onSelectRoleTemplate"
        >
          <option v-for="key in templateNames" :key="key" :value="key">
            {{ TEMPLATE_LABELS[key] ?? key }}
          </option>
        </select>
        <button type="button" class="sc-btn sm" :disabled="roleLoading" @click="showHistory = !showHistory">
          <History :size="13" />
          {{ showHistory ? '返回编辑' : `历史 (${roleHistory.length})` }}
        </button>
      </div>
    </div>
    <div class="sc-card-body padded">
      <div v-if="roleError" class="sc-field-feedback err" role="alert">{{ roleError }}</div>
      <div v-if="roleLoading && !roleVersion" class="sc-empty-box">正在加载角色模板…</div>

      <template v-else-if="showHistory">
        <div v-if="roleHistory.length === 0" class="sc-empty-box">当前作用域尚未保存过自定义版本。</div>
        <div v-for="item in roleHistory" :key="item.version" class="sc-profile-card">
          <div class="sc-profile-head">
            <strong style="font-size:13px;">版本 {{ item.version }}</strong>
            <span style="font-size:12px;color:var(--sc-ink-muted);margin-left:auto;">
              {{ new Date(item.created_at).toLocaleString('zh-CN') }}
            </span>
            <button
              v-if="item.body"
              type="button"
              class="sc-btn sm"
              @click="roleDraft = item.body; showHistory = false"
            >载入此版本</button>
          </div>
          <pre style="margin:0;white-space:pre-wrap;font-family:var(--font-mono);font-size:12px;background:var(--sc-rail);padding:10px;border-radius:8px;max-height:180px;overflow:auto;">{{ item.body || '（已恢复默认）' }}</pre>
        </div>
      </template>

      <template v-else-if="roleVersion">
        <div class="sc-var-chips">
          <span>必需变量（点击插入）：</span>
          <button
            v-for="item in REQUIRED_VARS"
            :key="item.key"
            type="button"
            class="sc-var-chip"
            :class="{ missing: !roleDraft.includes(item.key) }"
            :disabled="roleSaving"
            @click="insertRoleVar(item.key)"
          >{{ item.label }}</button>
        </div>

        <textarea
          ref="roleEditorRef"
          v-model="roleDraft"
          class="sc-textarea mono"
          rows="6"
          maxlength="65535"
          spellcheck="false"
          :disabled="roleSaving"
          aria-label="协同角色模板正文"
        />

        <div v-if="missingVars.length > 0" class="sc-field-feedback err" role="alert">
          缺少必需变量：{{ missingVars.map(v => v.key).join('、') }}，请点击上方标签插入后保存。
        </div>

        <div class="sc-editor-footer">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <button
              type="button"
              class="sc-btn ghost sm"
              :disabled="roleSaving"
              @click="saveRoleTemplate(true)"
            >
              <RotateCcw :size="12" />
              {{ isProjectScope ? '恢复继承全局' : '恢复内置默认' }}
            </button>
            <span v-if="roleDirty" class="sc-dirty-dot">角色模板已修改（未保存）</span>
            <span v-else>{{ roleDraft.length }} 字符 · 作用域：{{ isProjectScope ? '当前项目' : '全局默认' }}</span>
          </div>
          <div class="sc-editor-actions">
            <button type="button" class="sc-btn ghost sm" :disabled="!roleDirty || roleSaving" @click="discardRoleTemplate">
              放弃
            </button>
            <button
              type="button"
              class="sc-btn primary sm"
              :disabled="!roleDirty || roleSaving || missingVars.length > 0"
              @click="saveRoleTemplate(false)"
            >{{ roleSaving ? '保存中…' : '保存新版本' }}</button>
          </div>
        </div>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronRight } from '@lucide/vue'
import type { Config, UpdateSettingsInput } from '@zephyr-kanban/core'

const props = defineProps<{
  isProjectScope: boolean
  orchestrationEnabled: boolean
  orchestrationMaxWorkers: number
  orchestrationTimeoutMinutes: number
  dailyTokenLimit: number | null
  overLimitBehavior: 'reject' | 'warn'
  decisionRetentionDays: number
  collabConfig: Config | null
  collabOverrides: Partial<Config>
}>()

const emit = defineEmits<{
  updateGlobal: [patch: UpdateSettingsInput, label: string]
  updateCollab: [key: keyof Config, value: unknown, label: string]
  resetCollab: [key: keyof Config, label: string]
  updateUnifiedTimeout: [minutes: number]
  toast: [message: string]
}>()

const showAdvanced = ref(false)
const sensitiveText = ref('')
const glueText = ref('')

watch(
  () => props.collabConfig,
  cfg => {
    if (!cfg) return
    sensitiveText.value = cfg.sensitive.join('\n')
    glueText.value = cfg.glue.join('\n')
  },
  { immediate: true },
)

function isOverridden(key: keyof Config): boolean {
  return props.isProjectScope && Object.hasOwn(props.collabOverrides, key)
}

const effectiveTimeoutMinutes = computed(() => {
  if (props.isProjectScope && props.collabConfig) return props.collabConfig.timeoutMinutes
  if (props.collabConfig) return Math.min(props.orchestrationTimeoutMinutes, props.collabConfig.timeoutMinutes)
  return props.orchestrationTimeoutMinutes
})

function toggleCondition(cond: string, checked: boolean): void {
  if (!props.collabConfig) return
  const current = props.collabConfig.conditions
  const next = checked ? Array.from(new Set([...current, cond])) : current.filter(item => item !== cond)
  emit('updateCollab', 'conditions', next, '高风险审批条件')
}

function clampAndEmitCollabInt(key: keyof Config, label: string, min: number, max: number, event: Event): void {
  const input = event.target as HTMLInputElement
  const raw = Number.parseInt(input.value, 10)
  if (!Number.isFinite(raw)) {
    input.value = String(props.collabConfig?.[key] ?? min)
    emit('toast', `${label}必须为有效整数，已恢复原值`)
    return
  }
  const clamped = Math.min(Math.max(raw, min), max)
  if (clamped !== raw) {
    input.value = String(clamped)
    emit('toast', `${label}已夹紧至合法范围（${min}–${max}）`)
  }
  emit('updateCollab', key, clamped, label)
}

function onUnifiedTimeoutChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const raw = Number.parseInt(input.value, 10)
  if (!Number.isFinite(raw)) {
    input.value = String(effectiveTimeoutMinutes.value)
    emit('toast', '整卡执行超时必须为有效整数')
    return
  }
  const clamped = Math.min(Math.max(raw, 1), 1440)
  if (clamped !== raw) {
    input.value = String(clamped)
    emit('toast', '整卡执行超时已夹紧至 1–1440 分钟')
  }
  emit('updateUnifiedTimeout', clamped)
}

function onMaxWorkersChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const raw = Number.parseInt(input.value, 10)
  if (!Number.isFinite(raw)) {
    input.value = String(props.orchestrationMaxWorkers)
    emit('toast', '单组 Worker 上限必须为 1–5 之间的整数')
    return
  }
  const clamped = Math.min(Math.max(raw, 1), 5)
  if (clamped !== raw) {
    input.value = String(clamped)
    emit('toast', '单组 Worker 上限已夹紧至 1–5')
  }
  emit('updateGlobal', { orchestrationMaxWorkers: clamped }, '单组 Worker 上限')
}

function onDailyTokenLimitChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const trimmed = input.value.trim()
  if (trimmed === '') {
    emit('updateGlobal', { dailyTokenLimit: null }, '日 Token 上限')
    return
  }
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    input.value = props.dailyTokenLimit === null ? '' : String(props.dailyTokenLimit)
    emit('toast', '日 Token 上限需为正整数（留空不设限）')
    return
  }
  emit('updateGlobal', { dailyTokenLimit: parsed }, '日 Token 上限')
}

function onRetentionDaysChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const parsed = Number.parseInt(input.value, 10)
  if (!Number.isFinite(parsed)) {
    input.value = String(props.decisionRetentionDays)
    emit('toast', '保留天数必须为有效整数')
    return
  }
  const clamped = Math.min(Math.max(parsed, 1), 3650)
  if (clamped !== parsed) {
    input.value = String(clamped)
    emit('toast', '决策日志保留天数已夹紧至 1–3650 天')
  }
  emit('updateGlobal', { decisionRetentionDays: clamped }, '决策日志保留天数')
}

function savePatterns(key: 'sensitive' | 'glue', label: string): void {
  const text = key === 'sensitive' ? sensitiveText.value : glueText.value
  const list = text.split(/[\n,，]/).map(item => item.trim()).filter(Boolean)
  emit('updateCollab', key, list, label)
}

function saveFixtures(event: Event) {
  const names = (event.target as HTMLTextAreaElement).value.split('\n').map(name => name.trim()).filter(Boolean)
  emit('updateCollab', 'testFixtures', names, '工作树测试样本')
}
</script>

<template>
  <!-- 卡片 1：编排总控与审批策略 -->
  <section id="sec-orch-core" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>编排总控与审批策略</h3>
        <p>控制单 / 多 Agent 执行方式与开发计划人工审批闸门。</p>
      </div>
    </div>
    <div class="sc-card-body">
      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">启用多 Agent 编排模式</span>
            <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
          </div>
          <p class="sc-desc">启用后开发卡按 Solo 或 Lead 分诊执行并走引擎验收；关闭则沿用传统单 Agent 流。</p>
        </div>
        <div class="sc-control align-end">
          <button
            type="button"
            class="sc-switch"
            role="switch"
            :aria-checked="orchestrationEnabled"
            aria-label="启用多 Agent 编排模式"
            :disabled="isProjectScope"
            @click="emit('updateGlobal', { orchestrationEnabled: !orchestrationEnabled }, '启用编排模式')"
          />
        </div>
      </div>

      <template v-if="collabConfig">
        <div class="sc-row" :class="{ overridden: isOverridden('mode') }">
          <div class="sc-meta">
            <div class="sc-title-line">
              <span class="sc-title">执行分诊模式</span>
              <span v-if="isOverridden('mode')" class="sc-tag sc-tag-override">已覆盖</span>
              <button v-if="isOverridden('mode')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'mode', '执行分诊模式')">恢复继承</button>
              <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
            </div>
            <p class="sc-desc">自动分诊按涉及文件数与跨模块程度自动选择 Solo 或 Lead。</p>
          </div>
          <div class="sc-control">
            <div class="sc-segmented" role="radiogroup" aria-label="执行分诊模式">
              <button type="button" :class="{ active: collabConfig.mode === 'auto' }" @click="emit('updateCollab', 'mode', 'auto', '执行分诊模式')">自动分诊</button>
              <button type="button" :class="{ active: collabConfig.mode === 'Solo' }" @click="emit('updateCollab', 'mode', 'Solo', '执行分诊模式')">始终 Solo</button>
              <button type="button" :class="{ active: collabConfig.mode === 'Lead' }" @click="emit('updateCollab', 'mode', 'Lead', '执行分诊模式')">始终 Lead</button>
            </div>
          </div>
        </div>

        <div class="sc-row" :class="{ overridden: isOverridden('approval') }">
          <div class="sc-meta">
            <div class="sc-title-line">
              <span class="sc-title">开发计划审批</span>
              <span v-if="isOverridden('approval')" class="sc-tag sc-tag-override">已覆盖</span>
              <button v-if="isOverridden('approval')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'approval', '开发计划审批')">恢复继承</button>
              <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
            </div>
            <p class="sc-desc">独立控制开始写代码前是否需人工审批计划（受限 CLI 始终需人工审批）。</p>
          </div>
          <div class="sc-control">
            <div class="sc-segmented" role="radiogroup" aria-label="开发计划审批">
              <button type="button" :class="{ active: collabConfig.approval === 'conditional' }" @click="emit('updateCollab', 'approval', 'conditional', '开发计划审批')">按风险审批</button>
              <button type="button" :class="{ active: collabConfig.approval === 'always' }" @click="emit('updateCollab', 'approval', 'always', '开发计划审批')">始终审批</button>
              <button type="button" :class="{ active: collabConfig.approval === 'never' }" @click="emit('updateCollab', 'approval', 'never', '开发计划审批')">仅受限 CLI</button>
            </div>
          </div>
        </div>

        <div v-if="collabConfig.approval === 'conditional'" class="sc-checkbox-row">
          <span style="font-size:12px;font-weight:600;color:var(--sc-ink-sec);">触发人工审批的高风险条件：</span>
          <label v-for="cond in ['敏感路径', '跨模块', '并行步骤']" :key="cond">
            <input
              type="checkbox"
              :checked="collabConfig.conditions.includes(cond)"
              @change="toggleCondition(cond, ($event.target as HTMLInputElement).checked)"
            />
            {{ cond }}
          </label>
        </div>
        <div class="sc-row" :class="{ overridden: isOverridden('reviewOverview') }">
          <div class="sc-meta">
            <div class="sc-title-line">
              <span class="sc-title">项目审查后的知识提案</span>
              <span v-if="isOverridden('reviewOverview')" class="sc-tag sc-tag-override">已覆盖</span>
              <button v-if="isOverridden('reviewOverview')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'reviewOverview', '项目审查后的知识提案')">恢复继承</button>
              <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
            </div>
            <p class="sc-desc">控制自动生成的 <code>OVERVIEW.md</code> 待审阅卡。项目概览和缺陷照常更新，已有提案与手动提交的修改会保留。</p>
          </div>
          <div class="sc-control">
            <select class="sc-select" aria-label="项目审查后的知识提案" :value="collabConfig.reviewOverview"
              @change="emit('updateCollab', 'reviewOverview', ($event.target as HTMLSelectElement).value, '项目审查后的知识提案')">
              <option value="when-clear">有待审阅概览时跳过</option>
              <option value="each">每次审查都提议</option>
              <option value="off">不自动生成</option>
            </select>
          </div>
        </div>
      </template>
    </div>
  </section>

  <!-- 卡片 2：批次处理与自动验收环境 -->
  <section v-if="collabConfig" id="sec-orch-verify" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>批次处理与自动验收环境</h3>
        <p>高频验收策略直接平铺可见，不再嵌套多层子 Tab；所有策略均支持项目级覆盖。</p>
      </div>
    </div>
    <div class="sc-card-body">
      <div class="sc-row" :class="{ overridden: isOverridden('batchFailure') }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">批次中单项暂停后</span>
            <span v-if="isOverridden('batchFailure')" class="sc-tag sc-tag-override">已覆盖</span>
            <button v-if="isOverridden('batchFailure')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'batchFailure', '批次失败行为')">恢复继承</button>
            <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
          </div>
          <p class="sc-desc">共用文件或存在上游依赖的任务始终保持等待。</p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="radiogroup" aria-label="批次中单项暂停后">
            <button type="button" :class="{ active: collabConfig.batchFailure === 'continue' }" @click="emit('updateCollab', 'batchFailure', 'continue', '批次失败行为')">继续无冲突任务</button>
            <button type="button" :class="{ active: collabConfig.batchFailure === 'pause' }" @click="emit('updateCollab', 'batchFailure', 'pause', '批次失败行为')">暂停整批</button>
          </div>
        </div>
      </div>

      <div class="sc-row" :class="{ overridden: isOverridden('reviewRework') }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">主审要求返工时</span>
            <span v-if="isOverridden('reviewRework')" class="sc-tag sc-tag-override">已覆盖</span>
            <button v-if="isOverridden('reviewRework')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'reviewRework', '自动返工')">恢复继承</button>
            <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
          </div>
          <p class="sc-desc">自动返工仅重做责任步骤及依赖项，连续出现同一问题自动暂停。</p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="radiogroup" aria-label="主审要求返工时">
            <button type="button" :class="{ active: collabConfig.reviewRework === 'auto' }" @click="emit('updateCollab', 'reviewRework', 'auto', '自动返工')">自动返工并复验</button>
            <button type="button" :class="{ active: collabConfig.reviewRework === 'manual' }" @click="emit('updateCollab', 'reviewRework', 'manual', '自动返工')">暂停交给我</button>
          </div>
        </div>
      </div>

      <div class="sc-row" :class="{ overridden: isOverridden('selfCheck') }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">子 Agent 自检范围</span>
            <span v-if="isOverridden('selfCheck')" class="sc-tag sc-tag-override">已覆盖</span>
            <button v-if="isOverridden('selfCheck')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'selfCheck', '子 Agent 自检')">恢复继承</button>
            <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
          </div>
          <p class="sc-desc">限制子 Agent 可执行的检查命令；交付前验收器仍会运行完整项目检查。</p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="radiogroup" aria-label="子 Agent 自检范围">
            <button type="button" :class="{ active: collabConfig.selfCheck === 'none' }" @click="emit('updateCollab', 'selfCheck', 'none', '子 Agent 自检')">不执行</button>
            <button type="button" :class="{ active: collabConfig.selfCheck === 'light' }" @click="emit('updateCollab', 'selfCheck', 'light', '子 Agent 自检')">轻量检查</button>
            <button type="button" :class="{ active: collabConfig.selfCheck === 'full' }" @click="emit('updateCollab', 'selfCheck', 'full', '子 Agent 自检')">完整自检</button>
          </div>
        </div>
      </div>

      <div v-if="collabConfig.batchFailure === 'continue'" class="sc-row" :class="{ overridden: isOverridden('pendingTestFiles') }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">待审批计划共用测试文件</span>
            <span v-if="isOverridden('pendingTestFiles')" class="sc-tag sc-tag-override">已覆盖</span>
            <button v-if="isOverridden('pendingTestFiles')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'pendingTestFiles', '待审批计划共用测试文件')">恢复继承</button>
            <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
          </div>
          <p class="sc-desc">共享分支里，如果待审批计划尚未写入，其他任务可以先改同一份普通测试。之后受影响的计划会重新核对，源码和敏感文件仍需等待。</p>
        </div>
        <div class="sc-control">
          <select class="sc-select" aria-label="待审批计划共用测试文件" :value="collabConfig.pendingTestFiles"
            @change="emit('updateCollab', 'pendingTestFiles', ($event.target as HTMLSelectElement).value, '待审批计划共用测试文件')">
            <option value="recheck">串行处理，变更后再核对</option>
            <option value="reserve">保留文件，等待审批</option>
          </select>
        </div>
      </div>
      <div class="sc-row" :class="{ overridden: isOverridden('maxFiles') }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">单卡文件上限</span>
            <span v-if="isOverridden('maxFiles')" class="sc-tag sc-tag-override">已覆盖</span>
            <button v-if="isOverridden('maxFiles')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'maxFiles', '单卡文件上限')">恢复继承</button>
            <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
          </div>
          <p class="sc-desc">规划时按文件去重计数。需要例外时，可在「卡片设置」中单独调整。</p>
        </div>
        <div class="sc-control">
          <input class="sc-input" type="number" aria-label="单卡文件上限" min="1" max="1000000" :value="collabConfig.maxFiles"
            @change="clampAndEmitCollabInt('maxFiles', '单卡文件上限', 1, 1000000, $event)" />
        </div>
      </div>
      <div class="sc-row" :class="{ overridden: isOverridden('testEnvironment') }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">测试环境</span>
            <span v-if="isOverridden('testEnvironment')" class="sc-tag sc-tag-override">已覆盖</span>
            <button v-if="isOverridden('testEnvironment')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'testEnvironment', '测试环境')">恢复继承</button>
            <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
          </div>
          <p class="sc-desc" v-if="collabConfig.testEnvironment === 'mysql8'">需要本机 Docker 已有 <code>mysql:8.0</code> 镜像。每轮验收创建空库，通过 <code>TEST_DATABASE_URL</code> 和 <code>DATABASE_URL</code> 提供给测试和准备脚本，结束后清理。请在对应项目下启用。</p>
          <p class="sc-desc" v-else-if="collabConfig.testEnvironment === 'project'">测试使用项目原有配置。执行前请确认目标数据库允许清空。</p>
          <p class="sc-desc" v-else>创建独立临时目录，测试结束自动清理。如需空的 MySQL 库，可为当前项目选择「临时 MySQL 8」。</p>
        </div>
        <div class="sc-control">
          <select class="sc-select" aria-label="测试环境" :value="collabConfig.testEnvironment" @change="emit('updateCollab', 'testEnvironment', ($event.target as HTMLSelectElement).value, '测试环境')">
            <option value="temporary">独立临时目录</option>
            <option value="mysql8">临时 MySQL 8</option>
            <option value="project">沿用项目环境</option>
          </select>
        </div>
      </div>

      <div class="sc-row" :class="{ overridden: isOverridden('testSetup') }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">测试数据准备</span>
            <span v-if="isOverridden('testSetup')" class="sc-tag sc-tag-override">已覆盖</span>
            <button v-if="isOverridden('testSetup')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'testSetup', '测试数据准备')">恢复继承</button>
            <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
          </div>
          <p v-if="collabConfig.testSetup === 'prisma-status'" class="sc-desc">先用带 <code>--schema</code> 的项目脚本生成客户端，测试通过后在同一临时 MySQL 8 库运行 <code>prisma migrate status</code>。仅检查状态，不执行迁移。</p>
          <p v-else class="sc-desc">使用已有的 <code>prisma generate</code> 或 <code>test:setup</code> 脚本。请确认脚本只写测试库。临时 MySQL 8 还支持检查迁移状态。</p>
        </div>
        <div class="sc-control">
          <select class="sc-select" :value="collabConfig.testSetup" aria-label="测试数据准备" @change="emit('updateCollab', 'testSetup', ($event.target as HTMLSelectElement).value, '测试数据准备')">
            <option value="off">由测试自行准备</option>
            <option value="prisma">先生成 Prisma 客户端</option>
            <option value="prisma-status" :disabled="collabConfig.testEnvironment !== 'mysql8'">生成 Prisma 客户端并检查迁移</option>
            <option value="script">先跑 test:setup</option>
            <option value="prisma-script">生成 Prisma 并运行 test:setup</option>
          </select>
        </div>
      </div>

      <div v-if="isProjectScope" class="sc-row" :class="{ overridden: isOverridden('testFixtures') }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">工作树测试样本</span>
            <button v-if="isOverridden('testFixtures')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'testFixtures', '工作树测试样本')">清除设置</button>
          </div>
          <p class="sc-desc">每行一个文件名，仅限项目根目录内 Git 已忽略的 JSON 数据。验收时临时复制到工作树，结束即清理。不要放入凭据。</p>
        </div>
        <div class="sc-control">
          <textarea class="sc-textarea mono" :value="collabConfig.testFixtures?.join('\n')" rows="3" aria-label="工作树测试样本" placeholder="sample.json" spellcheck="false" @change="saveFixtures" />
        </div>
      </div>
      <div class="sc-row" :class="{ overridden: isOverridden('install') }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">隔离工作树自动安装依赖</span>
            <span v-if="isOverridden('install')" class="sc-tag sc-tag-override">已覆盖</span>
            <button v-if="isOverridden('install')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'install', '自动安装依赖')">恢复继承</button>
            <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
          </div>
          <p class="sc-desc">只对存在锁文件的隔离工作树生效，不改动主目录依赖。</p>
        </div>
        <div class="sc-control align-end">
          <button
            type="button"
            class="sc-switch"
            role="switch"
            :aria-checked="collabConfig.install"
            aria-label="隔离工作树自动安装依赖"
            @click="emit('updateCollab', 'install', !collabConfig.install, '自动安装依赖')"
          />
        </div>
      </div>

      <!-- 渐进展开：其余细粒度验收与文件保护规则 -->
      <div style="padding:12px 0 14px;">
        <button type="button" class="sc-advanced-toggle" @click="showAdvanced = !showAdvanced">
          <span>更多验收细节、恢复策略与文件保护规则（敏感路径 / 胶水文件）</span>
          <component :is="showAdvanced ? ChevronDown : ChevronRight" :size="15" />
        </button>

        <div v-if="showAdvanced" style="padding:10px 4px 0;">
          <div class="sc-row" :class="{ overridden: isOverridden('testScope') }">
            <div class="sc-meta">
              <div class="sc-title-line"><span class="sc-title">回归测试范围</span></div>
              <p class="sc-desc">验收要求增改测试时，自动纳入相关新测试、同名测试，以及同包内直接导入源码或与所在模块同名的 JS / TS 集成测试。敏感路径和已审批范围仍受保护。</p>
            </div>
            <div class="sc-control">
              <select class="sc-select" :value="collabConfig.testScope" aria-label="回归测试范围" @change="emit('updateCollab', 'testScope', ($event.target as HTMLSelectElement).value, '回归测试范围')">
                <option value="related">自动纳入相关测试</option>
                <option value="named">仅新测试和同名测试</option>
                <option value="new">只自动纳入新测试</option>
                <option value="ask">额外测试先确认</option>
                <option value="strict">严格按计划执行</option>
              </select>
            </div>
          </div>

          <div class="sc-row" :class="{ overridden: isOverridden('reviewBase') }">
            <div class="sc-meta">
              <div class="sc-title-line"><span class="sc-title">隔离修复的起点</span></div>
              <p class="sc-desc">审查发现未提交改动或版本不一致时自动回退至目标分支。</p>
            </div>
            <div class="sc-control">
              <select class="sc-select" :value="collabConfig.reviewBase" aria-label="隔离修复的起点" @change="emit('updateCollab', 'reviewBase', ($event.target as HTMLSelectElement).value, '隔离修复起点')">
                <option value="target">目标分支当前提交</option>
                <option value="review">优先使用审查提交</option>
              </select>
            </div>
          </div>

          <div class="sc-row" :class="{ overridden: isOverridden('installPolicy') }">
            <div class="sc-meta">
              <div class="sc-title-line"><span class="sc-title">依赖安装方式与刷新时机</span></div>
              <p class="sc-desc">npm / pnpm 可优先复用本地缓存；两种方式均保留锁文件。</p>
            </div>
            <div class="sc-control" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <select class="sc-select" :value="collabConfig.installPolicy" aria-label="依赖安装方式" @change="emit('updateCollab', 'installPolicy', ($event.target as HTMLSelectElement).value, '依赖安装方式')">
                <option value="cached">优先缓存</option>
                <option value="locked">默认锁文件方式</option>
              </select>
              <select class="sc-select" :value="collabConfig.refreshLock" aria-label="依赖刷新时机" @change="emit('updateCollab', 'refreshLock', ($event.target as HTMLSelectElement).value, '依赖刷新时机')">
                <option value="changed">锁变更即刷新</option>
                <option value="lease">仅领用时刷新</option>
              </select>
            </div>
          </div>

          <div class="sc-row" :class="{ overridden: isOverridden('timeBudget') || isOverridden('resumeSteps') }">
            <div class="sc-meta">
              <div class="sc-title-line"><span class="sc-title">计时方式与重试起点</span></div>
              <p class="sc-desc">等待人工答复的间隔不计入执行时间；继续前会核对计划和文件内容。</p>
            </div>
            <div class="sc-control" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <select class="sc-select" :value="collabConfig.timeBudget" aria-label="执行时间计算" @change="emit('updateCollab', 'timeBudget', ($event.target as HTMLSelectElement).value, '执行时间计算')">
                <option value="round">每轮单独计时</option>
                <option value="cumulative">整卡累计计时</option>
              </select>
              <select class="sc-select" :value="collabConfig.resumeSteps" aria-label="重试起点" @change="emit('updateCollab', 'resumeSteps', ($event.target as HTMLSelectElement).value, '重试起点')">
                <option value="verified">接着已核对步骤</option>
                <option value="restart">从第一步重跑</option>
              </select>
            </div>
          </div>

          <div class="sc-row" :class="{ overridden: isOverridden('noChange') || isOverridden('noChecks') }">
            <div class="sc-meta">
              <div class="sc-title-line"><span class="sc-title">无改动 / 无自动命令处理</span></div>
              <p class="sc-desc">审查无改动或缺少自动验收脚本时的兜底流转动作。</p>
            </div>
            <div class="sc-control" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <select class="sc-select" :value="collabConfig.noChange" aria-label="审查修复没有改动" @change="emit('updateCollab', 'noChange', ($event.target as HTMLSelectElement).value, '无改动处理')">
                <option value="review">独立只读复核</option>
                <option value="block">暂停并检查</option>
              </select>
              <select class="sc-select" :value="collabConfig.noChecks" aria-label="没有自动验收命令" @change="emit('updateCollab', 'noChecks', ($event.target as HTMLSelectElement).value, '无自动验收处理')">
                <option value="manual">标为待人工补验</option>
                <option value="block">暂停等补检查</option>
              </select>
            </div>
          </div>

          <div class="sc-row" :class="{ overridden: isOverridden('verificationQuestions') || isOverridden('stepChecks') }">
            <div class="sc-meta">
              <div class="sc-title-line"><span class="sc-title">子 Agent 代跑与跨步骤类型错</span></div>
              <p class="sc-desc">控制子 Agent 请求代跑检查脚本与串行步骤间类型错误的处分。</p>
            </div>
            <div class="sc-control" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <select class="sc-select" :value="collabConfig.verificationQuestions" aria-label="子 Agent 请求代跑" @change="emit('updateCollab', 'verificationQuestions', ($event.target as HTMLSelectElement).value, '子 Agent 代跑策略')">
                <option value="delegate">验收器自动执行</option>
                <option value="ask">每次先问我</option>
              </select>
              <select class="sc-select" :value="collabConfig.stepChecks" aria-label="跨步骤类型错误" @change="emit('updateCollab', 'stepChecks', ($event.target as HTMLSelectElement).value, '跨步骤类型错误')">
                <option value="defer">后续步骤修复</option>
                <option value="immediate">当前立即修复</option>
              </select>
            </div>
          </div>

          <div class="sc-row" :class="{ overridden: isOverridden('scriptAdditions') }">
            <div class="sc-meta">
              <div class="sc-title-line"><span class="sc-title">补充验收命令</span></div>
              <p class="sc-desc">保留原有检查及顺序，选择允许在哪些位置增加检查。</p>
            </div>
            <div class="sc-control">
              <select class="sc-select" :value="collabConfig.scriptAdditions" aria-label="补充验收命令" @change="emit('updateCollab', 'scriptAdditions', ($event.target as HTMLSelectElement).value, '补充验收命令')">
                <option value="ordered">允许中间补充</option>
                <option value="append">仅追加至末尾</option>
              </select>
            </div>
          </div>

          <div class="sc-row" :class="{ overridden: isOverridden('allowValidationChanges') }">
            <div class="sc-meta">
              <div class="sc-title-line"><span class="sc-title">允许修改验证配置</span></div>
              <p class="sc-desc">仅在验收项明确要求调整测试/lint 配置时放行。</p>
            </div>
            <div class="sc-control align-end">
              <button
                type="button"
                class="sc-switch"
                role="switch"
                :aria-checked="collabConfig.allowValidationChanges"
                aria-label="允许修改验证配置"
                @click="emit('updateCollab', 'allowValidationChanges', !collabConfig.allowValidationChanges, '允许修改验证配置')"
              />
            </div>
          </div>

          <div class="sc-profile-matchers" style="margin-top:12px;">
            <label>
              敏感路径规则（每行一条）
              <textarea
                v-model="sensitiveText"
                class="sc-textarea mono"
                rows="4"
                spellcheck="false"
                aria-label="敏感路径规则"
                @change="savePatterns('sensitive', '敏感路径规则')"
              />
            </label>
            <label>
              胶水文件规则（每行一条）
              <textarea
                v-model="glueText"
                class="sc-textarea mono"
                rows="4"
                spellcheck="false"
                aria-label="胶水文件规则"
                @change="savePatterns('glue', '胶水文件规则')"
              />
            </label>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片 3：时限、并发与成本预算 -->
  <section id="sec-orch-limits" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>时限、并发与成本预算</h3>
        <p>已合并原「组超时」与「整卡时限」为单一口径，全局保存时同步两处，避免互相覆盖。</p>
      </div>
    </div>
    <div class="sc-card-body padded">
      <div class="sc-mini-grid">
        <div class="sc-mini-field">
          <label>
            整卡执行超时
            <span v-if="isOverridden('timeoutMinutes')" class="sc-tag sc-tag-override">已覆盖</span>
            <button v-if="isOverridden('timeoutMinutes')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'timeoutMinutes', '整卡执行超时')">恢复</button>
          </label>
          <div class="sc-input-unit-wrap">
            <input
              class="sc-input"
              type="number"
              min="1"
              max="1440"
              aria-label="整卡执行超时"
              :value="effectiveTimeoutMinutes"
              @change="onUnifiedTimeoutChange"
            />
            <span class="sc-input-unit">分钟</span>
          </div>
          <small>超时保留已完成步骤，支持断点续跑</small>
        </div>

        <div v-if="collabConfig" class="sc-mini-field">
          <label>
            单条验收命令超时
            <span v-if="isOverridden('commandSeconds')" class="sc-tag sc-tag-override">已覆盖</span>
          </label>
          <div class="sc-input-unit-wrap">
            <input
              class="sc-input"
              type="number"
              min="1"
              max="86400"
              aria-label="单条验收命令超时"
              :value="collabConfig.commandSeconds"
              @change="clampAndEmitCollabInt('commandSeconds', '单条命令超时', 1, 86400, $event)"
            />
            <span class="sc-input-unit">秒</span>
          </div>
          <small>适用于安装依赖与自动验收命令</small>
        </div>

        <div class="sc-mini-field">
          <label>
            单组 Worker 上限
            <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局</span>
          </label>
          <div class="sc-input-unit-wrap">
            <input
              class="sc-input"
              type="number"
              min="1"
              max="5"
              aria-label="单组 Worker 上限"
              :disabled="isProjectScope"
              :value="orchestrationMaxWorkers"
              @change="onMaxWorkersChange"
            />
            <span class="sc-input-unit">个</span>
          </div>
          <small>范围 1–5（硬上限 5）</small>
        </div>

        <div v-if="collabConfig" class="sc-mini-field">
          <label>
            自动返工次数上限
            <span v-if="isOverridden('maxRework')" class="sc-tag sc-tag-override">已覆盖</span>
          </label>
          <div class="sc-input-unit-wrap">
            <input
              class="sc-input"
              type="number"
              min="0"
              max="20"
              aria-label="自动返工次数上限"
              :value="collabConfig.maxRework"
              @change="clampAndEmitCollabInt('maxRework', '返工次数上限', 0, 20, $event)"
            />
            <span class="sc-input-unit">轮</span>
          </div>
          <small>设为 0 关闭自动返工</small>
        </div>

        <div v-if="collabConfig" class="sc-mini-field">
          <label>
            并发验收上限
            <span v-if="isOverridden('maxConcurrentChecks')" class="sc-tag sc-tag-override">已覆盖</span>
          </label>
          <div class="sc-input-unit-wrap">
            <input
              class="sc-input"
              type="number"
              min="1"
              max="32"
              aria-label="并发验收上限"
              :value="collabConfig.maxConcurrentChecks"
              @change="clampAndEmitCollabInt('maxConcurrentChecks', '并发验收上限', 1, 32, $event)"
            />
            <span class="sc-input-unit">路</span>
          </div>
          <small>所有项目共享名额（1–32）</small>
        </div>

        <div v-if="collabConfig" class="sc-mini-field">
          <label>
            最低可用内存
            <span v-if="isOverridden('minMemoryMB')" class="sc-tag sc-tag-override">已覆盖</span>
          </label>
          <div class="sc-input-unit-wrap">
            <input
              class="sc-input"
              type="number"
              min="0"
              max="1048576"
              aria-label="最低可用内存"
              :value="collabConfig.minMemoryMB"
              @change="clampAndEmitCollabInt('minMemoryMB', '最低可用内存', 0, 1048576, $event)"
            />
            <span class="sc-input-unit">MB</span>
          </div>
          <small>内存不足时等待；0 关闭限制</small>
        </div>
      </div>

      <div class="sc-row" :class="{ 'global-locked': isProjectScope }" style="border-top:1px solid var(--sc-line);margin-top:4px;">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">日 Token 预算上限与超限动作</span>
            <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
          </div>
          <p class="sc-desc">按自然日汇总所有执行；超限仅影响新发起的编排，不中断进行中的任务。</p>
        </div>
        <div class="sc-control" style="display:grid;grid-template-columns:minmax(0,1fr) 128px;gap:8px;">
          <input
            class="sc-input"
            type="number"
            min="1"
            step="1000"
            aria-label="日 Token 上限"
            :disabled="isProjectScope"
            :value="dailyTokenLimit === null ? '' : String(dailyTokenLimit)"
            placeholder="留空不设限"
            @change="onDailyTokenLimitChange"
          />
          <select
            class="sc-select"
            aria-label="超限行为"
            :disabled="isProjectScope"
            :value="overLimitBehavior"
            @change="emit('updateGlobal', { overLimitBehavior: ($event.target as HTMLSelectElement).value as 'reject' | 'warn' }, '超限行为')"
          >
            <option value="reject">拒绝新编排</option>
            <option value="warn">仅告警</option>
          </select>
        </div>
      </div>

      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">路由决策日志保留天数</span>
            <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
          </div>
          <p class="sc-desc">默认 90 天，到期由清理任务自动删除旧决策记录。</p>
        </div>
        <div class="sc-control">
          <div class="sc-input-unit-wrap">
            <input
              class="sc-input"
              type="number"
              min="1"
              max="3650"
              aria-label="决策日志保留天数"
              :disabled="isProjectScope"
              :value="decisionRetentionDays"
              @change="onRetentionDaysChange"
            />
            <span class="sc-input-unit">天</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

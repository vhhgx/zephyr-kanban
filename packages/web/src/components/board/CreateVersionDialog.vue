<script setup lang="ts">
/**
 * 创建新版本弹窗：项目选择 + 三档推进（大版本 / 小版本 / 修订）+ 手动输入。
 *
 * 档位按钮显示的是「在所选项目最新版本上推进后的结果」，点选即选中；手动输入框
 * 与档位互斥——输入即切换到手输模式，点档位按钮切回。确认时回传归一化版本号
 * （去 v 前缀、补全三段）与目标项目 id，归一化与档位规则由 core 的 domain/version 提供。
 */
import { computed, ref, watch } from 'vue'
import { Milestone } from '@lucide/vue'
import { bumpVersion, isNormalizedVersion, normalizeVersion, type VersionBump } from '@zephyr-kanban/core/domain/version'
import type { Project } from '@zephyr-kanban/core'
import BaseDialog from '../BaseDialog.vue'

const props = defineProps<{
  /** 可选项目列表；弹窗内切换项目时档位基准随之重算。 */
  projects: readonly Project[]
  /** 打开时默认选中的项目（看板当前激活项目）。 */
  activeProjectId?: string | null | undefined
  /** 每个项目最新版本号（归一化三段）；某项目没有版本卡时缺省为 0.0.0。 */
  baseVersionByProject: Readonly<Record<string, string>>
}>()

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ confirm: [version: string, projectId: string] }>()

const projectId = ref<string | null>(null)
const mode = ref<'bump' | 'manual'>('bump')
const bump = ref<VersionBump>('minor')
const manualInput = ref('')
const manualError = ref<string | null>(null)

/** 防御父级传了非归一化值：推进前落回 0.0.0，保证渲染不炸。 */
const base = computed(() => {
  const raw = projectId.value === null ? null : props.baseVersionByProject[projectId.value]
  return raw !== null && raw !== undefined && isNormalizedVersion(raw) ? raw : '0.0.0'
})

const projectName = computed(() => props.projects.find(project => project.id === projectId.value)?.name ?? null)

const bumped = computed(() => ({
  major: bumpVersion(base.value, 'major'),
  minor: bumpVersion(base.value, 'minor'),
  patch: bumpVersion(base.value, 'patch'),
}))

const bumps: readonly { key: VersionBump; label: string; hint: string }[] = [
  { key: 'major', label: '大版本', hint: '有不兼容的破坏性变更时选（如删除旧接口、调整数据结构）' },
  { key: 'minor', label: '小版本', hint: '新增向后兼容的功能时选（大多数情况选这个）' },
  { key: 'patch', label: '修订', hint: '只修缺陷、不加新功能时选' },
]

/** 确认时要创建的版本号；手输内容非法时为 null（确认按钮禁用）。 */
const preview = computed(() => {
  if (mode.value === 'bump') return bumped.value[bump.value]
  const raw = manualInput.value.trim()
  if (raw === '') return null
  try {
    return normalizeVersion(raw)
  } catch {
    return null
  }
})

function selectBump(key: VersionBump): void {
  mode.value = 'bump'
  bump.value = key
}

function onManualInput(): void {
  mode.value = 'manual'
  const raw = manualInput.value.trim()
  if (raw === '') {
    manualError.value = null
    return
  }
  try {
    normalizeVersion(raw)
    manualError.value = null
  } catch (cause) {
    manualError.value = cause instanceof Error ? cause.message : '版本号格式不正确'
  }
}

function reset(): void {
  projectId.value = props.activeProjectId ?? null
  mode.value = 'bump'
  bump.value = 'minor'
  manualInput.value = ''
  manualError.value = null
}

// 挂载即同步显式指定的项目（watch 只在 open 变化时触发，首帧要直接就绪）。
reset()

function confirm(): void {
  const version = preview.value
  if (version === null || projectId.value === null) return
  emit('confirm', version, projectId.value)
  open.value = false
}

watch(open, value => { if (value) reset() })
</script>

<template>
  <BaseDialog
    v-model:open="open"
    :lazy-mount="true"
    :unmount-on-exit="true"
    eyebrow="VERSION CONTAINER"
    title="创建新版本"
    content-class="create-version-dialog"
    close-aria-label="关闭创建新版本弹窗"
  >
    <template #header-icon>
      <span class="dialog-header-icon"><Milestone :size="17" aria-hidden="true" /></span>
    </template>

    <div class="form-group version-dialog-project">
      <label class="form-label" for="version-project-select">目标项目</label>
      <select id="version-project-select" v-model="projectId" class="std-input version-project-select" aria-label="选择版本所属项目">
        <option :value="null" disabled>请选择项目</option>
        <option v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</option>
      </select>
    </div>

    <p class="version-dialog-base">
      {{ projectName ?? '所选项目' }} 当前最新版本 <strong>{{ base }}</strong>，选择下一版的推进档位：
    </p>

    <div class="version-bump-grid" role="radiogroup" aria-label="版本推进档位">
      <button
        v-for="item in bumps"
        :key="item.key"
        type="button"
        role="radio"
        class="version-bump-option"
        :class="{ active: mode === 'bump' && bump === item.key }"
        :aria-checked="mode === 'bump' && bump === item.key"
        @click="selectBump(item.key)"
      >
        <span class="bump-label">
          <Milestone :size="14" aria-hidden="true" /> {{ item.label }}
        </span>
        <span class="bump-version">{{ bumped[item.key] }}</span>
        <span class="bump-hint">{{ item.hint }}</span>
      </button>
    </div>

    <div class="form-group version-manual">
      <label class="form-label" for="version-manual-input">或手动输入版本号</label>
      <input
        id="version-manual-input"
        v-model="manualInput"
        class="std-input"
        autocomplete="off"
        spellcheck="false"
        maxlength="32"
        placeholder="1.6.0（可写 1.6 或 v1.6）"
        aria-describedby="version-manual-hint"
        @input="onManualInput"
      />
      <p id="version-manual-hint" class="version-manual-hint" :class="{ 'is-error': manualError !== null }" aria-live="polite">
        {{ manualError ?? '将自动归一化为三段数字，例如 1.6 → 1.6.0。' }}
      </p>
    </div>

    <template #actions>
      <footer class="version-dialog-footer">
        <span class="version-dialog-preview">将创建版本容器 <strong>{{ preview ?? '—' }}</strong></span>
        <button class="button button-secondary" type="button" @click="open = false">取消</button>
        <button class="button button-primary" type="button" :disabled="preview === null || projectId === null" @click="confirm">创建版本容器</button>
      </footer>
    </template>
  </BaseDialog>
</template>

<style scoped>
.version-project-select {
  width: 100%;
  min-height: 36px;
  cursor: pointer;
}
</style>

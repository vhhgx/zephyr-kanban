<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { BranchMerge, Config, GitSplitGranularity, UpdateSettingsInput, WorktreeRetention } from '@zephyr-kanban/core'

const props = defineProps<{
  isProjectScope: boolean
  branchMerge: BranchMerge
  acceptancePolicy?: UpdateSettingsInput['acceptancePolicy']
  gitSplitGranularity: GitSplitGranularity
  worktreeRetention: WorktreeRetention
  gitGuideDismissed: boolean
  gitAutoCommitNonWorktree: boolean
  gitCommitTemplate: string
  collabConfig: Config | null
  collabOverrides: Partial<Config>
}>()

const emit = defineEmits<{
  updateGlobal: [patch: UpdateSettingsInput, label: string]
  updateCollab: [key: keyof Config, value: unknown, label: string]
  resetCollab: [key: keyof Config, label: string]
  toast: [message: string]
}>()

const commitTemplateDraft = ref(props.gitCommitTemplate)
watch(() => props.gitCommitTemplate, next => {
  commitTemplateDraft.value = next
})

const commitPreview = computed(() => {
  const tpl = commitTemplateDraft.value.trim() || '{type}({scope}): {title}'
  return tpl
    .replaceAll('{type}', 'feat')
    .replaceAll('{scope}', 'ZK-42')
    .replaceAll('{title}', '重构全局设置中心弹窗')
})

function isOverridden(key: keyof Config): boolean {
  return props.isProjectScope && Object.hasOwn(props.collabOverrides, key)
}

function updateBranchMerge(patch: Partial<BranchMerge>, label: string): void {
  emit('updateGlobal', { branchMerge: { ...props.branchMerge, ...patch } }, label)
}

function onPoolSizeChange(event: Event): void {
  if (!props.collabConfig) return
  const input = event.target as HTMLInputElement
  const parsed = Number.parseInt(input.value, 10)
  if (!Number.isFinite(parsed)) {
    input.value = String(props.collabConfig.poolSize)
    emit('toast', '常驻槽位必须为 0–32 之间的整数')
    return
  }
  const maxAllowed = Math.min(32, props.collabConfig.maxSize)
  const clamped = Math.min(Math.max(parsed, 0), maxAllowed)
  if (clamped !== parsed) {
    input.value = String(clamped)
    emit('toast', clamped === maxAllowed && parsed > maxAllowed ? '常驻槽位不能超过并行上限，已自动对齐' : '常驻槽位已夹紧至 0–32')
  }
  emit('updateCollab', 'poolSize', clamped, '常驻槽位')
}

function onMaxSizeChange(event: Event): void {
  if (!props.collabConfig) return
  const input = event.target as HTMLInputElement
  const parsed = Number.parseInt(input.value, 10)
  if (!Number.isFinite(parsed)) {
    input.value = String(props.collabConfig.maxSize)
    emit('toast', '并行上限必须为 1–32 之间的整数')
    return
  }
  const minAllowed = Math.max(1, props.collabConfig.poolSize)
  const clamped = Math.min(Math.max(parsed, minAllowed), 32)
  if (clamped !== parsed) {
    input.value = String(clamped)
    emit('toast', clamped === minAllowed && parsed < minAllowed ? '并行上限不能小于常驻槽位，已自动对齐' : '并行上限已夹紧至 1–32')
  }
  emit('updateCollab', 'maxSize', clamped, '并行上限')
}

function saveCommitTemplate(): void {
  const trimmed = commitTemplateDraft.value.trim()
  emit('updateGlobal', { gitCommitTemplate: trimmed === '' ? null : trimmed }, 'Commit 模板')
}
</script>

<template>
  <!-- 卡片 1：分支合并策略 -->
  <section id="sec-git-merge" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>验收与分支合并</h3>
        <p>适用于审查修复与协同开发；合并仅更新本地目标分支，不会自动推送远程。</p>
      </div>
      <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
    </div>
    <div class="sc-card-body">
      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line"><span class="sc-title">通过前先试用</span></div>
          <p class="sc-desc">先启动对应版本，核对验收标准后再决定是否通过。库、插件或已有测试环境可填写外部验证记录。</p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="group" aria-label="验收试运行方式">
            <button type="button" :disabled="isProjectScope" :class="{ active: acceptancePolicy !== 'launcher' }"
              :aria-pressed="acceptancePolicy !== 'launcher'" @click="emit('updateGlobal', { acceptancePolicy:'guided' }, '验收试运行方式')">允许外部验证</button>
            <button type="button" :disabled="isProjectScope" :class="{ active: acceptancePolicy === 'launcher' }"
              :aria-pressed="acceptancePolicy === 'launcher'" @click="emit('updateGlobal', { acceptancePolicy:'launcher' }, '验收试运行方式')">仅看板启动器</button>
          </div>
        </div>
      </div>
      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line"><span class="sc-title">合并时机</span></div>
          <p class="sc-desc">每次验收弹窗中仍可临时覆写本次合并动作。</p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="radiogroup" aria-label="合并时机">
            <button
              type="button"
              :disabled="isProjectScope"
              :class="{ active: branchMerge.timing === 'on-acceptance' }"
              @click="updateBranchMerge({ timing: 'on-acceptance' }, '合并时机')"
            >验收通过后合并</button>
            <button
              type="button"
              :disabled="isProjectScope"
              :class="{ active: branchMerge.timing === 'manual' }"
              @click="updateBranchMerge({ timing: 'manual' }, '合并时机')"
            >稍后手动合并</button>
          </div>
        </div>
      </div>

      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line"><span class="sc-title">合并方式</span></div>
          <p class="sc-desc">
            {{ branchMerge.method === 'ff-only'
              ? '仅在目标分支可直接快进时合并；若发生分叉则停下保留双方提交。'
              : '将源分支提交变基到目标分支最新提交后生成合并记录。' }}
          </p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="radiogroup" aria-label="合并方式">
            <button
              type="button"
              :disabled="isProjectScope"
              :class="{ active: branchMerge.method === 'rebase-merge' }"
              @click="updateBranchMerge({ method: 'rebase-merge' }, '合并方式')"
            >变基后合并</button>
            <button
              type="button"
              :disabled="isProjectScope"
              :class="{ active: branchMerge.method === 'ff-only' }"
              @click="updateBranchMerge({ method: 'ff-only' }, '合并方式')"
            >仅快进 (FF)</button>
          </div>
        </div>
      </div>

      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line"><span class="sc-title">合并成功后清理</span></div>
          <p class="sc-desc">临时工作树会在验证后回收，此处仅决定本地源分支是否保留。</p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="radiogroup" aria-label="合并成功后清理">
            <button
              type="button"
              :disabled="isProjectScope"
              :class="{ active: branchMerge.cleanup === 'keep' }"
              @click="updateBranchMerge({ cleanup: 'keep' }, '源分支清理')"
            >保留源分支</button>
            <button
              type="button"
              :disabled="isProjectScope"
              :class="{ active: branchMerge.cleanup === 'delete' }"
              @click="updateBranchMerge({ cleanup: 'delete' }, '源分支清理')"
            >删除本地源分支</button>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片 2：工作树拆分与槽位池 -->
  <section id="sec-git-worktree" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>工作树拆分与槽位池</h3>
        <p>统一管理工作树粒度、协同槽位复用与引导行为；协同槽位支持项目级覆盖。</p>
      </div>
    </div>
    <div class="sc-card-body">
      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">工作树拆分维度</span>
            <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
          </div>
          <p class="sc-desc">
            {{ gitSplitGranularity === 'task'
              ? '每个任务卡独立创建分支与工作树，互不影响。'
              : gitSplitGranularity === 'feature'
                ? '同一功能卡下的所有任务共享一个工作树，适合相互依赖的关联任务。'
                : '一份需求文档拆出的所有功能与任务共享一个工作树，整体验收后一次合并。' }}
          </p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="radiogroup" aria-label="工作树拆分维度">
            <button type="button" :disabled="isProjectScope" :class="{ active: gitSplitGranularity === 'task' }" @click="emit('updateGlobal', { gitSplitGranularity: 'task' }, '工作树拆分维度')">按任务卡</button>
            <button type="button" :disabled="isProjectScope" :class="{ active: gitSplitGranularity === 'feature' }" @click="emit('updateGlobal', { gitSplitGranularity: 'feature' }, '工作树拆分维度')">按功能卡</button>
            <button type="button" :disabled="isProjectScope" :class="{ active: gitSplitGranularity === 'document' }" @click="emit('updateGlobal', { gitSplitGranularity: 'document' }, '工作树拆分维度')">按文档</button>
          </div>
        </div>
      </div>

      <template v-if="collabConfig">
        <div class="sc-row" :class="{ overridden: isOverridden('worktree') }">
          <div class="sc-meta">
            <div class="sc-title-line">
              <span class="sc-title">工作树创建方式</span>
              <span v-if="isOverridden('worktree')" class="sc-tag sc-tag-override">已覆盖</span>
              <button v-if="isOverridden('worktree')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'worktree', '工作树创建方式')">恢复继承</button>
              <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
            </div>
            <p class="sc-desc">决定开始开发时如何准备隔离工作目录。</p>
          </div>
          <div class="sc-control">
            <div class="sc-segmented" role="radiogroup" aria-label="工作树创建方式">
              <button type="button" :class="{ active: collabConfig.worktree === 'confirm' }" @click="emit('updateCollab', 'worktree', 'confirm', '工作树创建方式')">开始前确认</button>
              <button type="button" :class="{ active: collabConfig.worktree === 'auto' }" @click="emit('updateCollab', 'worktree', 'auto', '工作树创建方式')">自动创建</button>
              <button type="button" :class="{ active: collabConfig.worktree === 'off' }" @click="emit('updateCollab', 'worktree', 'off', '工作树创建方式')">关闭</button>
            </div>
          </div>
        </div>

        <div class="sc-row" :class="{ overridden: isOverridden('poolSize') || isOverridden('maxSize') }">
          <div class="sc-meta">
            <div class="sc-title-line">
              <span class="sc-title">常驻槽位 / 并行上限</span>
              <span v-if="isOverridden('poolSize') || isOverridden('maxSize')" class="sc-tag sc-tag-override">已覆盖</span>
              <span v-else-if="isProjectScope" class="sc-tag sc-tag-inherit">继承自全局</span>
            </div>
            <p class="sc-desc">空闲槽位会被后续任务复用，避免反复 <code>git worktree add</code> 与重装依赖。</p>
          </div>
          <div class="sc-control" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="sc-input-unit-wrap">
              <input
                class="sc-input"
                type="number"
                min="0"
                max="32"
                aria-label="常驻槽位"
                :value="collabConfig.poolSize"
                @change="onPoolSizeChange"
              />
              <span class="sc-input-unit">常驻</span>
            </div>
            <div class="sc-input-unit-wrap">
              <input
                class="sc-input"
                type="number"
                min="1"
                max="32"
                aria-label="并行上限"
                :value="collabConfig.maxSize"
                @change="onMaxSizeChange"
              />
              <span class="sc-input-unit">上限</span>
            </div>
          </div>
        </div>

        <div class="sc-row" :class="{ overridden: isOverridden('exhausted') }">
          <div class="sc-meta">
            <div class="sc-title-line">
              <span class="sc-title">槽位不足时</span>
              <span v-if="isOverridden('exhausted')" class="sc-tag sc-tag-override">已覆盖</span>
              <button v-if="isOverridden('exhausted')" type="button" class="sc-reset-link" @click="emit('resetCollab', 'exhausted', '槽位不足策略')">恢复继承</button>
            </div>
            <p class="sc-desc">并行任务达到槽位上限时的调度策略。</p>
          </div>
          <div class="sc-control">
            <div class="sc-segmented" role="radiogroup" aria-label="槽位不足时">
              <button type="button" :class="{ active: collabConfig.exhausted === 'wait' }" @click="emit('updateCollab', 'exhausted', 'wait', '槽位不足策略')">等待</button>
              <button type="button" :class="{ active: collabConfig.exhausted === 'temporary' }" @click="emit('updateCollab', 'exhausted', 'temporary', '槽位不足策略')">临时创建</button>
              <button type="button" :class="{ active: collabConfig.exhausted === 'serial' }" @click="emit('updateCollab', 'exhausted', 'serial', '槽位不足策略')">串行</button>
            </div>
          </div>
        </div>

        <div class="sc-row" :class="{ overridden: isOverridden('parallel') }">
          <div class="sc-meta">
            <div class="sc-title-line">
              <span class="sc-title">卡内步骤并行执行</span>
              <span v-if="isOverridden('parallel')" class="sc-tag sc-tag-override">已覆盖</span>
            </div>
            <p class="sc-desc">允许同一张卡片内互不依赖的步骤并行运行。</p>
          </div>
          <div class="sc-control align-end">
            <button
              type="button"
              class="sc-switch"
              role="switch"
              :aria-checked="collabConfig.parallel"
              aria-label="卡内步骤并行执行"
              @click="emit('updateCollab', 'parallel', !collabConfig.parallel, '卡内并行')"
            />
          </div>
        </div>

        <div class="sc-row" :class="{ overridden: isOverridden('prewarm') }">
          <div class="sc-meta">
            <div class="sc-title-line">
              <span class="sc-title">预建常驻槽位</span>
              <span v-if="isOverridden('prewarm')" class="sc-tag sc-tag-override">已覆盖</span>
            </div>
            <p class="sc-desc">提前准备好常驻工作树以减少任务启动等待。</p>
          </div>
          <div class="sc-control align-end">
            <button
              type="button"
              class="sc-switch"
              role="switch"
              :aria-checked="collabConfig.prewarm"
              aria-label="预建常驻槽位"
              @click="emit('updateCollab', 'prewarm', !collabConfig.prewarm, '预建槽位')"
            />
          </div>
        </div>
      </template>

      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">关闭编排时的工作树留存</span>
            <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
          </div>
          <p class="sc-desc">仅影响未使用编排的任务；遇到未提交改动或冲突时始终保留。</p>
        </div>
        <div class="sc-control">
          <div class="sc-segmented" role="radiogroup" aria-label="关闭编排时的工作树留存">
            <button type="button" :disabled="isProjectScope" :class="{ active: worktreeRetention === 'keep' }" @click="emit('updateGlobal', { worktreeRetention: 'keep' }, '工作树留存策略')">保留并手动合并</button>
            <button type="button" :disabled="isProjectScope" :class="{ active: worktreeRetention === 'merge-and-delete' }" @click="emit('updateGlobal', { worktreeRetention: 'merge-and-delete' }, '工作树留存策略')">验收后合并删除</button>
          </div>
        </div>
      </div>

      <div class="sc-row" :class="{ 'global-locked': isProjectScope }">
        <div class="sc-meta">
          <div class="sc-title-line">
            <span class="sc-title">首次开发显示工作树引导</span>
            <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
          </div>
          <p class="sc-desc">开启后，下次把卡片拖入开发列时会弹出工作树说明与维度选择。</p>
        </div>
        <div class="sc-control align-end">
          <button
            type="button"
            class="sc-switch"
            role="switch"
            :aria-checked="!gitGuideDismissed"
            aria-label="首次开发显示工作树引导"
            :disabled="isProjectScope"
            @click="emit('updateGlobal', { gitGuideDismissed: !gitGuideDismissed }, '工作树引导')"
          />
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片 3：自动提交与 Commit 模板 -->
  <section id="sec-git-commit" class="sc-card">
    <div class="sc-card-head">
      <div class="sc-card-head-text">
        <h3>自动提交与 Commit 模板</h3>
        <p>实时预览最终生成的提交说明；文档默认挂载于各项目仓库的 <code>docs/</code> 目录。</p>
      </div>
      <span v-if="isProjectScope" class="sc-tag sc-tag-inherit">仅全局生效</span>
    </div>
    <div class="sc-card-body padded">
      <div class="sc-row" :class="{ 'global-locked': isProjectScope }" style="padding-top:0;">
        <div class="sc-meta">
          <div class="sc-title-line"><span class="sc-title">非隔离执行后自动提交</span></div>
          <p class="sc-desc">工作树隔离执行始终自动提交；此项控制直接在主目录执行时是否也自动 <code>git commit</code>（会直接改写主干，默认关闭）。</p>
        </div>
        <div class="sc-control align-end">
          <button
            type="button"
            class="sc-switch"
            role="switch"
            :aria-checked="gitAutoCommitNonWorktree"
            aria-label="非隔离执行后自动提交"
            :disabled="isProjectScope"
            @click="emit('updateGlobal', { gitAutoCommitNonWorktree: !gitAutoCommitNonWorktree }, '非隔离自动提交')"
          />
        </div>
      </div>

      <div class="sc-row wide-control" :class="{ 'global-locked': isProjectScope }" style="padding-bottom:4px;">
        <div class="sc-meta">
          <div class="sc-title-line"><span class="sc-title">自动提交 Message 模板</span></div>
          <p class="sc-desc">可用占位符：<code>{type}</code>（bug→fix / feature→feat）、<code>{scope}</code>（ZK-N）、<code>{title}</code>，留空恢复默认。</p>
        </div>
        <div class="sc-control">
          <input
            v-model="commitTemplateDraft"
            class="sc-input mono"
            maxlength="200"
            :disabled="isProjectScope"
            placeholder="{type}({scope}): {title}"
            aria-label="自动提交 message 模板"
            @change="saveCommitTemplate"
          />
        </div>
      </div>

      <div class="sc-commit-preview">
        <span style="color:var(--sc-ink-muted);font-family:var(--font-sans);font-size:11.5px;">实时预览</span>
        <span>{{ commitPreview }}</span>
      </div>
    </div>
  </section>
</template>

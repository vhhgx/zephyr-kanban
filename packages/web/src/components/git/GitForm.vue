<script setup lang="ts">
import BaseDialog from '../BaseDialog.vue'
import { useGit } from './useGitManager.ts'

defineProps<{ title: string; submit?: string; danger?: boolean; disabled?: boolean; wide?: boolean; inline?: boolean }>()
defineEmits<{ submit: [] }>()
const { open, busy, cancellable, cancel, repo, elapsed } = useGit()
</script>

<template>
  <section v-if="inline" class="gm-inline" :aria-label="title" :aria-busy="!!busy">
    <div class="gm-fields">
      <slot />
      <p v-if="repo.active && submit" class="gm-hint">有 Agent 正在执行，结束后请刷新仓库。</p>
    </div>
    <footer v-if="submit" class="gm-inline-actions">
      <slot name="hint" />
      <button type="button" class="button button-primary" :disabled="disabled || !!busy || !!repo.active" @click="$emit('submit')">
        {{ busy ? busy + '中…' : submit }}
      </button>
    </footer>
  </section>
  <BaseDialog v-else :open="true" :title="title" :content-class="'gm gm-form' + (wide ? ' gm-wide' : '')"
    positioner-class="gm-sub-positioner" :close-disabled="!!busy" :can-close="() => !busy" @close="open(null)">
    <form @submit.prevent="!busy && !disabled && !repo.active && submit && $emit('submit')">
      <div class="gm-fields gm-scroll">
        <slot />
        <p v-if="repo.active && submit" class="gm-hint">Agent 执行中，完成后请刷新仓库再操作。</p>
      </div>
      <footer class="dialog-actions">
        <small v-if="busy && elapsed" role="status">已用 {{ elapsed }} 秒</small>
        <button v-if="cancellable" type="button" class="button button-secondary" @click="cancel">取消操作</button>
        <button v-else type="button" class="button button-secondary" :disabled="!!busy" @click="open(null)">{{ submit ? '取消' : '关闭' }}</button>
        <button v-if="submit" type="submit" class="button" :class="danger ? 'button-danger' : 'button-primary'" :disabled="disabled || !!busy || !!repo.active">{{ busy ? busy + '中…' : submit }}</button>
      </footer>
    </form>
  </BaseDialog>
</template>

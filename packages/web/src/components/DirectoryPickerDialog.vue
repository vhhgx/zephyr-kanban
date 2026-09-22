<script setup lang="ts">
/**
 * 目录选择器（独立弹窗）。
 *
 * 与其它弹窗的差别只在「确认语义」：列表里点一下只改草稿，按「确认选择」才
 * 通过 confirm 回传路径，取消不留痕——调用方拿到的永远是用户明确认可的值。
 *
 * 行的交互是两段式：点名称=选中当前行，点右侧箭头=进入该子目录。原型只有
 * 「选中」一种点击，导致只能靠地址栏和快捷键往下钻，这里不照搬。
 *
 * 数据源是 /api/v1/admin/directories，它的 path / parent / directories /
 * shortcuts 四个字段正好对应地址栏、向上按钮、列表与快捷导航。
 */
import { ref, watch } from 'vue'
import { ArrowUp } from '@lucide/vue'
import { api, type DirectoryListing } from '../api/client.ts'
import BaseDialog from './BaseDialog.vue'

const props = withDefaults(defineProps<{
  title?: string
  eyebrow?: string | undefined
  /** 受控打开时的起始目录；缺省落在服务端默认目录（用户主目录）。 */
  initialPath?: string | undefined
  /** 确认按钮文案：选择目录 / 添加位置等语义由调用方决定。 */
  confirmLabel?: string
}>(), {
  title: '选择目录',
  eyebrow: undefined,
  initialPath: undefined,
  confirmLabel: '确认选择',
})

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ confirm: [path: string] }>()

const listing = ref<DirectoryListing | null>(null)
const addressInput = ref('')
/** 草稿选择：只在本地高亮，确认后才回传给调用方。 */
const selectedPath = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

async function browse(path?: string): Promise<void> {
  busy.value = true
  error.value = null
  try {
    listing.value = await api.directories(path)
    addressInput.value = listing.value.path
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '目录不可访问'
  } finally {
    busy.value = false
  }
}

async function initialize(): Promise<void> {
  selectedPath.value = ''
  error.value = null
  await browse(props.initialPath === undefined || props.initialPath === '' ? undefined : props.initialPath)
}

// immediate：调用方可能一挂载就是打开态（受控父级直接传 open），此时没有变化事件可等。
watch(open, value => { if (value) void initialize() }, { immediate: true })

function confirm(): void {
  if (selectedPath.value === '' || busy.value) return
  emit('confirm', selectedPath.value)
  open.value = false
}
</script>

<template>
  <BaseDialog
    v-model:open="open"
    :lazy-mount="true"
    :unmount-on-exit="true"
    :eyebrow="eyebrow"
    :title="title"
    content-class="directory-picker"
    close-aria-label="关闭目录选择器"
    :close-disabled="busy"
    :can-close="() => !busy"
  >
    <div class="directory-picker-body">
      <p v-if="error" class="inline-error picker-error">{{ error }}</p>

      <div class="directory-address">
        <button
          class="icon-button"
          type="button"
          title="上级目录"
          aria-label="上级目录"
          :disabled="busy || !listing?.parent"
          @click="listing?.parent && browse(listing.parent)"
        >
          <ArrowUp :size="16" />
        </button>
        <input
          v-model="addressInput"
          autocomplete="off"
          spellcheck="false"
          aria-label="目录路径"
          placeholder="输入绝对路径后回车"
          @keydown.enter.prevent="browse(addressInput)"
        />
      </div>

      <div class="directory-shortcuts">
        <button
          v-for="shortcut in listing?.shortcuts ?? []"
          :key="shortcut.path"
          type="button"
          :class="{ active: shortcut.path === listing?.path }"
          :disabled="busy"
          @click="browse(shortcut.path)"
        >{{ shortcut.name }}</button>
      </div>

      <ol class="directory-list" aria-label="子目录">
        <li v-for="directory in listing?.directories ?? []" :key="directory.path" :class="{ selected: selectedPath === directory.path }">
          <button type="button" class="directory-select" @click="selectedPath = directory.path">
            <span class="f-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z" /></svg></span>
            <span class="f-name">{{ directory.name }}</span>
          </button>
          <button
            type="button"
            class="directory-open"
            :aria-label="`进入 ${directory.name}`"
            :title="`进入 ${directory.name}`"
            @click="browse(directory.path)"
          >
            <span class="f-arrow" aria-hidden="true">›</span>
          </button>
        </li>
        <li v-if="!busy && (listing?.directories.length ?? 0) === 0" class="directory-empty">没有子目录</li>
      </ol>
    </div>

    <template #actions>
      <footer class="directory-picker-footer">
        <code :class="{ 'path-selected': selectedPath !== '' }" :title="selectedPath || undefined">{{ selectedPath || '未选择目录' }}</code>
        <button class="button button-secondary" type="button" :disabled="busy" @click="open = false">取消</button>
        <button class="button button-primary" type="button" :disabled="busy || selectedPath === ''" @click="confirm">{{ confirmLabel }}</button>
      </footer>
    </template>
  </BaseDialog>
</template>

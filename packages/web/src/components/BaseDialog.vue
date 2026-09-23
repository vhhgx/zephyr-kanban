<script setup lang="ts">
/**
 * 弹窗外壳。
 *
 * 13 个弹窗原本各自复制同一段 Ark Dialog 样板，差异只有四处：头部文案、
 * Content/Positioner 的追加类名、正文容器标签、头部右侧关闭控件的形态。
 * 这里把差异做成 props，DOM 结构与原先保持一致——迁移期要求渲染零差异，
 * 因此 `bodyTag` 这类看起来多余的开关在 Phase 4 视觉重构前不要动。
 *
 * 关闭语义统一为「向上 emit close」，由调用方决定是 close 还是 cancel，
 * 并自行做忙碌守卫（原先散落在各处的 `!busy && emit(...)`）。
 */
import { computed } from 'vue'
import { Dialog } from '@ark-ui/vue/dialog'
import { X } from '@lucide/vue'

const props = withDefaults(defineProps<{
  /** 受控模式传入；不传表示「常开」，由父级条件挂载控制显隐 */
  open?: boolean | undefined
  title: string
  eyebrow?: string | undefined
  /** 追加到 Dialog.Content 的类名 */
  contentClass?: string | undefined
  /** 追加到 Dialog.Positioner 的类名 */
  positionerClass?: string | undefined
  /** 正文容器标签。原实现有三种：div / section / 无包裹，保真保留 */
  bodyTag?: 'none' | 'div' | 'section'
  /** trigger：Ark 的 CloseTrigger；button：普通按钮；none：不渲染关闭控件 */
  closeMode?: 'trigger' | 'button' | 'none'
  closeAriaLabel?: string
  closeDisabled?: boolean
  /** 关闭守卫：返回 false 时忽略本次关闭请求。受控模式下父级无法在 close 事件里否决
   *  （update:open 会先行生效），因此忙碌拦截必须走这里。 */
  canClose?: (() => boolean) | undefined
  lazyMount?: boolean
  unmountOnExit?: boolean
}>(), {
  open: undefined,
  eyebrow: undefined,
  contentClass: undefined,
  positionerClass: undefined,
  bodyTag: 'none',
  closeMode: 'trigger',
  closeAriaLabel: '关闭',
  closeDisabled: false,
  canClose: undefined,
  lazyMount: false,
  unmountOnExit: false,
})

const emit = defineEmits<{ close: []; 'update:open': [value: boolean] }>()

const isControlled = computed(() => props.open !== undefined)

function requestClose(): void {
  if (props.canClose !== undefined && !props.canClose()) return
  if (isControlled.value) emit('update:open', false)
  emit('close')
}

function handleOpenChange(details: { open: boolean }): void {
  if (details.open) {
    // Ark 的触发器会自行把内部状态切到 open，必须回传父级，否则受控弹窗打不开。
    if (isControlled.value) emit('update:open', true)
    return
  }
  requestClose()
}
</script>

<template>
  <Dialog.Root
    :open="open ?? true"
    :close-on-interact-outside="false"
    :lazy-mount="lazyMount"
    :unmount-on-exit="unmountOnExit"
    @open-change="handleOpenChange"
  >
    <slot name="trigger" />
    <Teleport to="body">
      <Dialog.Backdrop class="dialog-backdrop" />
      <Dialog.Positioner :class="['dialog-positioner', positionerClass]" @click.self="requestClose">
        <Dialog.Content :class="['dialog-content', contentClass]">
          <header class="dialog-header">
            <slot name="header-icon" />
            <div>
              <span v-if="eyebrow !== undefined" class="eyebrow">{{ eyebrow }}</span>
              <Dialog.Title>{{ title }}</Dialog.Title>
            </div>
            <slot name="header-extra" />
            <Dialog.CloseTrigger
              v-if="closeMode === 'trigger'"
              class="icon-button"
              :aria-label="closeAriaLabel"
              title="关闭"
              :disabled="closeDisabled"
            >
              <X :size="18" />
            </Dialog.CloseTrigger>
            <button
              v-else-if="closeMode === 'button'"
              class="icon-button"
              type="button"
              :aria-label="closeAriaLabel"
              title="关闭"
              :disabled="closeDisabled"
              @click="emit('close')"
            >
              <X :size="18" />
            </button>
          </header>
          <div v-if="bodyTag === 'div'" class="dialog-body">
            <slot />
          </div>
          <section v-else-if="bodyTag === 'section'" class="dialog-body">
            <slot />
          </section>
          <slot v-else />
          <slot name="actions" />
        </Dialog.Content>
      </Dialog.Positioner>
    </Teleport>
  </Dialog.Root>
</template>

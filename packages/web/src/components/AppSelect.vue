<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { Check, ChevronDown } from '@lucide/vue'

export interface AppSelectOption {
  readonly value: string
  readonly label: string
  /** 次要说明（如版本号），以等宽小字显示在 label 右侧 */
  readonly hint?: string
  readonly disabled?: boolean
}

const props = defineProps<{
  modelValue: string
  options: readonly AppSelectOption[]
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; change: [value: string] }>()

const open = ref(false)
const root = ref<HTMLElement | null>(null)
// 弹层挂载点：位于弹窗内时挂到弹窗内容里，避免被 Ark 判定为"点击弹窗外部"而关闭整个弹窗。
const teleportTarget = ref<HTMLElement | string>('body')
const list = ref<HTMLElement | null>(null)
const listStyle = ref<Record<string, string>>({})
const activeIndex = ref(-1)

const selected = computed(() => props.options.find(option => option.value === props.modelValue) ?? null)
const enabledOptions = computed(() => props.options.filter(option => !option.disabled))

function position(): void {
  if (root.value === null) return
  const rect = root.value.getBoundingClientRect()
  const gap = 6
  const maxHeight = 264
  const host = teleportTarget.value
  const container = host instanceof HTMLElement ? host : null
  // 列表是 position: fixed。若祖先里有 backdrop-filter / transform / filter 之类，
  // 该祖先就成了它的包含块，fixed 的坐标原点随之从视口变成这个祖先——玻璃拟态弹窗
  // 正是这种情况。不换算，列表会整块偏移，再被弹窗的 overflow: hidden 裁掉，
  // 表现出来就是「下拉点不动」。
  const box = container !== null && fixedContainingBlock(container) !== null
    ? container.getBoundingClientRect()
    : null
  const originX = box === null ? 0 : box.left
  const originY = box === null ? 0 : box.top
  // 可用的上下边界与水平夹取范围都跟着包含块走，否则会按视口算出一个塞不进弹窗的高度。
  const boundLeft = box === null ? 0 : box.left
  const boundRight = box === null ? window.innerWidth : box.right
  const boundBottom = box === null ? window.innerHeight : box.bottom
  const width = Math.min(Math.max(rect.width, 200), Math.max(160, boundRight - boundLeft - 24))
  const below = boundBottom - rect.bottom - gap - 12
  const above = rect.top - originY - gap - 12
  const style: Record<string, string> = {
    left: `${Math.max(boundLeft + 12, Math.min(rect.left, boundRight - width - 12)) - originX}px`,
    width: `${width}px`,
  }
  if (below >= 160 || below >= above) {
    style.top = `${rect.bottom + gap - originY}px`
    style.maxHeight = `${Math.min(maxHeight, Math.max(below, 120))}px`
  } else {
    style.bottom = `${originY + (box === null ? window.innerHeight : box.height) - rect.top + gap}px`
    style.maxHeight = `${Math.min(maxHeight, Math.max(above, 120))}px`
  }
  listStyle.value = style
}

/** 找出会把 position: fixed 的包含块抢到自身上的最近祖先。 */
function fixedContainingBlock(node: HTMLElement): HTMLElement | null {
  for (let el: HTMLElement | null = node; el !== null && el !== document.body; el = el.parentElement) {
    const style = window.getComputedStyle(el)
    if (style.transform !== 'none' || style.perspective !== 'none' || style.filter !== 'none') return el
    const backdrop = style.backdropFilter ?? ''
    if (backdrop !== '' && backdrop !== 'none') return el
    if (/transform|perspective|filter/.test(style.willChange)) return el
    if (/paint|layout|strict|content/.test(style.contain)) return el
  }
  return null
}

async function openList(): Promise<void> {
  if (props.disabled || open.value) return
  teleportTarget.value = root.value?.closest<HTMLElement>('.dialog-content') ?? 'body'
  position()
  activeIndex.value = props.options.findIndex(option => option.value === props.modelValue)
  open.value = true
  await nextTick()
  // 先把选中项滚进视野，再挂监听：scrollIntoView 自身触发的 scroll 不会误关闭弹层。
  list.value?.querySelector<HTMLElement>('.app-select-option.selected')?.scrollIntoView({ block: 'nearest' })
  window.addEventListener('pointerdown', onOutside, true)
  window.addEventListener('resize', close)
  window.addEventListener('scroll', onScroll, true)
}

function close(): void {
  if (!open.value) return
  open.value = false
  window.removeEventListener('pointerdown', onOutside, true)
  window.removeEventListener('resize', close)
  window.removeEventListener('scroll', onScroll, true)
}

function onOutside(event: PointerEvent): void {
  const target = event.target as Node
  if (root.value?.contains(target) || list.value?.contains(target)) return
  close()
}

/** 页面滚动才关闭；弹层自身的滚动必须忽略，否则列表一滚就消失。 */
function onScroll(event: Event): void {
  const target = event.target
  if (target instanceof Node && (list.value?.contains(target) === true || root.value?.contains(target) === true)) return
  close()
}

function choose(option: AppSelectOption): void {
  if (option.disabled) return
  emit('update:modelValue', option.value)
  emit('change', option.value)
  close()
}

function moveActive(delta: number): void {
  const items = enabledOptions.value
  if (items.length === 0) return
  const current = items.findIndex(option => option.value === props.options[activeIndex.value]?.value)
  const next = (current + delta + items.length) % items.length
  activeIndex.value = props.options.indexOf(items[next]!)
  void nextTick(() => list.value?.querySelector('.app-select-option.active')?.scrollIntoView({ block: 'nearest' }))
}

function onTriggerKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (open.value) {
      event.preventDefault()
      close()
    }
    return
  }
  if (!open.value && (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown')) {
    event.preventDefault()
    void openList()
    return
  }
  if (!open.value) return
  if (event.key === 'ArrowDown') { event.preventDefault(); moveActive(1) }
  else if (event.key === 'ArrowUp') { event.preventDefault(); moveActive(-1) }
  else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    const option = props.options[activeIndex.value]
    if (option !== undefined) choose(option)
  }
}

onBeforeUnmount(close)
</script>

<template>
  <div ref="root" class="app-select" :class="{ open, disabled }">
    <button
      type="button"
      class="app-select-trigger"
      :aria-label="ariaLabel"
      :aria-expanded="open"
      :disabled="disabled"
      @click="open ? close() : openList()"
      @keydown="onTriggerKeydown"
    >
      <span
        class="app-select-value"
        :class="{ placeholder: selected === null }"
        :title="selected ? (selected.hint ? `${selected.label} ${selected.hint}` : selected.label) : (placeholder ?? '请选择')"
      >
        {{ selected?.label ?? placeholder ?? '请选择' }}
        <small v-if="selected?.hint">{{ selected.hint }}</small>
      </span>
      <ChevronDown :size="14" class="app-select-caret" />
    </button>
    <Teleport :to="teleportTarget">
      <ol v-if="open" ref="list" class="app-select-list" role="listbox" :style="listStyle">
        <li v-for="(option, index) in options" :key="option.value || '__empty__'">
          <button
            type="button"
            class="app-select-option"
            :class="{ selected: option.value === modelValue, active: index === activeIndex }"
            role="option"
            :aria-selected="option.value === modelValue"
            :disabled="option.disabled"
            @click="choose(option)"
            @pointerenter="activeIndex = index"
          >
            <span class="app-select-option-label" :title="option.hint ? `${option.label} ${option.hint}` : option.label">{{ option.label }}<small v-if="option.hint">{{ option.hint }}</small></span>
            <Check v-if="option.value === modelValue" :size="14" />
          </button>
        </li>
        <li v-if="options.length === 0" class="app-select-empty">暂无可选项</li>
      </ol>
    </Teleport>
  </div>
</template>

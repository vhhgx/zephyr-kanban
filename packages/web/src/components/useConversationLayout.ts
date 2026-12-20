import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const storageKey = 'zephyr.global-agent-width'
const inputKey = 'zephyr.global-agent-input-height'
const minWidth = 440
const minInputHeight = 48
const normalInputHeight = 56

function savedSize(key: string, min: number): number | null {
  try {
    const saved = Number(localStorage.getItem(key))
    return Number.isFinite(saved) && saved >= min ? saved : null
  } catch {
    return null
  }
}

function remember(key: string, value: number | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, String(value))
  } catch { /* Private browsing can disable persistent storage. */ }
}

/** The conversation and composer are sized independently. History adds width to the left. */
export function useConversationLayout() {
  const expanded = ref(false)
  const sidebarOpen = ref(false)
  const viewport = ref(window.innerWidth)
  const preferred = ref(savedSize(storageKey, minWidth))
  const preferredHeight = ref(savedSize(inputKey, minInputHeight))
  const viewportHeight = ref(window.visualViewport?.height ?? window.innerHeight)
  const resizing = ref<'width' | 'height' | null>(null)
  const mobile = computed(() => viewport.value <= 620)
  const maxInputHeight = computed(() => {
    const height = expanded.value && !mobile.value ? Math.min(viewportHeight.value * .9, viewportHeight.value - 48) : viewportHeight.value
    return Math.max(minInputHeight, Math.floor(Math.min(height * .5, height - 245)))
  })
  const inputHeight = computed(() => Math.min(maxInputHeight.value, preferredHeight.value ?? normalInputHeight))
  const side = computed(() => Math.round(Math.min(320, Math.max(256, viewport.value * 0.17))))
  const available = computed(() => viewport.value - (expanded.value ? 48 : 24))
  const width = computed(() => {
    if (mobile.value) return viewport.value
    const normal = preferred.value ?? Math.min(1120, Math.max(640, Math.round(viewport.value * 0.52)))
    const large = Math.max(normal, Math.min(1640, Math.round(viewport.value * 0.72)))
    return Math.min(available.value, expanded.value ? large : normal)
  })
  const overlay = computed(() => mobile.value || width.value + side.value > available.value)
  const sideSpace = computed(() => sidebarOpen.value && !overlay.value ? side.value : 0)
  const maxWidth = computed(() => available.value - sideSpace.value)
  const shellStyle = computed(() => {
    const total = width.value + sideSpace.value
    const centered = Math.round((viewport.value - width.value) / 2)
    // Reserve left clearance even while history is hidden, so toggling never moves the text.
    const right = overlay.value ? centered : Math.min(centered, viewport.value - width.value - side.value - 24)
    return {
      width: `${total}px`,
      '--history-width': `${side.value}px`,
      ...(expanded.value && !mobile.value ? { right: `${right}px` } : {}),
    }
  })
  function resetWidth() {
    preferred.value = null
    remember(storageKey, null)
  }
  function adjustWidth(change: number) {
    preferred.value = Math.min(maxWidth.value, Math.max(minWidth, width.value + change))
    remember(storageKey, preferred.value)
  }
  function resetInputHeight() {
    preferredHeight.value = null
    remember(inputKey, null)
  }
  function adjustInputHeight(change: number) {
    preferredHeight.value = Math.min(maxInputHeight.value, Math.max(minInputHeight, inputHeight.value + change))
    remember(inputKey, preferredHeight.value)
  }
  let stopResize: (() => void) | undefined
  function startResizeDrawer(event: PointerEvent) {
    if (expanded.value || mobile.value) return
    startResize(event, 'width')
  }
  function startResizeInput(event: PointerEvent) { startResize(event, 'height') }
  function startResize(event: PointerEvent, axis: 'width' | 'height') {
    if (event.button !== 0) return
    stopResize?.()
    const vertical = axis === 'height'
    const start = vertical ? inputHeight.value + event.clientY : width.value + event.clientX
    const limit = vertical ? maxInputHeight.value : maxWidth.value
    const target = vertical ? preferredHeight : preferred
    resizing.value = axis
    const move = (ev: PointerEvent) => {
      if (event.pointerId !== ev.pointerId) return
      const next = start - (vertical ? ev.clientY : ev.clientX)
      target.value = Math.round(Math.min(limit, Math.max(vertical ? minInputHeight : minWidth, next)))
    }
    const stop = () => {
      resizing.value = null
      remember(vertical ? inputKey : storageKey, target.value)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      stopResize = undefined
    }
    stopResize = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
  }
  function syncViewport() {
    viewport.value = window.innerWidth
    viewportHeight.value = window.visualViewport?.height ?? window.innerHeight
  }
  onMounted(() => {
    window.addEventListener('resize', syncViewport)
    window.visualViewport?.addEventListener('resize', syncViewport)
  })
  onBeforeUnmount(() => {
    stopResize?.()
    window.removeEventListener('resize', syncViewport)
    window.visualViewport?.removeEventListener('resize', syncViewport)
  })
  return {
    expanded, sidebarOpen, mobile, overlay, resizing, shellStyle, width, minWidth, maxWidth,
    startResizeDrawer, adjustWidth, resetWidth,
    inputHeight, minInputHeight, maxInputHeight, startResizeInput, adjustInputHeight, resetInputHeight,
    finishResize: () => stopResize?.(),
  }
}

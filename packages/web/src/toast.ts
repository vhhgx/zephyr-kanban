import { reactive } from 'vue'

export type ToastTone = 'info' | 'error' | 'success'

export const toastState = reactive<{
  message: string | null
  tone: ToastTone
}>({
  message: null,
  tone: 'info',
})

let timer: ReturnType<typeof setTimeout> | undefined

/** 全局轻量浮动提示：用于操作反馈与校验/接口报错，避免在弹窗或浮窗 DOM 内硬插红框导致抖动。 */
export function showToast(message: string, tone: ToastTone = 'info'): void {
  const trimmed = message.trim()
  if (trimmed === '') return
  toastState.message = trimmed
  toastState.tone = tone
  if (timer !== undefined) clearTimeout(timer)
  timer = setTimeout(() => {
    toastState.message = null
    timer = undefined
  }, tone === 'error' ? 3_400 : 2_400)
}

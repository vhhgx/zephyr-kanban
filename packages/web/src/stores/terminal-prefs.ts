import { ref } from 'vue'
import { defineStore } from 'pinia'
import { api } from '../api/client.ts'
import { cacheTerminalPreferences, readCachedTerminalPreferences, type TerminalPreferences } from '../fonts.ts'

/**
 * 终端外观偏好（字体族 / 字号 / 光标样式 / 闪烁）。
 *
 * 真源是后端全局设置，但终端面板可能在任何时刻挂载，不能等 /settings 回来才渲染。
 * 因此这里维护一份进程内的响应式副本：启动时用 localStorage 缓存铺底，设置页读到服务端值
 * 后再覆盖；用户改动即时 set 并落缓存，所有已开终端通过 watch 立刻套用。
 */
export const useTerminalPrefsStore = defineStore('terminal-prefs', () => {
  const cached = readCachedTerminalPreferences()
  const fontFamily = ref<string | null>(cached.fontFamily)
  const fontSize = ref<number | null>(cached.fontSize)
  const lineHeight = ref<number | null>(cached.lineHeight)
  const cursorStyle = ref<TerminalPreferences['cursorStyle']>(cached.cursorStyle)
  const cursorBlink = ref<boolean | null>(cached.cursorBlink)

  function snapshot(): TerminalPreferences {
    return { fontFamily: fontFamily.value, fontSize: fontSize.value, lineHeight: lineHeight.value, cursorStyle: cursorStyle.value, cursorBlink: cursorBlink.value }
  }

  /** 从服务端设置回填（设置页 onMounted 读到后调用）。 */
  function hydrate(next: Partial<TerminalPreferences>): void {
    if (next.fontFamily !== undefined) fontFamily.value = next.fontFamily
    if (next.fontSize !== undefined) fontSize.value = next.fontSize
    if (next.lineHeight !== undefined) lineHeight.value = next.lineHeight
    if (next.cursorStyle !== undefined) cursorStyle.value = next.cursorStyle
    if (next.cursorBlink !== undefined) cursorBlink.value = next.cursorBlink
    cacheTerminalPreferences(snapshot())
  }

  /** 用户本地改动：即时生效 + 落缓存（由设置页负责写回服务端）。 */
  function set(next: Partial<TerminalPreferences>): void {
    hydrate(next)
  }

  // 服务端拉取只做一次：终端挂载时调用，进程内共享结果，避免每个终端各拉一遍。
  let serverFetched = false
  /**
   * 从后端全局设置拉取终端外观并回填（终端挂载即调，不再依赖「先打开设置页」写下的缓存）。
   * 已有缓存时先按缓存渲染，这里拿到服务端值后再覆盖（可能是别的设备改过的）。
   * 失败静默：终端照常用缓存/默认值，不因设置接口异常而受影响。
   */
  async function hydrateFromServer(): Promise<void> {
    if (serverFetched) return
    serverFetched = true
    try {
      const settings = await api.settings()
      hydrate({
        fontFamily: settings.terminalFontFamily,
        fontSize: settings.terminalFontSize,
        lineHeight: settings.terminalLineHeight,
        cursorStyle: settings.terminalCursorStyle,
        cursorBlink: settings.terminalCursorBlink,
      })
    } catch {
      serverFetched = false
    }
  }

  return { fontFamily, fontSize, lineHeight, cursorStyle, cursorBlink, snapshot, hydrate, set, hydrateFromServer }
})

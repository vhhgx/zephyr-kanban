/**
 * 用户自定义界面字体（VS Code 式）：填入本机已安装的字体名，注入 --font-user 即全局优先生效；
 * 字体未安装时浏览器照常回退到 --font-sans 栈的下一位，不加载任何字体文件、无版权问题。
 *
 * 注入用 JSON.stringify 加引号并转义特殊字符——字体名来自服务端设置，必须防 CSS 注入。
 */
const CACHE_KEY = 'zephyr.preferred-font'

export function applyPreferredFont(name: string | null): void {
  const root = document.documentElement
  const trimmed = name?.trim() ?? ''
  if (trimmed === '') {
    root.style.removeProperty('--font-user')
    try { localStorage.removeItem(CACHE_KEY) } catch { /* 隐私模式忽略 */ }
    return
  }
  root.style.setProperty('--font-user', JSON.stringify(trimmed))
  try { localStorage.setItem(CACHE_KEY, trimmed) } catch { /* 隐私模式忽略 */ }
}

/** 启动时先从 localStorage 缓存应用，避免等接口返回前闪回默认字体。 */
export function applyCachedPreferredFont(): void {
  try {
    const cached = localStorage.getItem(CACHE_KEY)
    if (cached !== null && cached.trim() !== '') {
      document.documentElement.style.setProperty('--font-user', JSON.stringify(cached.trim()))
    }
  } catch { /* 隐私模式忽略 */ }
}

/** 终端外观偏好：字体族 / 字号 / 光标样式(block|underline|bar) / 是否闪烁。null = 跟随默认。 */
export interface TerminalPreferences {
  readonly fontFamily: string | null
  readonly fontSize: number | null
  readonly cursorStyle: 'block' | 'underline' | 'bar' | null
  readonly cursorBlink: boolean | null
}

const TERMINAL_CACHE_KEY = 'zephyr.terminal-prefs'

/** 缓存终端偏好：终端面板挂载即读，避免等 /settings 返回前闪一帧默认外观。 */
export function cacheTerminalPreferences(prefs: TerminalPreferences): void {
  try { localStorage.setItem(TERMINAL_CACHE_KEY, JSON.stringify(prefs)) } catch { /* 隐私模式忽略 */ }
}

/** 读回缓存的终端偏好；无缓存或损坏时返回全 null（即默认外观）。 */
export function readCachedTerminalPreferences(): TerminalPreferences {
  try {
    const raw = localStorage.getItem(TERMINAL_CACHE_KEY)
    if (raw === null) return { fontFamily: null, fontSize: null, cursorStyle: null, cursorBlink: null }
    const parsed = JSON.parse(raw) as Partial<TerminalPreferences>
    const cursorStyle = parsed.cursorStyle === 'block' || parsed.cursorStyle === 'underline' || parsed.cursorStyle === 'bar' ? parsed.cursorStyle : null
    const fontSize = typeof parsed.fontSize === 'number' && Number.isInteger(parsed.fontSize) && parsed.fontSize >= 6 && parsed.fontSize <= 40 ? parsed.fontSize : null
    return {
      fontFamily: typeof parsed.fontFamily === 'string' && parsed.fontFamily.trim() !== '' ? parsed.fontFamily.trim() : null,
      fontSize,
      cursorStyle,
      cursorBlink: typeof parsed.cursorBlink === 'boolean' ? parsed.cursorBlink : null,
    }
  } catch {
    return { fontFamily: null, fontSize: null, cursorStyle: null, cursorBlink: null }
  }
}

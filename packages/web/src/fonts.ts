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

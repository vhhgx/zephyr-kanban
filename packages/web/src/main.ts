import '@fontsource-variable/manrope'
import '@fontsource/ibm-plex-mono/500.css'
import '@xterm/xterm/css/xterm.css'
import 'vitepress/dist/client/theme-default/styles/base.css'
import 'vitepress/dist/client/theme-default/styles/components/vp-doc.css'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router/index.ts'
import './styles/article.css'
// 分区样式表：import 顺序即级联顺序，不可调整。
// 每个文件都是原 main.css 的连续切片（见各文件头部注释的行号区间），
// 顺序调整或跨文件搬动规则都会改变渲染结果。
import './styles/tokens.css'
import './styles/base.css'
import './styles/shell.css'
import './styles/detail.css'
import './styles/tools.css'
import './styles/dialogs.css'
import './styles/overlays.css'
import './styles/responsive.css'
import './styles/widgets.css'

function showUpdateBanner(): void {
  if (document.querySelector('.pwa-update-banner') !== null) return
  const banner = document.createElement('button')
  banner.className = 'pwa-update-banner'
  banner.type = 'button'
  banner.textContent = '新版本已就绪，点击刷新'
  banner.addEventListener('click', () => window.location.reload())
  document.body.appendChild(banner)
}

/**
 * 构建版本自检：把当前加载的入口脚本与服务端最新 index.html 对比。
 * service worker 的旧缓存会让人长期停留在旧前端，这里直接暴露差异并给出刷新入口。
 */
async function checkBuildVersion(): Promise<void> {
  const loaded = [...document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')]
    .map(script => new URL(script.src).pathname)
    .find(path => path.startsWith('/assets/'))
  if (loaded === undefined) return
  try {
    const html = await fetch('/index.html', { cache: 'no-store' }).then(response => response.text())
    const latest = /src="(\/assets\/[^"]+)"/.exec(html)?.[1]
    if (latest !== undefined && latest !== loaded) showUpdateBanner()
  } catch { /* 离线时忽略 */ }
}

// service worker 新版本就绪时同样提示；每小时主动检查一次更新。
if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.ready.then(registration => {
    registration.addEventListener('updatefound', () => {
      const installing = registration.installing
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller !== null) showUpdateBanner()
      })
    })
    setInterval(() => { void registration.update() }, 3_600_000)
  })
}

void checkBuildVersion()
setInterval(() => { void checkBuildVersion() }, 600_000)

createApp(App).use(createPinia()).use(router).mount('#app')

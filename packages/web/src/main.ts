import '@fontsource-variable/manrope'
import '@fontsource/ibm-plex-mono/500.css'
import '@xterm/xterm/css/xterm.css'
import 'vitepress/dist/client/theme-default/styles/base.css'
import 'vitepress/dist/client/theme-default/styles/components/vp-doc.css'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router/index.ts'
import './styles/main.css'

// PWA 更新提示：新版本就绪时给出可点击横幅；每小时主动检查一次更新。
if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.ready.then(registration => {
    const showBanner = (): void => {
      if (document.querySelector('.pwa-update-banner') !== null) return
      const banner = document.createElement('button')
      banner.className = 'pwa-update-banner'
      banner.type = 'button'
      banner.textContent = '新版本已就绪，点击刷新'
      banner.addEventListener('click', () => window.location.reload())
      document.body.appendChild(banner)
    }
    registration.addEventListener('updatefound', () => {
      const installing = registration.installing
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller !== null) showBanner()
      })
    })
    setInterval(() => { void registration.update() }, 3_600_000)
  })
}

createApp(App).use(createPinia()).use(router).mount('#app')

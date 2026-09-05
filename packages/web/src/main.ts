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

createApp(App).use(createPinia()).use(router).mount('#app')

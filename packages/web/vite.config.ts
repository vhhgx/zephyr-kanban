import { existsSync, readFileSync } from 'node:fs'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// 沿用文档中的离线演示，避免清空 dist 后预览链接回退到正式看板。
const gitPreview = new URL('../../docs/design/git-branches-preview.html', import.meta.url)
const previewName = 'git-branches-preview.html'

export default defineConfig({
  plugins: [
    vue(),
    {
      name: 'zephyr-git-preview',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url?.split('?')[0] !== '/' + previewName || !existsSync(gitPreview)) return next()
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(readFileSync(gitPreview))
        })
      },
      generateBundle() {
        if (existsSync(gitPreview))
          this.emitFile({ type: 'asset', fileName: previewName, source: readFileSync(gitPreview) })
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'zephyr-kanban',
        short_name: 'zephyr',
        description: 'Local-first AI development workflow board',
        theme_color: '#171a18',
        background_color: '#f1f2ee',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [{
          src: '/zephyr-icon.svg',
          sizes: 'any',
          type: 'image/svg+xml',
          purpose: 'any maskable',
        }],
      },
      workbox: {
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/ws\//, /^\/[\w-]+-preview\.html(?:\?|$)/],
        globIgnores: ['fonts/**', '*-preview.html'],
        runtimeCaching: [{
          urlPattern: ({ url }) => /^\/api\//.test(url.pathname),
          handler: 'NetworkOnly',
          method: 'GET',
        }, {
          urlPattern: ({ url }) => /^\/fonts\//.test(url.pathname),
          handler: 'CacheFirst',
          method: 'GET',
          options: { cacheName: 'zephyr-fonts' },
        }],
      },
    }),
  ],
  server: {
    host: process.env.ZEPHYR_DEV_HOST || '127.0.0.1',
    ...(process.env.ZEPHYR_ALLOWED_HOSTS
      ? { allowedHosts: process.env.ZEPHYR_ALLOWED_HOSTS.split(',').map(h => h.trim()).filter(Boolean) }
      : {}),
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:4178',
      '/ws': { target: 'ws://127.0.0.1:4178', ws: true },
    },
  },
})

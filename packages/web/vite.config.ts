import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    vue(),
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
        navigateFallbackDenylist: [/^\/api\//, /^\/ws\//],
        globIgnores: ['fonts/**'],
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

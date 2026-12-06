import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@zephyr-kanban/core/domain/git': fileURLToPath(new URL('../core/src/domain/git.ts', import.meta.url)),
      '@zephyr-kanban/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
  },
})

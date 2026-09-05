import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/bin.ts', 'src/server/create-server.ts'],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  platform: 'node',
  deps: {
    alwaysBundle: ['@zephyr-kanban/core'],
    neverBundle: ['argon2'],
  },
})

import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/bin.ts', 'src/server/create-server.ts'],
  format: ['esm'],
  // CLI is a runtime entry package; its public contract is the executable and HTTP API.
  // Avoid cross-workspace declaration bundling resolving core's source export incorrectly.
  dts: false,
  sourcemap: true,
  clean: true,
  platform: 'node',
  deps: {
    alwaysBundle: ['@zephyr-kanban/core', '@babel/parser'],
    neverBundle: ['argon2'],
  },
})

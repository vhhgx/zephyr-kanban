import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts', client: 'src/client.tsx' },
  format: ['esm'],
  dts: { eager: true },
  sourcemap: true,
  clean: true,
  outDir: 'lib',
  platform: 'neutral',
  deps: {
    neverBundle: [
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh-client-runtime',
      '@deepseek-ai/dsh-client-ui-renderer',
      '@deepseek-ai/dsh-client-ui-sidebar',
      '@deepseek-ai/dsh-client-ui-theme',
      '@deepseek-ai/dsh-host-webserver',
      'react',
      'react-dom',
    ],
  },
})

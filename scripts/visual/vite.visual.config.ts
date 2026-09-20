// Visual-regression vite config: the real web config with only the dev-server
// port and proxy targets swapped for the isolated API on 4278.
//
//   pnpm exec vite --config scripts/visual/vite.visual.config.ts
//
// `root` is pinned to packages/web so the config can be launched from the
// repository root (vite would otherwise resolve `root` from the cwd and never
// find index.html). Plugins stay exactly as configured for the product.
import { fileURLToPath } from 'node:url'
import { defineConfig, mergeConfig } from 'vite'
import baseConfig from '../../packages/web/vite.config.ts'

// VISUAL_WEB_ROOT lets the harness serve a frozen snapshot of the web package
// (see scripts/visual/snapshot.mjs) instead of the live working tree.
const webRoot = process.env.VISUAL_WEB_ROOT ?? fileURLToPath(new URL('../../packages/web', import.meta.url))

// 当 webRoot 被指向仓库之外的副本（例如用 git archive 导出的基线提交源码）时，
// 依赖与字体仍通过软链解析到本仓库的 node_modules，而它们落在 vite 的
// fs.allow 白名单之外——字体请求会 403 并静默回退到系统字体，导致整个对比
// 因字体度量不同而全部失真。显式把仓库根加入白名单。
const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url))

export default mergeConfig(baseConfig, defineConfig({
  root: webRoot,
  server: {
    port: Number(process.env.VISUAL_WEB_PORT ?? 5273),
    strictPort: true,
    fs: { allow: [webRoot, repositoryRoot] },
    proxy: {
      '/api': 'http://127.0.0.1:4278',
      '/ws': { target: 'ws://127.0.0.1:4278', ws: true },
    },
  },
}))

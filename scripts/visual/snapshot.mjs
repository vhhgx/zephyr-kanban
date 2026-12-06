#!/usr/bin/env node
// Freeze the web sources the visual vite server serves, so a baseline/after pair
// can be captured against one immutable revision even while the working tree is
// being edited by someone else.
//
//   node scripts/visual/snapshot.mjs                      # -> .visual/source-snapshot/packages/web
//   node scripts/visual/snapshot.mjs --out /tmp/whatever
//
// The snapshot mirrors the repository layout (`<out>/packages/web`) so every
// repo-relative path — notably `tsconfig.json` extending `../../tsconfig.base.json`
// — resolves exactly as it does in the real tree. `node_modules` is re-created as
// a directory of symlinks into the real packages/web/node_modules, so vite writes
// its own `node_modules/.vite` cache inside the snapshot instead of the live package.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { OUT_DIR, ROOT, WEB_ROOT } from './config.mjs'
import { sourceFingerprint } from './lib/source.mjs'

function parseArgs(argv) {
  const options = { out: join(OUT_DIR, 'source-snapshot') }
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--out') options.out = resolve(argv[++index])
    else if (argv[index] === '--help' || argv[index] === '-h') options.help = true
    else throw new Error(`Unknown argument: ${argv[index]}`)
  }
  return options
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write('Usage: node scripts/visual/snapshot.mjs [--out <dir>]\n')
    return
  }
  const sourceHash = sourceFingerprint(WEB_ROOT).hash
  const target = join(options.out, 'packages/web')
  rmSync(options.out, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  cpSync(WEB_ROOT, target, {
    recursive: true,
    dereference: false,
    filter: source => {
      const name = source.slice(WEB_ROOT.length).split('/').filter(Boolean)[0]
      return name !== 'node_modules' && name !== 'dist' && name !== '.vite'
    },
  })

  // packages/web/tsconfig.json extends ../../tsconfig.base.json; vite's transform
  // pipeline fails with TSCONFIG_ERROR for every module without it.
  const baseTsconfig = join(ROOT, 'tsconfig.base.json')
  if (!existsSync(baseTsconfig)) throw new Error(`${baseTsconfig} is missing`)
  copyFileSync(baseTsconfig, join(options.out, 'tsconfig.base.json'))

  // Mirror the real dependency tree with symlinks so module resolution and
  // `@zephyr-kanban/core` (a workspace symlink) keep working from the snapshot.
  const realModules = join(WEB_ROOT, 'node_modules')
  if (!existsSync(realModules)) throw new Error(`${realModules} is missing: install the workspace first`)
  const snapshotModules = join(target, 'node_modules')
  mkdirSync(snapshotModules, { recursive: true })
  for (const entry of readdirSync(realModules)) {
    if (entry === '.vite' || entry === '.cache') continue
    symlinkSync(join(realModules, entry), join(snapshotModules, entry))
  }

  const snapshotHash = sourceFingerprint(target).hash
  if (snapshotHash !== sourceHash) {
    process.stderr.write(`snapshot: fingerprint mismatch (${sourceHash} -> ${snapshotHash}); the source changed while copying\n`)
    process.exit(1)
  }
  process.stdout.write([
    `snapshot: ${WEB_ROOT} -> ${target}`,
    `snapshot: source fingerprint ${sourceHash} (frozen)`,
    '',
    'Run the visual server and the captures against the snapshot:',
    `  VISUAL_WEB_ROOT=${target} VISUAL_WEB_PORT=5274 pnpm exec vite --config scripts/visual/vite.visual.config.ts`,
    `  VISUAL_WEB_ROOT=${target} VISUAL_WEB_PORT=5274 node scripts/visual/capture.mjs --out a`,
    `  VISUAL_WEB_ROOT=${target} VISUAL_WEB_PORT=5274 node scripts/visual/capture.mjs --out b`,
    '  node scripts/visual/diff.mjs a b',
    '',
  ].join('\n'))
}

main()

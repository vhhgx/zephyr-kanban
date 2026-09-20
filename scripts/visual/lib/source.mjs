// Fingerprint of the sources the visual vite server serves.
//
// The harness runs against a dev server, so captures reflect whatever is on disk
// at that moment. Recording the fingerprint (once per capture and once per
// state) makes "both captures saw the same source" checkable — without it, an
// edit landing between two runs would be misread as a determinism failure.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { WEB_ROOT } from '../config.mjs'
const WATCHED_FILES = ['index.html', 'vite.config.ts', 'package.json']

function walk(dir, files) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, files)
    else if (entry.isFile()) files.push(path)
  }
}

export function sourceFingerprint(root = WEB_ROOT) {
  const files = []
  try { walk(join(root, 'src'), files) } catch { /* no src directory */ }
  for (const file of WATCHED_FILES) {
    const path = join(root, file)
    try { if (statSync(path).isFile()) files.push(path) } catch { /* absent */ }
  }
  files.sort()
  const hash = createHash('sha256')
  let newest = 0
  for (const file of files) {
    const stats = statSync(file)
    newest = Math.max(newest, stats.mtimeMs)
    hash.update(relative(root, file))
    hash.update('\0')
    hash.update(readFileSync(file))
    hash.update('\0')
  }
  return {
    root,
    hash: hash.digest('hex').slice(0, 16),
    files: files.length,
    newestMtime: new Date(newest).toISOString(),
  }
}

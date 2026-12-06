import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const allowed = new Set([
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-caption',
  '--dsw-alias-label-primary-inverted',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-brand-primary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-warn-primary',
  '--dsw-specific-sidebar-fill',
  '--dsw-specific-input-major',
])
const css = readFileSync(fileURLToPath(new URL('../src/plugin.css', import.meta.url)), 'utf8')
const used = [...css.matchAll(/var\((--dsw-[^) ,]+)/g)].map(match => match[1])
const invalid = used.filter(token => !allowed.has(token))
if (invalid.length > 0) throw new Error(`Unknown DSH theme token(s): ${[...new Set(invalid)].join(', ')}`)
process.stdout.write(`Validated ${new Set(used).size} official DSH theme tokens.\n`)

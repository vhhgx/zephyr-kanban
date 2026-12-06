// Reading the manifest written by seed.mjs.
import { readFileSync } from 'node:fs'
import { SEED_FILE } from '../config.mjs'

export function readSeedManifest({ required = true } = {}) {
  try {
    return JSON.parse(readFileSync(SEED_FILE, 'utf8'))
  } catch (cause) {
    if (!required) return null
    throw new Error(
      `Cannot read the seed manifest at ${SEED_FILE} (${cause.message}).\n` +
      'Run `node scripts/visual/seed.mjs` against a running isolated API before capturing.',
    )
  }
}

// Shared configuration for the visual regression harness.
//
// Everything here is deliberately self-contained: the harness never touches the
// running product instance on 4178/5173 and never touches the user database.
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** Isolated API port (product instance owns 4178). */
export const API_PORT = 4278
/** Isolated vite port (product instance owns 5173). */
export const VITE_PORT = 5273
export const API_ORIGIN = `http://127.0.0.1:${API_PORT}`
/** Port the captures talk to; override with VISUAL_WEB_PORT for a frozen snapshot. */
export const WEB_PORT = Number(process.env.VISUAL_WEB_PORT ?? VITE_PORT)
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`
/** Web package directory the visual vite server serves from. */
export const WEB_ROOT = process.env.VISUAL_WEB_ROOT ?? join(ROOT, 'packages/web')

/** All ephemeral state (git repo, database, seed manifest) lives under here. */
export const WORK_DIR = process.env.VISUAL_WORK_DIR ?? '/tmp/zephyr-visual'
export const DB_PATH = join(WORK_DIR, 'kanban.db')
export const REPO_DIR = join(WORK_DIR, 'repo')
export const SEED_FILE = join(WORK_DIR, 'seed.json')

/** Capture output root; gitignored. */
export const OUT_DIR = join(ROOT, '.visual')

export const CHROME = process.env.VISUAL_CHROME ?? '/usr/bin/google-chrome'

/** CDP port is picked dynamically, starting from this value. */
export const CDP_PORT_BASE = 9333

export const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 900, height: 900 },
  // 900 > 880，命不中 @media (max-width: 880px)；这一档补上真正的 880 断点态。
  { name: 'tablet-narrow', width: 860, height: 900 },
  { name: 'mobile', width: 620, height: 900 },
]

export const VIEWPORT_BY_NAME = Object.fromEntries(VIEWPORTS.map(v => [v.name, v]))

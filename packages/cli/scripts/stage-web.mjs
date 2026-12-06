import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = resolve(packageRoot, '../web/dist')
const target = resolve(packageRoot, 'dist/web')

if (!existsSync(source)) throw new Error(`Web build not found at ${source}`)
mkdirSync(target, { recursive: true })
cpSync(source, target, { recursive: true })

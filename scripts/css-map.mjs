#!/usr/bin/env node
// 类名归属地图：把 packages/web/src/styles/*.css 里的每个 class 映射到使用它的源文件。
// 判据：≥2 个使用者 → 共享层；1 个 → 组件层；0 个 → 疑似死规则。
// 用法：node scripts/css-map.mjs [--json <path>] [--css <file>]

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const WEB_SRC = join(ROOT, 'packages/web/src')

const args = process.argv.slice(2)
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null
const cssArg = args.includes('--css') ? args[args.indexOf('--css') + 1] : null

const cssFiles = cssArg === null
  ? readdirSync(join(WEB_SRC, 'styles')).filter(f => f.endsWith('.css')).map(f => join(WEB_SRC, 'styles', f))
  : [cssArg]

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(vue|ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

const sources = walk(WEB_SRC).map(file => ({
  file: relative(ROOT, file),
  text: readFileSync(file, 'utf8'),
}))

// 去掉 CSS 注释，再按规则块取选择器部分
function selectorsOf(css) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = []
  for (const chunk of stripped.split('}')) {
    const brace = chunk.indexOf('{')
    if (brace === -1) continue
    selectors.push(chunk.slice(0, brace))
  }
  return selectors.join(',')
}

const classUsers = new Map()
const classLayer = new Map()

for (const cssFile of cssFiles) {
  const css = readFileSync(cssFile, 'utf8')
  // 记录每个 class 首次出现的顶层上下文（@layer / 普通规则）
  const layers = new Map()
  let currentLayer = null
  for (const line of css.split('\n')) {
    const layerMatch = /^\s*@layer\s+([\w,\s]+?)\s*\{/.exec(line)
    if (layerMatch !== null) currentLayer = layerMatch[1].trim()
    else if (/^\s*\}\s*$/.test(line)) currentLayer = null
    for (const m of line.matchAll(/\.([a-zA-Z][\w-]*)/g)) {
      if (!layers.has(m[1])) layers.set(m[1], currentLayer)
    }
  }
  classLayer.set(relative(ROOT, cssFile), layers)

  const tokens = new Set()
  for (const m of selectorsOf(css).matchAll(/\.([a-zA-Z][\w-]*)/g)) tokens.add(m[1])

  for (const token of tokens) {
    const users = new Set()
    const pattern = new RegExp(`(^|[^\\w-])${token.replace(/[-]/g, '\\-')}([^\\w-]|$)`)
    for (const { file, text } of sources) {
      if (pattern.test(text)) users.add(file)
    }
    if (!classUsers.has(token)) classUsers.set(token, new Set())
    for (const u of users) classUsers.get(token).add(u)
  }
}

const groups = { shared: [], single: [], dead: [] }
for (const [token, users] of [...classUsers].sort()) {
  const arr = [...users].sort()
  if (arr.length === 0) groups.dead.push({ token, users: arr })
  else if (arr.length === 1) groups.single.push({ token, file: arr[0] })
  else groups.shared.push({ token, users: arr })
}

const pad = (s, n) => String(s).padEnd(n)

console.log(`# 类名归属地图\n`)
console.log(`CSS 文件：${cssFiles.map(f => relative(ROOT, f)).join(', ')}`)
console.log(`扫描源文件：${sources.length} 个（packages/web/src 下全部 .vue/.ts/.tsx）`)
console.log(`class 总数：${classUsers.size}｜共享 ${groups.shared.length}｜单一使用者 ${groups.single.length}｜无使用者 ${groups.dead.length}\n`)

console.log(`## 共享层（≥2 个使用者，进 base）\n`)
console.log(`| class | 使用者数 | 使用者 |`)
console.log(`| --- | ---: | --- |`)
for (const g of groups.shared.sort((a, b) => b.users.length - a.users.length)) {
  console.log(`| \`.${g.token}\` | ${g.users.length} | ${g.users.map(u => '`' + u.replace('packages/web/src/', '') + '`').join(', ')} |`)
}

console.log(`\n## 组件层（单一使用者，跟随组件）\n`)
const byFile = new Map()
for (const g of groups.single) {
  if (!byFile.has(g.file)) byFile.set(g.file, [])
  byFile.get(g.file).push(g.token)
}
for (const [file, tokens] of [...byFile].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`- \`${file.replace('packages/web/src/', '')}\`（${tokens.length}）：${tokens.map(t => '`.' + t + '`').join(' ')}`)
}

console.log(`\n## 疑似死规则（无任何使用者）\n`)
for (const g of groups.dead) console.log(`- \`.${g.token}\``)

if (jsonOut !== null) {
  writeFileSync(jsonOut, JSON.stringify({ groups, classCount: classUsers.size }, null, 2))
  console.log(`\nJSON 已写入 ${jsonOut}`)
}

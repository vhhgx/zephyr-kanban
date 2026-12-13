import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { crc32, inflateSync } from 'node:zlib'
import type { Card, KanbanCore, SystemModule } from '../index.js'
import { invariant } from '../domain/errors.js'
import {
  checkedFile,
  entries,
  label,
  load,
  moduleById,
  pretty,
  readText,
  relativeFile,
  replaceFiles,
  repoRoot,
  save,
} from './refactor-files.js'
import { belonging, inScope, list, getEpics } from './refactor-model.js'
import { digest } from './collaboration-config.js'

interface Role {
  role: string
  menus: string[]
  buttons: string[]
  requests: { endpoint: string; status: number }[]
}
interface Image {
  path: string
  width: number
  height: number
  hash: string
  rows: string[]
}
interface Evidence {
  id: string
  at: number
  file: string
  source: string
  roles: Role[]
  screenshots: Image[]
}
interface State {
  frozen: boolean
  baseline?: Evidence
  result?: ReturnType<typeof compare>
}

const key = (mod: SystemModule) => 'regression:' + mod.projectId + ':' + mod.id
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const rootFor = (mod: SystemModule, cwd: string) => (mod.subPath === '.' ? cwd : checkedFile(cwd, mod.subPath))

// 仅解析导出表中的字面量，不连接数据库，也不执行 SQL 或测试源码。
function sqlRows(text: string) {
  const roles = new Map<string, Role>()
  let count = 0
  for (const query of text
    .replace(/^\s*--.*$/gm, '')
    .split(';')
    .filter((s) => s.trim())) {
    const match = /^\s*INSERT\s+INTO\s+[\w.`"]+\s*\(([^()]+)\)\s*VALUES\s*([\s\S]*)$/i.exec(query)
    invariant(match, 'validation', 'SQL 仅支持指定列名的 INSERT INTO … VALUES 导出')
    const names = match[1]!.split(',').map((s) => s.trim().replace(/[`"]/g, '').toLowerCase())
    invariant(
      names.includes('role') && names.every((n) => ['role', 'menu', 'button', 'endpoint', 'status'].includes(n)),
      'validation',
      '请导出 role、menu、button、endpoint、status 列',
    )
    const token = /\s*(?:('(?:''|[^'])*'|NULL|\d+)|([(),]))\s*/iy
    const values = match[2]!
    let index = 0
    function next() {
      token.lastIndex = index
      const found = token.exec(values)
      invariant(found, 'validation', 'SQL 值必须为单引号文本、数字或 NULL')
      index = token.lastIndex
      return found[1] ?? found[2]!
    }
    while (index < values.length) {
      invariant(next() === '(' && ++count <= 5000, 'validation', '导出行格式无效或超过 5000 行')
      const row: Record<string, string> = {}
      for (const [i, name] of names.entries()) {
        if (i) invariant(next() === ',', 'validation', 'SQL 数据列数不符')
        const v = next()
        invariant(!['(', ')', ','].includes(v), 'validation', 'SQL 缺少列值')
        row[name] = v.toUpperCase() === 'NULL' ? '' : v.startsWith("'") ? v.slice(1, -1).replaceAll("''", "'") : v
      }
      invariant(next() === ')' && (index === values.length || next() === ','), 'validation', 'SQL 行结束符错误')
      const role = label(row.role)
      const item: Role = roles.get(role) ?? { role, menus: [], buttons: [], requests: [] }
      if (row.menu) item.menus.push(row.menu)
      if (row.button) item.buttons.push(row.button)
      if (row.endpoint || row.status) item.requests.push({ endpoint: label(row.endpoint), status: Number(row.status) })
      roles.set(role, item)
    }
  }
  return { roles: [...roles.values()] }
}

function parse(file: string, text: string): Record<string, unknown> {
  if (file.endsWith('.sql')) return sqlRows(text)
  const source = /\.[cm]?[jt]s$/.test(file)
    ? /^\s*export\s+const\s+regressionEvidence\s*=\s*([\s\S]+?)(?:\s+as\s+const)?\s*;?\s*$/.exec(text)?.[1]
    : text
  invariant(source, 'validation', '测试源必须只导出 JSON 常量 regressionEvidence')
  try {
    const result: unknown = JSON.parse(source)
    if (result && typeof result === 'object' && !Array.isArray(result)) return result as Record<string, unknown>
  } catch {
    /* 不在错误中回显可能含凭据的原文 */
  }
  throw new Error('报告必须是含 roles 的 JSON 对象')
}

// 对比 PNG 的解码像素，避免时间戳、压缩级别和逐行过滤策略影响结果。
// 仅保存每行摘要，系统资料和接口不会包含实际截图。
function screenshot(root: string, name: string): Image {
  const path = relativeFile(name)
  const file = checkedFile(root, path)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  invariant(
    path.endsWith('.png') && stat?.isFile() && stat.size <= 8_000_000,
    'validation',
    '请提供 8 MB 以内的 PNG 文件 ' + path,
  )
  const data = readFileSync(file)
  invariant(
    data.length >= 45 && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
    'validation',
    'PNG 签名无效',
  )
  const width = data.readUInt32BE(16),
    height = data.readUInt32BE(20),
    channels = data[25] === 2 ? 3 : 4
  invariant(
    width &&
      height &&
      height <= 8192 &&
      width * height <= 8_500_000 &&
      data[24] === 8 &&
      (data[25] === 2 || data[25] === 6) &&
      data[26] === 0 &&
      data[27] === 0 &&
      data[28] === 0,
    'validation',
    '仅支持非交错的 8 位 RGB 或 RGBA 截图',
  )
  const chunks: Buffer[] = []
  let ended = false
  for (let p = 8; p + 12 <= data.length;) {
    const length = data.readUInt32BE(p),
      end = p + 8 + length
    const type = data.toString('ascii', p + 4, p + 8)
    invariant(
      end + 4 <= data.length && crc32(data.subarray(p + 4, end)) === data.readUInt32BE(end),
      'validation',
      'PNG 数据校验失败',
    )
    if (p === 8) invariant(type === 'IHDR' && length === 13, 'validation', 'PNG 头无效')
    invariant(type !== 'acTL' && type !== 'tRNS', 'validation', '不支持动画或透明色索引截图')
    if (type === 'IDAT') chunks.push(data.subarray(p + 8, end))
    if (type === 'IEND') {
      ended = true
      break
    }
    p = end + 4
  }
  const stride = width * channels,
    size = (stride + 1) * height
  const raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: size })
  invariant(ended && raw.length === size, 'validation', '截图数据不完整')
  const rows: string[] = []
  const rgba = Buffer.alloc(width * 4, 255)
  for (let y = 0; y < height; y++) {
    const offset = y * (stride + 1)
    const filter = raw[offset]!
    invariant(filter <= 4, 'validation', 'PNG 行过滤器无效')
    for (let i = offset + 1; i <= offset + stride && filter; i++) {
      const left = i > offset + channels ? raw[i - channels]! : 0
      const above = y ? raw[i - stride - 1]! : 0
      const corner = y && i > offset + channels ? raw[i - stride - 1 - channels]! : 0
      const p = left + above - corner
      const a = Math.abs(p - left),
        b = Math.abs(p - above),
        c = Math.abs(p - corner)
      const paeth = a <= b && a <= c ? left : b <= c ? above : corner
      const predictor =
        filter === 1 ? left : filter === 2 ? above : filter === 3 ? Math.floor((left + above) / 2) : paeth
      raw[i] = (raw[i]! + predictor) & 255
    }
    const line = raw.subarray(offset + 1, offset + 1 + stride)
    if (channels === 4) rows.push(sha(line))
    else {
      for (let x = 0; x < width; x++) {
        rgba[x * 4] = line[x * 3]!
        rgba[x * 4 + 1] = line[x * 3 + 1]!
        rgba[x * 4 + 2] = line[x * 3 + 2]!
      }
      rows.push(sha(rgba))
    }
  }
  return { path, width, height, hash: digest(rows.join('')), rows }
}

function capture(root: string, input: unknown): Evidence {
  const file = relativeFile(input)
  invariant(/\.(?:json|sql|[cm]?[jt]s)$/.test(file), 'validation', '支持 JSON、SQL 或测试常量')
  const text = readText(root, file)
  invariant(text && text.length <= 1_000_000, 'validation', '报告不存在、为空或过大 ' + file)
  const raw = parse(file, text)
  const roles = entries(raw.roles, 30)
    .map((r): Role => {
      const requests = entries(r.requests ?? [], 500).map((request) => {
        const endpoint = label(request.endpoint, 300)
        invariant(
          typeof request.status === 'number' &&
            Number.isInteger(request.status) &&
            request.status >= 100 &&
            request.status <= 599,
          'validation',
          '请提供有效的 HTTP 状态码',
        )
        return { endpoint, status: request.status }
      })
      invariant(
        new Set(requests.map((r) => r.endpoint)).size === requests.length,
        'validation',
        '同一角色的接口用例编号重复',
      )
      return {
        role: label(r.role),
        menus: list(r.menus).sort(),
        buttons: list(r.buttons).sort(),
        requests: requests.sort((a, b) => a.endpoint.localeCompare(b.endpoint)),
      }
    })
    .sort((a, b) => a.role.localeCompare(b.role))
  invariant(
    roles.length >= 2 && new Set(roles.map((r) => r.role)).size === roles.length,
    'validation',
    '报告至少需要两个不同角色',
  )
  const paths = list(raw.screenshots ?? []).sort()
  invariant(paths.length <= 12, 'validation', '最多比较 12 张截图')
  return {
    id: randomUUID(),
    file,
    at: Date.now(),
    source: digest(text),
    roles,
    screenshots: paths.map((p) => screenshot(root, p)),
  }
}

function matrix(roles: Role[]) {
  const granted = new Set(
    roles.flatMap((r) => r.requests.filter((q) => q.status >= 200 && q.status < 300).map((q) => q.endpoint)),
  )
  return roles.some((r) => r.requests.some((q) => q.status === 403 && granted.has(q.endpoint)))
}
function compare(before: Evidence, after: Evidence) {
  const changes: string[] = []
  if (!matrix(after.roles)) changes.push('未通过同一接口授权成功与受限角色 403 检查')
  for (const name of new Set([...before.roles, ...after.roles].map((r) => r.role))) {
    const old = before.roles.find((r) => r.role === name),
      current = after.roles.find((r) => r.role === name)
    if (!old || !current) {
      changes.push(name + (old ? ' 角色缺失' : ' 新增角色'))
      continue
    }
    for (const key of ['menus', 'buttons'] as const) {
      const title = name + (key === 'menus' ? ' 菜单' : ' 按钮')
      for (const item of old[key]) if (!current[key].includes(item)) changes.push(title + '缺少 ' + item)
      for (const item of current[key]) if (!old[key].includes(item)) changes.push(title + '新增 ' + item)
    }
    for (const endpoint of new Set([...old.requests, ...current.requests].map((q) => q.endpoint))) {
      const status = (r: Role) => r.requests.find((q) => q.endpoint === endpoint)?.status ?? '缺失'
      if (status(old) !== status(current))
        changes.push(name + ' ' + endpoint + ' ' + status(old) + ' → ' + status(current))
    }
  }
  for (const path of new Set([...before.screenshots, ...after.screenshots].map((s) => s.path))) {
    const a = before.screenshots.find((s) => s.path === path),
      b = after.screenshots.find((s) => s.path === path)
    if (!a || !b) changes.push(path + (a ? ' 截图缺失' : ' 新增截图'))
    else if (a.height !== b.height || a.width !== b.width) changes.push(path + ' 尺寸变化')
    else if (a.hash !== b.hash)
      changes.push(
        path + ' 像素变化 ' + a.rows.filter((hash, i) => hash !== b.rows[i]).length + ' / ' + a.height + ' 行',
      )
  }
  const { screenshots, ...summary } = after
  return {
    baselineId: before.id,
    after: { ...summary, screenshots: screenshots.map(({ rows, ...item }) => item) },
    passed: changes.length === 0,
    changes,
  }
}
function record(core: KanbanCore, mod: SystemModule, s: State) {
  const dir = core.system.directory(mod.projectId)
  const entry = s.result ?? s.baseline!
  const id = s.result?.after.id ?? s.baseline!.id
  replaceFiles(dir, { ['regression/' + mod.id + '/' + id + '.json']: pretty(entry) })
  save(core, key(mod), s)
}
function state(core: KanbanCore, mod: SystemModule) {
  return load<State>(core, key(mod), { frozen: false })
}
export async function regressionAction(
  core: KanbanCore,
  projectId: string,
  action: string,
  input: Record<string, unknown>,
) {
  const mod = moduleById(core, projectId, input.moduleId)
  const s = state(core, mod)
  if (action === 'baseline') {
    invariant(!s.frozen && input.passed === true, 'conflict', '请确认旧版测试已通过且基线未冻结')
    const baseline = capture(rootFor(mod, repoRoot(mod)), input.file)
    invariant(matrix(baseline.roles), 'validation', '同一接口至少需要一个 2xx 和一个 403 角色用例')
    s.baseline = baseline
    delete s.result
    record(core, mod, s)
  } else if (action === 'compare') {
    invariant(s.baseline, 'conflict', '请先保存基线')
    s.result = compare(s.baseline, capture(rootFor(mod, repoRoot(mod)), input.file ?? s.baseline.file))
    record(core, mod, s)
  } else if (action === 'freeze') {
    invariant(s.baseline && s.baseline.id === input.baselineId, 'conflict', '基线已变化，请刷新确认')
    s.frozen = true
    save(core, key(mod), s)
  } else if (action === 'retire') {
    invariant(s.frozen && s.baseline && s.baseline.id === input.baselineId, 'conflict', '基线已变化，请刷新确认')
    const active = getEpics(core, projectId).some((e) => !e.finalized && e.targets.some((t) => t.moduleId === mod.id))
    invariant(!active, 'conflict', '关联的重构史诗尚未完成，不能停用基线')
    const reason = label(input.reason, 500)
    replaceFiles(core.system.directory(projectId), {
      ['regression/' + mod.id + '/' + randomUUID() + '.json']: pretty({
        retired: s.baseline.id,
        at: Date.now(),
        reason,
      }),
    })
    save(core, key(mod), { frozen: false })
    return { frozen: false, baseline: null, result: undefined }
  } else invariant(action === 'state', 'validation', '未知回归操作')
  return {
    ...s,
    baseline: s.baseline
      ? { ...s.baseline, screenshots: s.baseline.screenshots.map(({ rows, ...item }) => item) }
      : null,
  }
}

export function regressionGate(core: KanbanCore, card: Card, cwd: string): string | null {
  const epic = belonging(core, card)
  if (!epic?.batches.some((b) => b.kind !== 'safety' && b.tasks.includes(card.id))) return null
  try {
    for (const mod of inScope(core, card)) {
      const s = state(core, mod)
      if (!s.frozen) continue
      invariant(s.baseline, 'conflict', '冻结的回归基线缺失')
      s.result = compare(s.baseline, capture(rootFor(mod, cwd), s.baseline.file))
      // 原地执行时不要将本次生成的证据混入候选提交，卡片历史仍保留完整对比。
      if (cwd === repoRoot(mod)) save(core, key(mod), s)
      else record(core, mod, s)
      core.workflow.collaboration.store.record(card.id, 'regression', s.result)
      if (!s.result.passed) return '回归差异 ' + s.result.changes.slice(0, 8).join('，')
    }
  } catch (e) {
    const message = '回归报告无效 ' + (e instanceof Error ? e.message : String(e))
    core.workflow.collaboration.store.record(card.id, 'regression', { passed: false, changes: [message] })
    return message
  }
  return null
}

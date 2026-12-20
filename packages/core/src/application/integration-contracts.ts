import { existsSync, readdirSync, lstatSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { invariant } from '../domain/errors.js'
import type { SystemModule } from '../domain/system.js'
import { source, type Stack } from './integration-profiles.js'
import { digest } from './collaboration-config.js'

export const kinds = ['http', 'lib-dependency', 'rpc', 'message', 'gateway-route', 'mf-mount', 'database'] as const
export type Kind = (typeof kinds)[number]
export interface Edge {
  from: string
  to: string
  kind: Kind
  detail: string
  locations?: string[]
}
export interface Contract {
  moduleId: string
  revision: string
  version: string
  fields: Record<string, string>
  required: string[]
  hash: string
}
type Item = Record<string, unknown>
const object = (v: unknown): Item => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Item) : {})
const keys = (v: unknown) => Object.keys(object(v)).sort()
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
const array = (v: unknown): Item[] => (Array.isArray(v) ? v.map(object) : [])
export function json(root: string, file: string) {
  const data = source(root, file)
  try {
    return object(JSON.parse(data || '{}'))
  } catch {
    throw new Error('JSON 文件格式错误 ' + file)
  }
}
export function apiFile(root: string, profile?: Stack) {
  if (profile?.contract) return profile.contract
  return ['openapi.json', 'swagger.json', 'docs/openapi.json', 'contract.json'].find((x) => existsSync(join(root, x)))
}
function scan(root: string, dir = '', result: string[] = []) {
  if (!existsSync(root)) return result
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (
      entry.name.startsWith('.') ||
      ['dist', 'build', 'target', 'node_modules', 'vendor', 'coverage', 'out'].includes(entry.name)
    )
      continue
    const file = dir + entry.name
    if (entry.isDirectory()) scan(root, file + '/', result)
    else if (
      entry.isFile() &&
      /\.(?:[cm]?[jt]sx?|vue|proto|sql|json|ya?ml|go|java|kt|py|rs|cs|php)$/.test(file) &&
      !file.includes('lock.') &&
      lstatSync(join(root, file)).size < 1_000_000
    )
      result.push(file)
  }
  return result
}
export function operations(api: Item) {
  const result: { key: string; path: string; method: string; op: Item }[] = []
  for (const [path, item] of Object.entries(object(api.paths))) {
    for (const [verb, value] of Object.entries(object(item))) {
      if (!/^(?:get|put|post|delete|patch|options|head|trace)$/i.test(verb)) continue
      const method = verb.toUpperCase()
      const op = object(value)
      result.push({
        key: method + ' ' + path,
        path,
        method,
        op: { ...op, parameters: [...array(object(item).parameters), ...array(op.parameters)] },
      })
    }
  }
  return result
}
function deref(api: Item, v: unknown) {
  const s = object(v)
  const ref = s.$ref
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return s
  return ref
    .slice(2)
    .split('/')
    .reduce((current, key) => object(current[key]), api)
}
function responseSchema(api: Item, op: Item) {
  const responses = object(op.responses),
    response = deref(api, responses[Object.keys(responses).find((k) => /^2\d\d$/.test(k)) ?? 'default'])
  return object(object(response.content)['application/json']).schema ?? response.schema
}
export function client(api: Item) {
  let nodes = 0
  const mocks: Record<string, unknown> = Object.create(null)
  const rows = ['// 由 Zephyr 根据接口契约生成', 'export type Operations = {']
  function shape(value: unknown, depth = 0): [string, unknown] {
    invariant(++nodes <= 50000, 'validation', '请拆分过大的契约或减少递归引用')
    const s = deref(api, value)
    if (depth > 8) return ['unknown', null]
    const sample = s.example ?? s.default
    if (s.type === 'array') {
      const [type, mock] = shape(s.items, depth + 1)
      return ['Array<' + type + '>', sample ?? [mock]]
    }
    if (s.properties || s.type === 'object') {
      const props = object(s.properties),
        required = strings(s.required)
      const mock: Item = Object.create(null)
      const fields = keys(props).map((k) => {
        const [type, v] = shape(props[k], depth + 1)
        mock[k] = v
        return JSON.stringify(k) + (required.includes(k) ? '' : '?') + ':' + type
      })
      return ['{' + fields.join('; ') + '}', sample ?? mock]
    }
    if (Array.isArray(s.enum) && s.enum.length)
      return [s.enum.map((x) => JSON.stringify(x)).join(' | '), sample ?? s.enum[0]]
    if (s.type === 'integer' || s.type === 'number') return ['number', sample ?? 0]
    if (s.type === 'boolean') return ['boolean', sample ?? false]
    if (s.type === 'string') return ['string', sample ?? '']
    return ['unknown', sample ?? null]
  }
  for (const { key, op } of operations(api)) {
    const [type, mock] = shape(responseSchema(api, op))
    mocks[key] = mock
    rows.push('  ' + JSON.stringify(key) + ': ' + type)
  }
  rows.push(
    '}',
    'export async function request<K extends keyof Operations & string>(base:string, operation:K, params:Record<string,string>={}, init:RequestInit={}): Promise<Operations[K]> {',
    '  const i = operation.indexOf(" ")',
    '  const path = operation.slice(i+1).replace(/\\{([^}]+)\\}/g, (_,k:string)=>encodeURIComponent(params[k] ?? ""))',
    '  const res = await fetch(base + path, {...init, method: operation.slice(0,i)})',
    '  if (!res.ok) throw new Error(String(res.status))',
    '  return res.status===204 ? undefined as Operations[K] : await res.json() as Operations[K]',
    '}',
  )
  return { client: rows.join('\n'), mocks }
}
export function extract(m: SystemModule, root: string, revision: string, p?: Stack): Contract {
  const fields: Record<string, string> = Object.create(null)
  const required = new Set<string>()
  const pkg = json(root, 'package.json'),
    version = String(pkg.version ?? '')
  const api = apiFile(root, p)
  function shape(key: string, value: unknown) {
    const schema = object(value)
    fields[key] = JSON.stringify([schema.type ?? '', schema.$ref ?? '', schema.format ?? '', schema.enum ?? null])
    if (schema.items) shape(key + '[]', schema.items)
    const props = object(schema.properties)
    for (const k of keys(props)) {
      const path = key + '.' + k
      if (strings(schema.required).includes(k)) required.add(path)
      shape(path, props[k])
    }
    for (const op of ['oneOf', 'anyOf', 'allOf']) array(schema[op]).forEach((s, i) => shape(key + '.' + op + i, s))
  }
  if (api) {
    invariant(existsSync(join(root, api)), 'validation', '缺少契约文件 ' + api)
    const spec = json(root, api)
    for (const { key, op } of operations(spec)) {
      fields[key] = 'operation'
      for (const v of array(op.parameters)) {
        const param = deref(spec, v)
        const id = key + ' ' + String(param.in) + ':' + String(param.name)
        shape(id, param.schema ?? param)
        if (param.required === true) required.add(id)
      }
      if (op.requestBody) {
        const body = deref(spec, op.requestBody)
        if (body.required === true) required.add(key + ' body')
        shape(key + ' body', object(object(body.content)['application/json']).schema)
      }
      shape(key + ' response', responseSchema(spec, op))
    }
    for (const [k, value] of Object.entries({
      ...object(spec.definitions),
      ...object(object(spec.components).schemas),
    }))
      shape('schema ' + k, value)
    if (!spec.paths && !spec.definitions && !spec.components)
      for (const k of keys(spec)) fields['contract ' + k] = JSON.stringify(spec[k])
  }
  if (m.role === 'shared-lib' || m.role === 'mf-remote') {
    for (const [k, v] of Object.entries(object(pkg.exports))) fields['export ' + k] = JSON.stringify(v)
  }
  if (['shared-lib', 'mf-remote', 'backend', 'service', 'gateway', 'fullstack', 'bff'].includes(m.role)) {
    for (const file of scan(root)) {
      if (
        !/\.(proto|sql)$/.test(file) &&
        !(['shared-lib', 'mf-remote'].includes(m.role) && /\.(tsx?|jsx?|vue)$/.test(file))
      )
        continue
      const content = source(root, file)
      if (file.endsWith('.proto'))
        for (const x of content.matchAll(/\brpc\s+(\w+)\s*(\([^)]*\)\s*returns\s*\([^)]*\))/g))
          fields['rpc ' + x[1]] = x[2]!
      else if (file.endsWith('.sql')) {
        for (const x of content.matchAll(/\bCREATE TABLE\s+(?:IF NOT EXISTS\s+)?([\w.]+)\s*\(([^;]+?)\);/gi))
          for (const col of x[2]!.split(',')) {
            const [name, type] = col.trim().split(/\s+/)
            if (type) fields['table ' + x[1] + '.' + name] = type
          }
      } else {
        for (const x of content.matchAll(
          /^\s*export\s+(?:declare\s+)?(?:async\s+)?(?:class|type|interface|function|const|let|enum)\s+([\w$]+)([^\n{;]*)/gm,
        ))
          fields['symbol ' + x[1]] = x[2]!.trim().split('=')[0]!
        for (const x of content.matchAll(/define(Props|Emits|Slots)<\{([\s\S]*?)\}>/g))
          fields[file + ' ' + x[1]] = x[2]!.trim()
      }
    }
  }
  const hash = digest(JSON.stringify([fields, [...required].sort()]))
  return { moduleId: m.id, revision, version, fields, required: [...required], hash }
}
export function diff(before: Contract | undefined, after: Contract) {
  const added = keys(after.fields).filter((k) => !Object.hasOwn(before?.fields ?? {}, k))
  const removed = keys(before?.fields).filter((k) => !Object.hasOwn(after.fields, k))
  const changed = keys(before?.fields).filter(
    (k) => Object.hasOwn(after.fields, k) && before?.fields[k] !== after.fields[k],
  )
  const required = after.required.filter(
    (k) =>
      !before?.required.includes(k) &&
      keys(before?.fields).some((old) => k === old || k.startsWith(old + '.') || k.startsWith(old + ' ')),
  )
  return { added, removed, changed, required, breaking: [...new Set([...removed, ...changed, ...required])] }
}
export function validateEdges(modules: SystemModule[], edges: Edge[]) {
  const ids = new Set(modules.map((m) => m.id))
  invariant(
    Array.isArray(edges) &&
      edges.length <= 5000 &&
      edges.every(
        (e) =>
          !!e &&
          ids.has(e.from) &&
          ids.has(e.to) &&
          e.from !== e.to &&
          kinds.includes(e.kind) &&
          typeof e.detail === 'string' &&
          e.detail.length <= 500 &&
          (!e.locations ||
            (Array.isArray(e.locations) &&
              e.locations.length <= 200 &&
              e.locations.every((s) => typeof s === 'string' && s.length <= 600))),
      ),
    'validation',
    '模块依赖不合法',
  )
  return edges
}
export function discover(modules: SystemModule[], profiles: Record<string, Stack>) {
  const specs = modules.map((m) => {
    const pkg = json(m.path, 'package.json')
    const file = apiFile(m.path, profiles[m.id])
    const paths = file ? keys(json(m.path, file).paths) : []
    const nested = modules
      .filter((n) => n.repoId === m.repoId && n.id !== m.id)
      .map((n) => relative(m.path, n.path).split(sep).join('/') + '/')
      .filter((x) => !x.startsWith('../'))
    const files = scan(m.path).filter((path) => path !== file && !nested.some((n) => path.startsWith(n)))
    const names = new Set([m.name, String(pkg.name ?? '')].filter(Boolean))
    const rpc: string[] = [],
      db: string[] = [],
      topics: string[] = []
    for (const f of files) {
      if (!/\.(?:proto|sql|java|kt|ts|js|go)$/.test(f)) continue
      const v = source(m.path, f)
      for (const match of v.matchAll(/\bservice\s+(\w+)\s*\{/g)) rpc.push(match[1]!)
      for (const match of v.matchAll(/\bcreate table\s+(?:if not exists\s+)?([\w.]+)/gi)) db.push(match[1]!)
      for (const match of v.matchAll(/(?:KafkaListener|subscribe)\s*\(\s*(?:topics\s*=\s*)?["']([^"']+)/g))
        topics.push(match[1]!)
    }
    return {
      m,
      names,
      paths,
      files,
      rpc,
      db,
      topics,
      dependencies: { ...object(pkg.dependencies), ...object(pkg.devDependencies), ...object(pkg.peerDependencies) },
    }
  })
  const edges: Edge[] = []
  for (const caller of specs) {
    const providers = specs.filter((x) => x !== caller)
    const seen = new Map<string, Edge>()
    const add = (to: string, kind: Kind, detail: string, location = detail) => {
      const key = to + ':' + kind
      let edge = seen.get(key)
      if (!edge) {
        edge = { from: caller.m.id, to, kind, detail: detail.slice(0, 500), locations: [] }
        edges.push(edge)
        seen.set(key, edge)
      }
      if (edge.locations!.length < 200 && !edge.locations!.includes(location))
        edge.locations!.push(location.slice(0, 600))
    }
    for (const target of providers)
      if ([...target.names].some((k) => Object.hasOwn(caller.dependencies, k)))
        add(target.m.id, 'lib-dependency', 'package.json')
    for (const file of caller.files) {
      if (file.endsWith('.sql')) continue
      const text = source(caller.m.path, file)
      for (const target of providers) {
        const names = [...target.names]
        for (const path of target.paths) {
          const prefix = path.split('{')[0]!
          if (prefix.length <= 1 || !text.includes(prefix)) continue
          text.split('\n').forEach((line, index) => {
            if (line.includes(prefix))
              add(target.m.id, 'http', file + ' ' + path, file + ':' + (index + 1) + ' ' + path)
          })
        }
        const match = (candidates: string[]) => candidates.find((x) => text.includes(x))
        const locate = (kind: Kind, symbol: string | undefined) => {
          if (!symbol) return
          const line = text.slice(0, text.indexOf(symbol)).split('\n').length
          add(target.m.id, kind, file, file + ':' + line + ' ' + symbol)
        }
        if (
          target.rpc.some((x) => text.includes(x)) ||
          (/FeignClient|grpc/i.test(text) && names.some((x) => text.includes(x)))
        )
          locate('rpc', match(target.rpc) ?? match(names))
        locate('message', match(target.topics))
        locate('database', match(target.db))
        if (target.m.role === 'shared-lib')
          locate('lib-dependency', match(names.filter((k) => Object.hasOwn(caller.dependencies, k))))
        if (names.some((x) => text.includes(x))) {
          if (caller.m.role === 'gateway') locate('gateway-route', match(names))
          if (caller.m.role === 'mf-host' && target.m.role === 'mf-remote') locate('mf-mount', match(names))
        }
      }
    }
  }
  return edges
}
/** Project dependencies normally point from the caller to the provider.
 * A message edge already points from its producer to the consumer. */
export function impactGraph(edges: readonly Edge[], seeds: readonly string[]) {
  const outgoing = new Map<string, Edge[]>()
  for (const edge of edges) {
    const step = edge.kind === 'message' ? edge : { ...edge, from: edge.to, to: edge.from }
    const links = outgoing.get(step.from) ?? []
    links.push(step)
    outgoing.set(step.from, links)
  }
  const groups = new Map(seeds.map(id => [id, { depth: 0, locations: [] as string[] }]))
  for (const [id, parent] of groups) {
    for (const step of outgoing.get(id) ?? []) {
      const item = groups.get(step.to) ?? { depth: parent.depth + 1, locations: [] }
      if (item.depth !== parent.depth + 1) continue
      item.locations.push(...(step.locations?.length ? step.locations : [step.detail]).filter(Boolean))
      groups.set(step.to, item)
    }
  }
  return groups
}
export function downstream(edges: readonly Edge[], seeds: readonly string[]) {
  return [...impactGraph(edges, seeds).keys()]
}
export function schedule(edges: Edge[], seeds: readonly string[]) {
  // Message delivery flows from a producer to the consumer. Deploy the consumer
  // before publishing new messages, like other provider prerequisites.
  const ids = new Set(seeds)
  const order: string[] = []
  while (ids.size) {
    const next = [...ids].filter((id) => !edges.some((e) => e.from === id && ids.has(e.to)))
    invariant(next.length, 'conflict', '模块依赖成环，请调整拓扑或改用远程联调')
    for (const id of next) {
      ids.delete(id)
      order.push(id)
    }
  }
  return order
}

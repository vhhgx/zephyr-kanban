import { posix } from 'node:path'
import type { SystemModule } from '../domain/system.js'
import { digest } from './collaboration-config.js'
import { repoRoot, sources } from './refactor-files.js'
import { matchesAny } from './path-scope.js'

export interface Point {
  id: string
  menu: string
  page: string
  action: string
  permission: string
  endpoint: string
  moduleId: string
  tests: string[]
  manual: string
  shared: boolean
}
export function permissionMap(root: string, scope: readonly string[]) {
  const result: Record<string, string[]> = Object.create(null)
  for (const [name, source] of sources(root)) {
    if (!matchesAny(name, scope)) continue
    const codes = permissions(source)
    if (codes.length) result[name] = codes
  }
  return result
}
function permissions(source: string) {
  return [
    ...new Set(
      Array.from(
        source.matchAll(
          /(?:v-(?:permission|hasPermi)\s*=\s*["']([^"'\n]+)["']|v-(?:permission|hasPermi)\s*=\s*"([^"\n]+)"|@(?:PreAuthorize|Secured|RequiresPermissions|RolesAllowed)\s*\(([^)\n]+)\))/gi,
        ),
        (m) => (m[1] ?? m[2] ?? m[3]!).trim(),
      ),
    ),
  ].sort()
}
function cycleCount(graph: Map<string, string[]>) {
  const seen = new Set<string>(),
    active = new Set<string>()
  const cycles: string[] = []
  function walk(current: string) {
    if (active.has(current)) {
      cycles.push(current)
      return
    }
    if (seen.has(current)) return
    seen.add(current)
    active.add(current)
    for (const target of graph.get(current) ?? []) walk(target)
    active.delete(current)
  }
  for (const node of graph.keys()) walk(node)
  return cycles
}
export function diagnose(mod: SystemModule, scope: readonly string[], legacy: string, root = repoRoot(mod)) {
  const graph = new Map<string, string[]>()
  const duplicate = new Map<string, Set<string>>()
  const hotspots: { name: string; lines: number; branches: number }[] = []
  const library: { name: string; file: string; signature: string }[] = []
  const inventory: Point[] = []
  const missing: string[] = []
  let references = 0
  for (const [name, data] of sources(root)) {
    if (!matchesAny(name, scope) || /(^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec)\./.test(name)) continue
    if (legacy) references += data.split(legacy).length - 1
    const symbols = Array.from(
      data.matchAll(/(?:\bfrom\s+|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"](\.[^'"]+)['"]/g),
      (m) => posix.join(posix.dirname(name), m[1]!),
    )
    graph.set(name, symbols)
    const lines = data.split('\n')
    const branches = Array.from(data.matchAll(/\b(?:if|case|while|for|catch)\b|&&|\|\|/g)).length
    hotspots.push({ name, lines: lines.length, branches })
    const normalized = lines
      .map((s) => s.trim().replace(/\s+/g, ' '))
      .filter((s) => s.length > 6 && !/^(?:\/\/|\/\*|\*|import )/.test(s))
    for (let i = 0; i + 5 <= normalized.length; i++) {
      const block = normalized.slice(i, i + 5).join('\n')
      if (block.length < 120) continue
      const k = digest(block)
      if (!duplicate.has(k)) duplicate.set(k, new Set())
      duplicate.get(k)!.add(name)
    }
    if (/(?:^|\/)(?:utils|common|components|shared|lib)\//.test(name)) {
      for (const match of data.matchAll(
        /^\s*export (?:default )?(?:async )?(?:function|const|class|interface|type)\s+(\w+).*/gm,
      )) {
        library.push({ name: match[1]!, file: name, signature: match[0].trim().split('{')[0]!.slice(0, 200) })
      }
    }
    const codes = permissions(data)
    const routes = Array.from(
      data.matchAll(
        /(?:\bpath\s*:\s*|@(?:Get|Post|Delete|Put|Request)Mapping\(\s*|(?:request|axios|router|app)\.(?:get|post|put|delete|patch)\(\s*)["'\x60]([^"'\x60\n]+)["'\x60]/g,
      ),
      (m) => m[0],
    )
    const actions = [
      ...new Set(
        Array.from(
          data.matchAll(
            /(?:新建|编辑|删除|导入|导出|审批|查询|保存|新增)|@(?:Scheduled|RabbitListener|KafkaListener)|\b(?:Dialog|Drawer|Modal)\b/g,
          ),
          (m) => m[0],
        ),
      ),
    ]
    if (/hidden\s*:\s*true|@Scheduled|\b(?:callback|webhook|Dialog|Drawer)\b/i.test(data)) missing.push(name)
    if (!actions.length && !routes.length && !codes.length) continue
    for (const action of actions.length ? actions : ['页面或接口']) {
      inventory.push({
        id: 'BP-' + digest(mod.id + '\0' + name + '\0' + action).slice(0, 10),
        menu: posix.dirname(name),
        page: name,
        action,
        moduleId: mod.id,
        permission: codes.join(', '),
        endpoint: routes.slice(0, 8).join(', ').slice(0, 1000),
        tests: [],
        manual: '',
        shared: /\b(?:Dialog|Drawer|Modal)\b/.test(action) && /(?:^|\/)(?:common|shared|components)\//.test(name),
      })
    }
  }
  for (const [file, imports] of graph)
    graph.set(
      file,
      imports.map(
        (target) =>
          ['', '.ts', '.tsx', '.js', '.vue', '/index.ts', '/index.js']
            .map((s) => target + s)
            .find((f) => graph.has(f)) ?? target,
      ),
    )
  const cycles = cycleCount(graph)
  const large = hotspots.filter((f) => f.lines > 1000)
  const duplicates = [
    ...new Set([...duplicate.values()].filter((s) => s.size >= 3).map((s) => JSON.stringify([...s]))),
  ].map((s) => JSON.parse(s) as string[])
  return {
    moduleId: mod.id,
    scope,
    metrics: { references, cycles: cycles.length, large: large.length, duplicates: duplicates.length },
    graph: Object.fromEntries(graph),
    cycles,
    large,
    duplicates,
    hotspots: hotspots.sort((a, b) => b.branches - a.branches).slice(0, 20),
    library,
    inventory,
    missing,
  }
}

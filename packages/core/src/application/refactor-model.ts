import { inventoryMapping } from '../domain/system.js'
import { cardProjectId } from '../domain/card.js'
import type { Card, KanbanCore } from '../index.js'
import { invariant } from '../domain/errors.js'
import { entries, integer, label, load, moduleById, relativeFile, save, type Input } from './refactor-files.js'
import { matchesAny } from './path-scope.js'
import type { Point } from './refactor-diagnosis.js'

export interface Target {
  moduleId: string
  scope: string[]
  lock: 'freeze' | 'warn' | 'none'
  legacy: string
  maxCycles: number | null
  maxLarge: number | null
}
export interface Batch {
  feature: string
  tasks: string[]
  menu: string
  kind: 'safety' | 'common' | 'sample' | 'migration' | 'cleanup'
  points: string[]
}
export interface Problem {
  key: string
  cardId: string
  source: string
  tests: string[]
  disposition: string
}
export interface Baseline {
  files: Record<string, string>
  permissions: Record<string, string[]>
  evidence: string[]
}
export interface Epic {
  id: string
  design: string
  revision: string
  mode: 'expand' | 'branch' | 'strangler'
  targets: Target[]
  inventory: Point[]
  roles: string[]
  accepted: boolean
  taskAcceptance: boolean
  sampleApproved: boolean
  coverage: number
  limit: number
  frozen: Record<string, Baseline>
  batches: Batch[]
  locks: string[]
  merged: string[]
  problems: Problem[]
  history: {
    at: number
    moduleId: string
    references: number
    cycles: number
    large: number
    duplicates: number
    coverage: number
    violations: number
  }[]
  differences: {
    moduleId: string
    files: string[]
    reason: string
    switches: number
    decision: string
    kind: 'parameter' | 'bug' | 'decision'
  }[]
  finalized: boolean
}
export interface Defaults {
  coverage: number
  taskAcceptance: boolean
  limit: number
}
export function preferences(core: KanbanCore, projectId: string) {
  return load<Defaults>(core, 'refactor.defaults:' + projectId, { coverage: 100, taskAcceptance: false, limit: 10 })
}
export function getEpics(core: KanbanCore, project: string) {
  return load<Epic[]>(core, 'refactor.v1:' + project, [])
}
export function persist(core: KanbanCore, project: string, epic: Epic) {
  save(core, 'refactor.v1:' + project, [epic, ...getEpics(core, project).filter((e) => e.id !== epic.id)])
}
export function belonging(core: KanbanCore, card: Card, epics = card.projectId && card.mode !== 'work' ? getEpics(core, card.projectId) : []) {
  let current: Card | null = card
  for (let depth = 0; current && depth < 4; depth++) {
    const id: string = current.id
    const epic = epics.find((e) => e.id === id || e.batches.some((b) => b.feature === id || b.tasks.includes(id)))
    if (epic) return epic
    if (!['feature', 'task'].includes(current.type)) break
    const ancestor: string | null = current.parentCardId ?? current.sourceCardId
    current = ancestor ? core.repository.getCard(ancestor) : null
  }
  return undefined
}
export function inScope(core: KanbanCore, card: Card) {
  const modules = core.system.modules(cardProjectId(card))
  const ids = card.repoScope
  return ids?.length ? ids.map((id) => moduleById(core, cardProjectId(card), id)) : modules.slice(0, 1)
}
export function coverage(points: Point[]) {
  return inventoryMapping(points).percent
}
export function list(value: unknown) {
  invariant(Array.isArray(value) && value.length <= 500, 'validation', '请提供有效列表')
  return [...new Set(value.map((x) => label(x, 1024)))]
}
export function targets(core: KanbanCore, project: string, input: Input) {
  const values = entries(input.targets, 100).map((entry): Target => {
    const mod = moduleById(core, project, entry.moduleId)
    const scope = list(entry.scope).map(relativeFile)
    invariant(
      scope.length &&
        scope.every((s) => !mod.subPath || mod.subPath === '.' || s === mod.subPath || s.startsWith(mod.subPath + '/')),
      'validation',
      '范围必须限定在目标模块内',
    )
    invariant(['freeze', 'warn', 'none'].includes(String(entry.lock)), 'validation', '请选择锁级别')
    return {
      moduleId: mod.id,
      scope,
      lock: entry.lock as Target['lock'],
      legacy: entry.legacy ? label(entry.legacy) : '',
      maxCycles: entry.maxCycles == null ? null : integer(entry.maxCycles, 99999),
      maxLarge: entry.maxLarge == null ? null : integer(entry.maxLarge, 99999),
    }
  })
  invariant(
    values.length && new Set(values.map((t) => t.moduleId)).size === values.length,
    'validation',
    '请至少选一个模块且模块不能重复',
  )
  return values
}
export function inventory(value: unknown, scope: Target[]) {
  const items = entries(value, 2000).map((p): Point => {
    const moduleId = label(p.moduleId)
    const target = scope.find((t) => t.moduleId === moduleId)
    const page = relativeFile(p.page)
    invariant(target && matchesAny(page, target.scope), 'validation', '业务点文件超出重构范围 ' + page)
    return {
      id: label(p.id, 80),
      menu: label(p.menu, 120),
      page,
      moduleId,
      action: label(p.action, 500),
      permission: p.permission ? label(p.permission, 2000) : '',
      endpoint: p.endpoint ? label(p.endpoint, 1000) : '',
      tests: list(p.tests ?? []).map(relativeFile),
      manual: p.manual ? label(p.manual, 1000) : '',
      shared: p.shared === true,
    }
  })
  invariant(
    items.length &&
      new Set(items.map((i) => i.id)).size === items.length &&
      scope.every((t) => items.some((p) => p.moduleId === t.moduleId)),
    'validation',
    '每个模块至少一个业务点，编号不可重复',
  )
  return items
}

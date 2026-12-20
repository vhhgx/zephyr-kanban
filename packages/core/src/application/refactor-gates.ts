import { cardProjectId } from '../domain/card.js'
import type { Card, KanbanCore } from '../index.js'
import type { SystemModule } from '../domain/system.js'
import { invariant } from '../domain/errors.js'
import { digest } from './collaboration-config.js'
import { approvedProfile } from './integration.js'
import { command } from './verification.js'
import { matchesAny, scopesOverlap } from './path-scope.js'
import { conventionGate, conventionPrompt } from './conventions.js'
import { wrapUntrustedData } from './knowledge-service.js'
import { checkedFile, load, moduleById, pretty, readText, repoRoot } from './refactor-files.js'
import { belonging, coverage, getEpics, inScope, persist, type Epic, type Target } from './refactor-model.js'
import { diagnose, permissionMap } from './refactor-diagnosis.js'

export async function checkModule(core: KanbanCore, mod: SystemModule, cwd: string, level: 'L1' | 'L2') {
  const path = mod.subPath === '.' ? cwd : checkedFile(cwd, mod.subPath)
  const commands = approvedProfile(core, mod, path)?.verify[level]
  invariant(commands?.length, 'conflict', mod.name + ' 需要先试运行并采用含 ' + level + ' 命令的技术栈档案')
  const evidence: string[] = []
  for (const [program, ...args] of commands) {
    const result = await command(path, program!, args, 300, AbortSignal.timeout(310000))
    invariant(result.exitCode === 0, 'conflict', result.command + ' 验证未通过 ' + result.fragment)
    evidence.push(result.command + ' ✓ ' + result.duration + ' ms')
  }
  return evidence
}
export function fileHashes(root: string, paths: string[]) {
  return Object.fromEntries(
    [...new Set(paths)].map((path) => {
      const data = readText(root, path)
      invariant(data && data.trim(), 'conflict', '冻结文件缺失或为空 ' + path)
      return [path, digest(data)]
    }),
  )
}
function frozenCheck(epic: Epic, target: Target, cwd: string, files: readonly string[]) {
  const snapshot = epic.frozen[target.moduleId]
  if (!snapshot) return '请先确认业务点映射率并冻结测试'
  for (const [path, hash] of Object.entries(snapshot.files)) {
    if (files.includes(path) || digest(readText(cwd, path) ?? '') !== hash) return '冻结测试不得修改或删除 ' + path
  }
  if (JSON.stringify(permissionMap(cwd, target.scope)) !== JSON.stringify(snapshot.permissions))
    return '页面或接口权限与基线不一致'
  return null
}
function finished(core: KanbanCore, id: string) {
  const card = core.repository.getCard(id)
  return card && ['release', 'done'].includes(card.columnKey)
}
export function progress(core: KanbanCore, epic: Epic, mod: SystemModule, root = repoRoot(mod)) {
  const t = epic.targets.find((v) => v.moduleId === mod.id)!
  const { metrics } = diagnose(mod, t.scope, t.legacy, root)
  const violations = load<{ baseline: Record<string, number> } | null>(core, 'conventions:v1:' + mod.repoId, null)
  return {
    ...metrics,
    moduleId: mod.id,
    at: Date.now(),
    violations: Object.values(violations?.baseline ?? {}).reduce((a, b) => a + b, 0),
    coverage: coverage(epic.inventory),
  }
}
function acceptanceCheck(core: KanbanCore, epic: Epic, card: Card) {
  if (!epic.accepted) return '尚未批准重构目标和业务清单'
  const batch = epic.batches.find((b) => b.feature === card.id)
  if (batch?.kind === 'safety' && !Object.keys(epic.frozen).length) return '先确认业务点映射并冻结特征测试'
  if (batch && batch.tasks.some((id) => !epic.merged.includes(id))) return '请先完成全部迁移任务并合并'
  if (card.id !== epic.id) return null
  if (epic.batches.some((b) => !finished(core, b.feature))) return '请完成全部业务域验收'
  if (epic.problems.some((p) => !p.disposition && !finished(core, p.cardId))) return '请为重构发现分配处理方式'
  for (const target of epic.targets) {
    const mod = moduleById(core, cardProjectId(card), target.moduleId)
    const current = progress(core, epic, mod)
    if (
      current.references ||
      (target.maxCycles !== null && current.cycles > target.maxCycles) ||
      (target.maxLarge !== null && current.large > target.maxLarge)
    )
      return '结构完成指标尚未达标 ' + mod.name
    const frozen = frozenCheck(epic, target, repoRoot(mod), [])
    if (frozen) return frozen
  }
  return null
}
function lockWarning(core: KanbanCore, card: Card, files: readonly string[], level: 'warn' | 'freeze') {
  const modules = inScope(core, card)
  for (const epic of getEpics(core, cardProjectId(card))) {
    for (const id of epic.locks) {
      if (id === card.id) continue
      const holder = core.repository.getCard(id)
      if (
        !holder ||
        holder.archivedAt ||
        holder.columnKey === 'done' ||
        core.workflow.collaboration.store.state(holder.id)?.phase === 'cancelled'
      )
        continue
      const other = inScope(core, holder)
      for (const mod of other) {
        if (!modules.some((m) => m.repoId === mod.repoId)) continue
        const target = epic.targets.find((t) => t.moduleId === mod.id)
        if (target?.lock !== level) continue
        // 同一批准方案内的批次可在不同文件上并行。
        const shared = epic.batches.some((b) => b.tasks.includes(card.id))
        const locked = shared ? taskPaths(core, epic, holder) : target.scope
        if (!files.length || scopesOverlap(locked, files))
          return '被重构 #' + core.repository.getCard(epic.id)?.cardNumber + ' 锁定，持有卡 #' + holder.cardNumber
      }
    }
  }
  return null
}
function taskPaths(core: KanbanCore, epic: Epic | undefined, card: Card) {
  const store = core.workflow.collaboration.store
  const batch = epic?.batches.find((b) => b.tasks.includes(card.id))
  const targets = store.latest<string[]>(card.id, 'targets')
  if (targets?.length) return targets
  if (!batch) return store.state(card.id)?.plan?.steps.flatMap((s) => s.scope) ?? []
  return epic!.inventory
    .filter((p) => batch.points.includes(p.id) && card.repoScope?.includes(p.moduleId))
    .map((p) => p.page)
}
export function refactorGate(
  core: KanbanCore,
  card: Card,
  phase: 'schedule' | 'verify' | 'merged' | 'accept',
  cwd?: string,
  files?: readonly string[],
): string | null {
  const all = getEpics(core, cardProjectId(card))
  const epic = belonging(core, card, all)
  const batch = epic?.batches.find((b) => b.tasks.includes(card.id))
  if (phase === 'accept')
    return epic ? acceptanceCheck(core, epic, card) : card.type === 'refactor' ? '请先在重构面板审批目标设计' : null
  const paths = files ?? taskPaths(core, epic, card)
  if (phase !== 'merged' && all.some((e) => e.locks.length)) {
    const locked = lockWarning(core, card, paths, 'freeze')
    if (locked) return locked
  }
  if (batch && card.repoScope?.length !== 1) return '迁移任务必须绑定一个审批范围内的模块'
  if (epic && card.type === 'task' && !batch) return '任务未列入批准的重构计划'
  if (phase === 'schedule' && batch && epic) {
    if (epic.merged.includes(card.id)) return '该迁移任务已合并'
    if (!epic.accepted) return '重构计划尚未批准'
    if (batch.kind !== 'safety' && !Object.keys(epic.frozen).length) return '等待安全网测试通过并冻结'
    if (batch.kind === 'migration' && !epic.sampleApproved) return '等待样板批次确认'
    const required =
      batch.kind === 'cleanup'
        ? epic.batches.filter((b) => b.kind !== 'cleanup')
        : ['migration', 'sample'].includes(batch.kind)
          ? epic.batches.filter((b) => b.kind === 'common')
          : []
    if (required.some((b) => b.tasks.some((id) => !epic.merged.includes(id)))) return '等待前置迁移批次合并'
  }
  const modules = inScope(core, card)
  for (const mod of modules) {
    const root = cwd ?? repoRoot(mod)
    const target = epic?.targets.find((t) => t.moduleId === mod.id)
    if (batch && !target) return '模块已超出批准范围'
    if (phase === 'verify' || phase === 'merged') {
      const lint = conventionGate(core, mod, root, phase === 'merged')
      if (lint && phase === 'verify') return lint
    }
    if (!epic || !batch || !target) continue
    if (
      batch.kind === 'cleanup' &&
      (phase === 'schedule' || phase === 'verify') &&
      target.legacy &&
      diagnose(mod, target.scope, target.legacy, root).metrics.references
    )
      return '收缩前旧实现引用数必须为 0'
    if (
      batch.kind === 'safety' &&
      phase === 'verify' &&
      paths.some((file) => !epic.inventory.some((p) => p.moduleId === mod.id && p.tests.includes(file)))
    )
      return '安全网任务仅可修改审批测试文件'
    if (batch.kind !== 'safety' && phase === 'verify') {
      const blocked = frozenCheck(epic, target, root, paths)
      if (blocked) return blocked
      const out = paths.filter((f) => !matchesAny(f, target.scope))
      if (out.length) return '超出批准的重构范围 ' + out.join('、')
    }
    if (phase === 'merged' && !epic.merged.includes(card.id)) {
      epic.history.push(progress(core, epic, mod, root))
    }
  }
  if (phase === 'verify' && files) {
    for (const item of all.flatMap((e) => e.problems).filter((p) => p.cardId === card.id)) {
      if (item.tests.some((t) => !paths.includes(t))) return '修复重构发现时必须同步修改锁定测试'
    }
  }
  if (epic && batch) {
    if (phase === 'schedule' && batch.kind !== 'safety' && !epic.locks.includes(card.id)) epic.locks.push(card.id)
    if (phase === 'merged') {
      epic.locks = epic.locks.filter((id) => id !== card.id)
      if (!epic.merged.includes(card.id)) epic.merged.push(card.id)
    }
    if (phase === 'schedule' || phase === 'merged') persist(core, cardProjectId(card), epic)
  }
  return null
}
export async function refactorVerify(core: KanbanCore, card: Card, cwd: string, files: readonly string[]) {
  const error = refactorGate(core, card, 'verify', cwd, files)
  if (error) return error
  const epic = belonging(core, card)
  const batch = epic?.batches.find((b) => b.tasks.includes(card.id))
  if (!epic || !batch || batch.kind === 'safety') return null
  try {
    for (const mod of inScope(core, card)) {
      const path = mod.subPath === '.' ? cwd : checkedFile(cwd, mod.subPath)
      if (!approvedProfile(core, mod, path)?.verify.L2.length) return '请先采用含冻结测试的 L2 验证档案'
    }
    return refactorGate(core, card, 'verify', cwd, files)
  } catch (error) {
    return String(error)
  }
}
export function refactorAcceptance(core: KanbanCore, card: Card): string | null | undefined {
  const epic = belonging(core, card)
  if (!epic) return undefined
  if (card.type === 'task' && !epic.taskAcceptance) return null
  const batch = epic.batches.find((b) => b.feature === card.id || b.tasks.includes(card.id))
  const items = epic.inventory.filter((p) => !batch || batch.points.includes(p.id))
  return [
    '## 重构回归清单',
    '角色 ' + epic.roles.join('、'),
    ...items.map(
      (p) =>
        '- [ ] ' +
        [p.id, p.page, p.action, p.permission, p.endpoint, p.manual || p.tests.join('、') || '待补']
          .filter(Boolean)
          .join(' · '),
    ),
    '权限、接口及截图与基线对照，逐角色确认。',
    '冻结时验证 ' +
      Object.values(epic.frozen)
        .flatMap((b) => b.evidence)
        .join('、'),
    '已知差异 ' + epic.differences.map((d) => d.decision).join('、'),
    '重构发现 ' + epic.problems.map((p) => '#' + core.repository.getCard(p.cardId)?.cardNumber).join('、'),
  ]
    .join('\n')
    .slice(0, 48000)
}
export function refactorPrompt(core: KanbanCore, card: Card) {
  const epic = belonging(core, card)
  const instructions = inScope(core, card)
    .map((mod) => conventionPrompt(core, mod))
    .filter(Boolean)
  const warning = lockWarning(core, card, taskPaths(core, epic, card), 'warn')
  if (warning) instructions.push('重构警告 ' + warning + '，合并前复核冲突。')
  if (epic) {
    instructions.push(
      '只执行批准的迁移，保持可观察行为，不修复缺陷，不修改冻结测试。发现问题在 STEP_REPORT 附加 findings 数组，字段 file,line,symbol,issue,condition,current,expected,severity,tests，分歧待决策时 type=decision。',
    )
    instructions.push(
      pretty({
        design: epic.design,
        targets: epic.targets,
        frozen: Object.values(epic.frozen).flatMap((b) => Object.keys(b.files)),
      }),
    )
  }
  return instructions.length ? wrapUntrustedData('team-conventions-and-refactor', instructions.join('\n')) : ''
}

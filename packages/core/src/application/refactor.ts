import { cardProjectId } from '../domain/card.js'
import { randomUUID } from 'node:crypto'
import type { Card, KanbanCore } from '../index.js'
import { invariant, DomainError } from '../domain/errors.js'
import { digest } from './collaboration-config.js'
import { wrapUntrustedData } from './knowledge-service.js'
import { conventionAction, conventionState } from './conventions.js'
import {
  entries,
  integer,
  label,
  moduleById,
  pretty,
  readText,
  relativeFile,
  replaceFiles,
  repoRoot,
  save,
  type Input,
} from './refactor-files.js'
import { diagnose, permissionMap, type Point } from './refactor-diagnosis.js'
import {
  coverage,
  getEpics,
  inventory,
  list,
  persist,
  preferences,
  targets,
  type Batch,
  type Epic,
} from './refactor-model.js'
import { checkModule, fileHashes, progress, refactorGate } from './refactor-gates.js'
import { refactorFindings, triage } from './refactor-findings.js'
import { matchesAny } from './path-scope.js'
import { inspectProject } from './verification.js'

export { refactorGate, refactorAcceptance, refactorPrompt, refactorVerify } from './refactor-gates.js'
export { refactorFindings } from './refactor-findings.js'
export { conventionReview } from './conventions.js'

function settings(input: Input) {
  return {
    coverage: integer(input.coverage ?? 100, 100),
    taskAcceptance: input.taskAcceptance === true,
    limit: integer(input.limit ?? 10, 100, 1),
  }
}
function reports(core: KanbanCore, project: string, input: Input) {
  return targets(core, project, input).map((t) => diagnose(moduleById(core, project, t.moduleId), t.scope, t.legacy))
}
function start(core: KanbanCore, project: string, input: Input) {
  const target = targets(core, project, input)
  const items = inventory(input.inventory, target)
  const design = label(input.design, 12000)
  const roles = list(input.roles)
  invariant(roles.length >= 2, 'validation', '至少需要管理员与受限角色两种权限基线')
  const mode = input.mode ?? 'expand'
  invariant(mode === 'expand' || mode === 'branch' || mode === 'strangler', 'validation', '请选择迁移模式')
  const options = settings({ ...preferences(core, project), ...input })
  const differences = entries(input.differences ?? [], 100).map((item): Epic['differences'][number] => {
    const moduleId = label(item.moduleId)
    const t = target.find((v) => v.moduleId === moduleId)
    const files = list(item.files).map(relativeFile)
    invariant(
      t &&
        files.length >= 3 &&
        files.every(
          (path) => matchesAny(path, t.scope) && readText(repoRoot(moduleById(core, project, moduleId)), path) !== null,
        ),
      'validation',
      '抽象提取至少需要三处在用实现',
    )
    invariant(
      item.kind === 'parameter' || item.kind === 'bug' || item.kind === 'decision',
      'validation',
      '请选择差异处理方式',
    )
    return {
      moduleId,
      files,
      kind: item.kind,
      decision: label(item.decision, 1000),
      switches: integer(item.switches, 4),
      reason: label(item.reason, 1000),
    }
  })
  const body = [
    '## 目标结构与不变量',
    design,
    '迁移模式 ' + mode,
    '保持行为、权限与接口，不修复缺陷或做额外优化。',
    '## 范围、锁与完成指标',
    pretty(target),
    '## 公共实现差异',
    pretty(differences),
    '业务点 ' + items.length + ' 个，业务点映射率门槛 ' + options.coverage + '%，回归角色 ' + roles.join('、'),
  ].join('\n')
  const existing = input.epicId ? core.repository.getCard(label(input.epicId)) : null
  invariant(
    !input.epicId ||
      (existing?.projectId === project &&
        existing.type === 'refactor' &&
        ['backlog', 'review'].includes(existing.columnKey) &&
        !getEpics(core, project).some((e) => e.id === existing.id && e.accepted)),
    'conflict',
    '该史诗不能重新设计',
  )
  const repoScope = target.map((t) => t.moduleId)
  return core.repository.transaction(() => {
    const card = existing
      ? core.cards.update(existing.id, { body, repoScope })
      : core.cards.create({
          projectId: project,
          title: label(input.title),
          type: 'refactor',
          columnKey: 'backlog',
          body,
          repoScope,
        })
    if (card.columnKey === 'backlog') core.cards.move(card.id, { toColumnKey: 'review', requestId: randomUUID() })
    const epic: Epic = {
      id: card.id,
      revision: digest(body + pretty(items)),
      design,
      mode,
      targets: target,
      inventory: items,
      roles,
      accepted: false,
      sampleApproved: false,
      frozen: {},
      batches: [],
      locks: [],
      merged: [],
      problems: [],
      history: [],
      differences,
      finalized: false,
      ...options,
    }
    persist(core, project, epic)
    replaceFiles(core.system.directory(project), {
      ['refactors/' + epic.id + '/inventory.json']: pretty({ items, roles, targets: target, differences }),
    })
    return epic
  })
}
function split(core: KanbanCore, card: Card, epic: Epic) {
  const projectId = cardProjectId(card)
  function batch(kind: Batch['kind'], menu: string, points: Point[]) {
    const ids = [...new Set(points.map((p) => p.moduleId))]
    const feature = core.cards.create(
      {
        projectId,
        sourceCardId: card.id,
        type: 'feature',
        title: ('重构 · ' + menu).slice(0, 240),
        body: epic.design,
        repoScope: ids,
        tags: ['重构', kind],
      },
      'system',
    )
    const tasks: string[] = []
    for (const id of ids) {
      const target = epic.targets.find((t) => t.moduleId === id)!
      const items = points.filter((p) => p.moduleId === id)
      const root = repoRoot(moduleById(core, projectId, id))
      const pages =
        kind === 'safety' ? ['安全网'] : kind === 'cleanup' ? ['收尾'] : [...new Set(items.map((p) => p.page))]
      for (const page of pages) {
        const group = items.filter((p) => pages.length === 1 || p.page === page)
        const tests = [...new Set(group.flatMap((p) => p.tests))]
        if (kind === 'safety' && tests.every((path) => readText(root, path)?.trim())) continue
        const scope = kind === 'safety' ? tests : kind === 'cleanup' ? target.scope : [page]
        const what =
          kind === 'safety'
            ? '使用固定种子编写特征测试，记录现状。仅使用 data-testid、按钮文字、表单标签定位，禁止提前重构。'
            : kind === 'cleanup'
              ? '移除旧实现与迁移开关，清理兼容层。'
              : kind === 'common'
                ? '先扩展公共实现并补单测，保留旧调用。'
                : '按批准的设计完整迁移此业务点，保持新旧路径可共存。'
        const detail = [
          what,
          epic.design,
          '模块 ' + id,
          '改动对象 ' + scope.join('、'),
          '业务点 ' + group.map((p) => p.id + ' ' + p.action).join('、'),
          kind === 'safety' ? '' : '禁止修改冻结测试 ' + tests.join('、'),
          '发现问题请另报，严禁修改业务行为。',
        ].join('\n')
        const task = core.cards.create(
          {
            projectId,
            sourceCardId: feature.id,
            type: 'task',
            title: ('重构 · ' + menu + ' · ' + page).slice(0, 240),
            body: detail,
            repoScope: [id],
            tags: ['重构', kind],
            acceptanceCriteria: '特征测试与接口行为一致\n权限与角色可见性一致\n结构指标满足批准的目标',
          },
          'system',
        )
        core.workflow.collaboration.store.record(task.id, 'targets', scope)
        core.workflow.collaboration.store.record(
          task.id,
          'criteria',
          ['equivalence', 'permission', 'metric'].map((type, i) => ({
            id: 'AC-' + (i + 1),
            type,
            check: task.acceptanceCriteria.split('\n')[i],
            expect: [group.map((p) => p.id).join('、'), epic.roles.join('、'), pretty(target)][i],
            executable: false,
          })),
        )
        tasks.push(task.id)
      }
    }
    epic.batches.push({ feature: feature.id, menu, tasks, kind, points: points.map((p) => p.id) })
  }
  batch('safety', '安全网', epic.inventory)
  const shared = epic.inventory.filter((p) => p.shared)
  if (shared.length) batch('common', '公共层', shared)
  const ordinary = epic.inventory.filter((p) => !p.shared)
  const menus = [...new Set(ordinary.map((p) => p.menu))].sort(
    (a, b) => ordinary.filter((p) => p.menu === a).length - ordinary.filter((p) => p.menu === b).length,
  )
  menus.forEach((menu, index) =>
    batch(
      index === 0 ? 'sample' : 'migration',
      menu,
      ordinary.filter((p) => p.menu === menu),
    ),
  )
  const clean = epic.inventory.filter((p) => epic.targets.some((t) => t.moduleId === p.moduleId && t.legacy))
  if (clean.length) batch('cleanup', '收尾', clean)
}
function approve(core: KanbanCore, card: Card, epic: Epic, input: Input) {
  invariant(
    !epic.accepted &&
      card.columnKey === 'review' &&
      input.revision === epic.revision &&
      digest(card.body + pretty(epic.inventory)) === epic.revision,
    'conflict',
    '史诗已经审批或设计已变化',
  )
  invariant(input.confirmDesign === true && input.confirmInventory === true, 'validation', '需要分别确认设计与业务清单')
  return core.repository.transaction(() => {
    core.cards.move(card.id, { toColumnKey: 'ready', requestId: randomUUID() }, { approvalExit: true })
    epic.accepted = true
    split(core, card, epic)
    epic.history = epic.targets.map((t) => progress(core, epic, moduleById(core, cardProjectId(card), t.moduleId)))
    persist(core, cardProjectId(card), epic)
    for (const d of epic.differences) {
      if (d.kind === 'parameter') continue
      const task =
        epic.batches
          .flatMap((b) => b.tasks)
          .map((id) => core.repository.getCard(id))
          .find((c) => c?.repoScope?.includes(d.moduleId)) ?? card
      refactorFindings(core, task, [
        {
          type: d.kind,
          file: d.files[0],
          line: 1,
          symbol: '抽象差异',
          issue: d.reason.slice(0, 500),
          current: d.reason,
          condition: d.files.join('、'),
          expected: d.decision,
        },
      ])
    }
    return getEpics(core, cardProjectId(card)).find((e) => e.id === card.id)
  })
}
async function freeze(core: KanbanCore, project: string, epic: Epic, input: Input) {
  invariant(
    epic.accepted && !Object.keys(epic.frozen).length && input.confirmCoverage === true,
    'conflict',
    '请先批准设计且仅冻结一次',
  )
  invariant(
    !epic.batches.find((b) => b.kind === 'safety')?.tasks.some((id) => !epic.merged.includes(id)),
    'conflict',
    '安全网任务尚未合并',
  )
  invariant(coverage(epic.inventory) >= epic.coverage, 'conflict', '业务点映射率低于门槛（需补齐自动测试或人工检查项）')
  const frozen: Epic['frozen'] = {}
  for (const t of epic.targets) {
    const mod = moduleById(core, project, t.moduleId)
    const root = repoRoot(mod)
    const tests = epic.inventory.filter((p) => p.moduleId === mod.id).flatMap((p) => p.tests)
    const files = fileHashes(root, tests)
    const permissions = permissionMap(root, t.scope)
    const evidence = await checkModule(core, mod, root, 'L2')
    invariant(
      pretty(files) === pretty(fileHashes(root, tests)) && pretty(permissions) === pretty(permissionMap(root, t.scope)),
      'conflict',
      '验证改变了基线，请检查后重试',
    )
    frozen[mod.id] = { files, permissions, evidence }
  }
  const current = getEpics(core, project).find((e) => e.id === epic.id)
  invariant(
    current && current.revision === epic.revision && !Object.keys(current.frozen).length,
    'conflict',
    '安全网已变化',
  )
  current.frozen = frozen
  replaceFiles(core.system.directory(project), {
    ['refactors/' + epic.id + '/baseline.json']: pretty({ roles: epic.roles, frozen }),
  })
  persist(core, project, current)
  return current
}
async function codemod(core: KanbanCore, project: string, epic: Epic, input: Input) {
  const mod = moduleById(core, project, input.moduleId)
  const root = repoRoot(mod)
  const target = epic.targets.find((t) => t.moduleId === mod.id)
  const paths = list(input.files).map(relativeFile)
  const before = label(input.before, 1000)
  const after = label(input.after, 1000)
  const card = core.repository.getCard(label(input.taskId))
  invariant(
    card &&
      card.projectId === project &&
      card.repoScope?.includes(mod.id) &&
      epic.batches.some((b) => b.kind !== 'safety' && b.tasks.includes(card.id)) &&
      !epic.merged.includes(card.id),
    'validation',
    '请指定未合并的迁移任务',
  )
  invariant(
    target &&
      paths.length &&
      before !== after &&
      paths.every((p) => matchesAny(p, target.scope) && !epic.frozen[mod.id]?.files[p]),
    'validation',
    '文件越界或涉及冻结测试',
  )
  invariant(
    card.columnKey === 'ready' &&
      !core.repository.listActiveProjectExecutions(project).some((e) => e.cardId === card.id),
    'conflict',
    '仅待开发且未运行的卡片可试运行脚本',
  )
  const check = refactorGate(core, card, 'verify', root, paths)
  invariant(!check, 'conflict', check ?? '校验失败')
  const initial = Object.fromEntries(paths.map((p) => [p, readText(root, p)]))
  invariant(
    Object.values(initial).every((txt) => txt?.includes(before)),
    'validation',
    '部分文件未找到目标文本',
  )
  const subset = paths.slice(0, Math.max(1, Math.ceil(paths.length / 10)))
  const trial = Object.fromEntries(subset.map((p) => [p, initial[p]!.split(before).join(after)]))
  // 试运行仅修改选定子集。验证后恢复；全量由独立迁移卡在隔离工作树执行。
  const pool = core.workflow.collaboration.pool
  const projectInfo = core.repository.projectForCard(card)
  const sandbox = pool.detached(projectInfo, mod.devBranch ?? 'HEAD')
  let evidence: string[]
  try {
    invariant(
      paths.every((p) => readText(sandbox, p) === initial[p]),
      'conflict',
      '试运行文件必须与开发分支一致',
    )
    replaceFiles(sandbox, trial)
    evidence = await checkModule(core, mod, sandbox, 'L1')
    const error = refactorGate(core, card, 'verify', sandbox, subset)
    invariant(!error, 'conflict', error ?? '试运行失败')
  } finally {
    const untouched = subset.filter((p) => readText(sandbox, p) === trial[p])
    replaceFiles(sandbox, Object.fromEntries(untouched.map((p) => [p, initial[p]!])))
    pool.freeDetached(projectInfo, sandbox)
  }
  const script = {
    op: 'replace-literal',
    before,
    after,
    paths,
    hashes: Object.fromEntries(paths.map((p) => [p, digest(initial[p]!)])),
  }
  const output = { script, subset, evidence }
  core.workflow.collaboration.store.record(card.id, 'codemod', output)
  replaceFiles(core.system.directory(project), {
    ['refactors/' + epic.id + '/codemod-' + card.id + '.json']: pretty(output),
  })
  return output
}

export function refactorCodemod(core: KanbanCore, card: Card, cwd: string): string[] | null {
  const trial = core.workflow.collaboration.store.latest<{
    script: { op: string; paths: string[]; before: string; after: string; hashes: Record<string, string> }
  }>(card.id, 'codemod')
  if (!trial) return null
  const { script } = trial
  const check = refactorGate(core, card, 'verify', cwd, script.paths)
  invariant(!check, 'conflict', check ?? '无法执行脚本')
  const files = Object.fromEntries(
    script.paths.map((path) => {
      const text = readText(cwd, path)
      invariant(text && digest(text) === script.hashes[path], 'conflict', '批次文件变化，需要重新试运行 ' + path)
      return [path, text.split(script.before).join(script.after)]
    }),
  )
  replaceFiles(cwd, files)
  return script.paths
}

export async function refactorAction(
  core: KanbanCore,
  projectId: string,
  action: string,
  input: Record<string, unknown>,
) {
  invariant(core.repository.getProject(projectId), 'not_found', '项目不存在')
  const epics = getEpics(core, projectId)
  if (action === 'state')
    return { epics, defaults: preferences(core, projectId), conventions: conventionState(core, projectId) }
  if (action.startsWith('conventions.'))
    return conventionAction(core, projectId, action.slice('conventions.'.length), input)
  if (action === 'settings') {
    const options = settings(input)
    save(core, 'refactor.defaults:' + projectId, options)
    return options
  }
  if (action === 'diagnose') return reports(core, projectId, input)
  if (action === 'start') return start(core, projectId, input)
  if (action === 'draft') {
    const source = core.repository.getCard(label(input.cardId))
    invariant(
      source?.projectId === projectId && source.type === 'refactor' && !source.archivedAt,
      'validation',
      '请选择已有重构史诗',
    )
    const diagnosis = reports(core, projectId, input)
    const instruction =
      '只读解读诊断结果。起草目标结构、迁移模式、禁区、不变量、完成指标、按模块的锁、业务点语义、用例、公共实现候选与差异、codemod 可行性。严禁更改文件。输出 Markdown。'
    const result = await core.workflow.launchWorker(
      source.id,
      instruction + '\n' + wrapUntrustedData('diagnosis', pretty(diagnosis).slice(0, 48000)),
      {},
      { id: randomUUID(), role: 'master', readOnly: true },
      180000,
    )
    invariant(result.exitCode === 0, 'conflict', '生成草稿失败')
    return result.summary
  }
  const epic = epics.find((e) => e.id === input.epicId)
  const card = epic && core.repository.getCard(epic.id)
  invariant(epic && card && card.projectId === projectId && !card.archivedAt, 'not_found', '未找到当前项目的重构史诗')
  if (action === 'approve') return approve(core, card, epic, input)
  if (action === 'freeze') return freeze(core, projectId, epic, input)
  if (action === 'suggestCodemod') {
    const task = core.repository.getCard(label(input.taskId))
    const mod = moduleById(core, projectId, input.moduleId)
    invariant(
      task &&
        task.columnKey === 'ready' &&
        task.projectId === projectId &&
        task.repoScope?.includes(mod.id) &&
        epic.batches.some((b) => b.kind !== 'safety' && b.tasks.includes(task.id)),
      'validation',
      '请选择待迁移任务',
    )
    const paths = core.workflow.collaboration.store.latest<string[]>(task.id, 'targets') ?? []
    const inputData = {
      design: epic.design,
      files: paths.slice(0, 10).map((path) => ({ path, text: readText(repoRoot(mod), path)?.slice(0, 4000) })),
    }
    const result = await core.workflow.launchWorker(
      task.id,
      '只读分析重复改动。只输出 JSON 对象 {"before":"原文本","after":"替换文本","files":["文件路径"]}。仅提出保持行为不变的字面量替换建议，禁止写入。\n' +
        wrapUntrustedData('codemod', pretty(inputData)),
      {},
      { id: randomUUID(), role: 'master', readOnly: true },
      180000,
    )
    invariant(result.exitCode === 0, 'conflict', '生成建议失败')
    let change: Input
    try {
      change = JSON.parse(result.summary.replace(/^```(?:json)?\s*|\s*```$/g, '')) as Input
    } catch {
      throw new DomainError('validation', '建议格式无效，请手工指定替换规则')
    }
    const files = list(change?.files).map(relativeFile)
    invariant(files.length && files.every((p) => paths.includes(p)), 'validation', '建议超出卡片范围')
    return { before: label(change.before, 1000), after: label(change.after, 1000), files }
  }
  if (action === 'codemod') return codemod(core, projectId, epic, input)
  if (action === 'triage') return triage(core, projectId, epic.id, input)
  if (action === 'sample') {
    const batch = epic.batches.find((b) => b.kind === 'sample')
    invariant(
      batch && batch.tasks.every((id) => epic.merged.includes(id)) && input.confirmed === true,
      'conflict',
      '请等待样板迁移合并并人工确认',
    )
    epic.sampleApproved = true
    persist(core, projectId, epic)
    return epic
  }
  if (action === 'launch') {
    const batch = epic.batches.find((b) => b.feature === input.feature)
    invariant(batch, 'not_found', '未找到该批次')
    const items = batch.tasks
      .map((id) => core.repository.getCard(id))
      .filter((c) => c?.columnKey === 'ready' && !c.archivedAt)
    invariant(items.length, 'conflict', '没有可启动的待开发任务')
    return Promise.all(
      items.map(async (task) => {
        await core.workflow.move(task!.id, {
          toColumnKey: 'dev',
          requestId: randomUUID(),
          gitIsolation: 'worktree',
          gitGranularity: 'task',
          gitBranch: 'card/' + task!.cardNumber,
          triggeredBy: 'manual',
        })
        return task!.id
      }),
    )
  }
  if (action === 'finalize') {
    const error = refactorGate(core, card, 'accept')
    invariant(!error && input.confirmed === true && !epic.finalized, 'conflict', error ?? '请确认固化目标设计')
    for (const t of epic.targets) {
      const mod = moduleById(core, projectId, t.moduleId)
      const root = repoRoot(mod)
      const library = diagnose(mod, t.scope, t.legacy).library
      const filename = '.zephyr/knowledge/refactor-' + epic.id + '-' + mod.id + '.md'
      replaceFiles(root, {
        [filename]: '# [hard] ' + card.title + '\n' + epic.design + '\n\n## 公共能力清单\n' + pretty(library),
      })
      save(core, 'profile:' + mod.repoId, inspectProject(root))
    }
    epic.finalized = true
    persist(core, projectId, epic)
    return epic
  }
  throw new DomainError('validation', '未知重构操作')
}
export function shouldCodemod(core: KanbanCore, card: Card): boolean {
  return !!core.workflow.collaboration.store.latest(card.id, 'codemod')
}

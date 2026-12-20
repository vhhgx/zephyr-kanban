import { cardProjectId } from '../domain/card.js'
import { regressionAction, regressionGate } from './regression-evidence.js'
import {
  contractPath,
  affectedModules,
  moduleOrder,
  verifyModules,
  checkContracts,
  snapshotContracts,
  runIntegration,
  libraryReady,
  integrationAction,
} from './integration.js'
import {
  refactorCodemod,
  shouldCodemod,
  refactorAction,
  refactorGate,
  refactorAcceptance,
  refactorVerify,
  refactorFindings,
  refactorPrompt,
  conventionReview,
} from './refactor.js'
import { belonging } from './refactor-model.js'
import { randomUUID, createHash } from 'node:crypto'
import {
  existsSync,
  readFileSync,
  mkdirSync,
  realpathSync,
  statSync,
  readdirSync,
  copyFileSync,
  constants,
  lstatSync,
} from 'node:fs'
import { resolve, join, relative, isAbsolute, sep, basename } from 'node:path'
import type { KanbanCore } from '../index.js'
import { DomainError, invariant } from '../domain/errors.js'
import type { Card } from '../domain/card.js'
import {
  MODULE_ROLES,
  type SystemRepo,
  type SystemModule,
  type SystemState,
  type SystemPlan,
} from '../domain/system.js'
import { head } from './verification.js'
import { GitService } from './git-service.js'
import { wrapUntrustedData } from './knowledge-service.js'

type Input = Record<string, unknown>
const required = (v: unknown, label: string) => {
  invariant(typeof v === 'string' && v.trim() && v.length < 1024 && !v.includes('\0'), 'validation', '请填写' + label)
  return v.trim()
}
function contained(root: string, file: string) {
  const rel = relative(root, file)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}
function within(root: string, sub: string, create = false) {
  invariant(!isAbsolute(sub) && !sub.split(/[\\/]/).includes('..'), 'validation', '目录超出仓库')
  invariant(!sub.split(/[\\/]/).includes('.git'), 'validation', '不能把 Git 元数据作为模块')
  const base = realpathSync(root)
  let target = base
  for (const segment of sub.split(/[\\/]/).filter(Boolean)) {
    target = join(target, segment)
    if (create && !existsSync(target)) mkdirSync(target)
    invariant(
      existsSync(target) &&
        !lstatSync(target).isSymbolicLink() &&
        statSync(target).isDirectory() &&
        contained(base, realpathSync(target)),
      'validation',
      '目录不存在或含符号链接',
    )
  }
  return target
}
function copyVerified(source: string, target: string) {
  for (const file of readdirSync(source, { withFileTypes: true })) {
    const src = join(source, file.name),
      dest = join(target, file.name)
    if (file.isDirectory()) copyVerified(src, within(target, file.name, true))
    else {
      invariant(file.isFile() && (!existsSync(dest) || lstatSync(dest).isFile()), 'conflict', '不支持特殊文件或链接')
      if (!existsSync(dest)) copyFileSync(src, dest, constants.COPYFILE_EXCL)
      invariant(readFileSync(src).equals(readFileSync(dest)), 'conflict', '目标已有不同内容 ' + file.name)
    }
  }
}

export class SystemService {
  constructor(
    private getCore: () => KanbanCore,
    private dataRoot: string,
  ) {}
  private get core() {
    return this.getCore()
  }
  private get db() {
    return this.core.database
  }
  private get repo() {
    return this.core.repository
  }
  private git = new GitService()
  private project(id: string) {
    const project = this.repo.getProject(id)
    invariant(project, 'not_found', '项目不存在')
    return project
  }
  repos(projectId: string): SystemRepo[] {
    this.project(projectId)
    const rows = this.db
      .prepare(
        'SELECT id,project_id AS projectId,name,path,dev_branch AS devBranch,is_primary AS isPrimary FROM system_repos WHERE project_id=? ORDER BY is_primary DESC,rowid',
      )
      .all(projectId) as SystemRepo[]
    return rows.map((row) => {
      const pool = this.repo.getSetting('collaboration:repo:' + row.id)
      return {
        ...row,
        isPrimary: Boolean(row.isPrimary),
        ...(pool ? { pool: JSON.parse(pool) as NonNullable<SystemRepo['pool']> } : {}),
      }
    })
  }
  modules(projectId: string): SystemModule[] {
    const rows = this.db
      .prepare(
        `SELECT m.id, m.name, m.repo_id AS repoId, r.project_id AS projectId, r.path, r.dev_branch AS devBranch,
   m.sub_path AS subPath,m.role,m.owners,m.adapter,m.model
   FROM system_modules m JOIN system_repos r ON r.id=m.repo_id WHERE r.project_id=? ORDER BY m.rowid`,
      )
      .all(projectId) as (Omit<SystemModule, 'owners'> & { owners: string })[]
    return rows.map(({ owners, adapter, model, ...row }) => ({
      ...row,
      path: resolve(row.path, row.subPath),
      owners: JSON.parse(owners) as string[],
      ...(adapter ? { adapter } : {}),
      ...(model ? { model } : {}),
    }))
  }
  private location(projectId: string) {
    return this.repo.getSetting('system.location:' + projectId) ?? 'primary'
  }
  private root(projectId: string, location: string) {
    if (location === 'local') {
      const dir = join(this.dataRoot, 'systems', createHash('sha256').update(projectId).digest('hex'))
      mkdirSync(dir, { recursive: true })
      return dir
    }
    const repos = this.repos(projectId)
    const repo = repos.find((r) => (location === 'primary' ? r.isPrimary : r.id === location))
    invariant(repo, 'not_found', '系统资料仓库不存在')
    return within(repo.path, '.zephyr/system', true)
  }
  directory(projectId: string) {
    this.project(projectId)
    return this.root(projectId, this.location(projectId))
  }
  plans(id: string): SystemPlan[] {
    return JSON.parse(this.repo.getSetting('system.plans:' + id) ?? '[]') as SystemPlan[]
  }
  state(id: string): SystemState {
    const repos = this.repos(id),
      location = this.location(id)
    const path = repos.find((r) => (location === 'primary' ? r.isPrimary : r.id === location))?.path
    return {
      repos,
      modules: this.modules(id),
      location,
      directory: path ? join(path, '.zephyr/system') : this.directory(id),
      roles: MODULE_ROLES,
      plans: this.plans(id),
    }
  }
  private inUse(moduleId: string) {
    return !!this.db.prepare('SELECT 1 FROM cards,json_each(cards.repo_scope) s WHERE s.value=? LIMIT 1').get(moduleId)
  }
  setRepoDevBranch(projectId: string, repoId: string, name: string | null) {
    this.repo.transaction(() => {
      const repo = this.repos(projectId).find(r => r.id === repoId)
      invariant(repo, 'not_found', '仓库不属于此项目')
      if (name) this.git.assertValidBranch(name)
      if (repoId === projectId) this.core.projects.setDevBranch(projectId, name)
      else this.db.prepare('UPDATE system_repos SET dev_branch=? WHERE project_id=? AND id=?').run(name, projectId, repoId)
      this.repo.touchProject(projectId, Date.now())
    })
  }

  private saveRepo(id: string, input: Input) {
    const repos = this.repos(id)
    const prior = repos.find((r) => r.id === input.id)
    invariant(!input.id || prior, 'not_found', '仓库不存在')
    const location = required(input.path, '仓库路径')
    invariant(isAbsolute(location) && existsSync(location), 'validation', '请指定存在的仓库绝对路径')
    const path = realpathSync(location)
    invariant(this.git.isRepo(path) && existsSync(join(path, '.git')), 'validation', '请选择 Git 仓库根目录')
    invariant(!repos.some((r) => r.id !== prior?.id && resolve(r.path) === path), 'conflict', '仓库已登记')
    const name = required(input.name ?? basename(path), '仓库名称')
    const branch = input.devBranch ? required(input.devBranch, '开发分支') : null
    if (branch) {
      this.git.assertValidBranch(branch)
      invariant(this.git.branchExists(path, branch), 'validation', '开发分支不存在')
    }
    const repoId = prior?.id ?? randomUUID()
    if (prior) {
      invariant(resolve(prior.path) === path, 'conflict', '已有仓库路径不能更换')
      if (branch !== prior.devBranch) this.assertIdle(id)
      this.db.prepare('UPDATE system_repos SET name=?,dev_branch=? WHERE id=?').run(name, branch, repoId)
      if (repoId === id) this.repo.updateProjectDevBranch(id, branch, Date.now())
    } else {
      this.db.prepare('INSERT INTO system_repos VALUES(?,?,?,?,?,0)').run(repoId, id, name, path, branch)
      this.db
        .prepare("INSERT INTO system_modules(id,repo_id,name,sub_path,role) VALUES(?,?,?,'.','fullstack')")
        .run(repoId, repoId, name)
    }
    if (input.pool !== undefined) {
      const cfg = input.pool as SystemRepo['pool']
      invariant(
        !cfg ||
          (Number.isSafeInteger(cfg.poolSize) &&
            cfg.poolSize >= 0 &&
            Number.isSafeInteger(cfg.maxSize) &&
            cfg.maxSize > 0 &&
            cfg.maxSize <= 32 &&
            cfg.poolSize <= cfg.maxSize &&
            ['auto', 'off', 'confirm'].includes(cfg.worktree)),
        'validation',
        '工作树池配置无效',
      )
      this.repo.setSetting(
        'collaboration:repo:' + repoId,
        cfg ? JSON.stringify({ poolSize: cfg.poolSize, maxSize: cfg.maxSize, worktree: cfg.worktree }) : '',
      )
    }
    if (input.isPrimary === true && !prior?.isPrimary) {
      if (this.location(id) === 'primary') this.migrate(id, repoId)
      this.db.prepare('UPDATE system_repos SET is_primary=0 WHERE project_id=?').run(id)
      this.db.prepare('UPDATE system_repos SET is_primary=1 WHERE id=?').run(repoId)
      if (this.location(id) === repoId) this.repo.setSetting('system.location:' + id, 'primary')
    }
  }
  private assertIdle(id: string) {
    invariant(
      !this.db
        .prepare(
          "SELECT 1 FROM cards WHERE project_id=? AND column_key IN ('dev','test','release') AND archived_at IS NULL AND repo_scope<>'[]'",
        )
        .get(id),
      'conflict',
      '有卡片正在执行或待发布',
    )
  }
  private saveModule(id: string, input: Input) {
    const repo = this.repos(id).find((r) => r.id === input.repoId)
    invariant(repo, 'not_found', '仓库不存在')
    const modules = this.modules(id)
    const prior = modules.find((m) => m.id === input.id && m.repoId === repo.id)
    invariant(!input.id || prior, 'not_found', '模块不存在')
    const path = within(repo.path, required(input.subPath, '模块子目录'))
    const sub = relative(realpathSync(repo.path), path).split(sep).join('/') || '.'
    invariant(
      !modules.some((m) => m.id !== prior?.id && m.repoId === repo.id && m.subPath === sub),
      'conflict',
      '模块路径重复',
    )
    if (prior) {
      invariant(prior.subPath === sub || !this.inUse(prior.id), 'conflict', '已有卡片绑定此模块，不能更改路径')
      this.assertIdle(id)
    }
    invariant(
      MODULE_ROLES.some((r) => r === input.role),
      'validation',
      '模块角色无效',
    )
    const owners = input.owners ?? []
    invariant(Array.isArray(owners) && owners.every((o) => typeof o === 'string'), 'validation', '负责人无效')
    const name = required(input.name, '模块名称')
    this.db
      .prepare(
        `INSERT INTO system_modules VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
     name=excluded.name,sub_path=excluded.sub_path,role=excluded.role,owners=excluded.owners,adapter=excluded.adapter,model=excluded.model`,
      )
      .run(
        prior?.id ?? randomUUID(),
        repo.id,
        name,
        sub,
        input.role,
        JSON.stringify(owners),
        input.adapter ? required(input.adapter, 'CLI') : null,
        input.model ? required(input.model, '模型') : null,
      )
  }
  private migrate(id: string, location: string) {
    const source = this.directory(id),
      target = this.root(id, location)
    if (source !== target) {
      invariant(!contained(source, target) && !contained(target, source), 'conflict', '资料目录不可嵌套')
      copyVerified(source, target)
    }
    this.repo.setSetting('system.location:' + id, location)
  }
  private remove(id: string, action: string, input: Input) {
    const isRepo = action === 'removeRepo'
    const modules = this.modules(id)
    const selected = modules.filter((m) => (isRepo ? m.repoId : m.id) === input.id)
    invariant(selected.length > 0, 'not_found', '模块不存在')
    invariant(!selected.some((m) => this.inUse(m.id)), 'conflict', '已有卡片关联该模块')
    if (isRepo) {
      invariant(
        input.id !== id && !this.repos(id).find((r) => r.id === input.id)?.isPrimary && this.location(id) !== input.id,
        'conflict',
        '请保留原始仓库、主仓库和资料仓库',
      )
      this.db.prepare('DELETE FROM system_repos WHERE id=?').run(input.id)
    } else {
      invariant(modules.filter((m) => m.repoId === selected[0]!.repoId).length > 1, 'conflict', '仓库至少需要一个模块')
      this.db.prepare('DELETE FROM system_modules WHERE id=?').run(input.id)
    }
  }
  configure(id: string, action: string, input: Input) {
    this.project(id)
    this.repo.transaction(() => {
      if (action === 'renameProject') {
        const name = required(input.name, '项目名称')
        invariant(name.length <= 120, 'validation', '项目名称最多 120 个字符')
        const project = this.project(id)
        invariant(input.previous === project.name, 'conflict', '项目名称已变更，请刷新')
        const card = this.repo.getBoard(id)?.cards.find(c => c.type === 'project')
        invariant(card, 'not_found', '项目卡不存在')
        this.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, id)
        this.core.cards.update(card.id, { title: name, tags: card.tags.map(t => t === project.name ? name : t) })
      } else if (action === 'saveRepo') this.saveRepo(id, input)
      else if (action === 'saveModule') this.saveModule(id, input)
      else if (action === 'removeRepo' || action === 'removeModule') this.remove(id, action, input)
      else if (action === 'location') this.migrate(id, required(input.location, '资料位置'))
      else invariant(false, 'validation', '未知项目配置')
      this.repo.touchProject(id, Date.now())
    })
    return this.state(id)
  }
  owners(id: string, repoId: string) {
    const repo = this.repos(id).find((r) => r.id === repoId)
    invariant(repo, 'not_found', '仓库不存在')
    const file = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']
      .map((f) => join(repo.path, f))
      .find((f) => existsSync(f))
    invariant(
      file && contained(realpathSync(repo.path), realpathSync(file)) && statSync(file).size < 1048576,
      'validation',
      '未找到有效 CODEOWNERS',
    )
    return readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.split('#')[0]!.trim().split(/\s+/))
      .filter((parts) => parts.length > 1)
      .map(([pattern, ...owners]) => ({ pattern, owners }))
  }

  split(projectId: string, input: Input, affected: string[]) {
    const feature = this.repo.getCard(required(input.featureId, '功能卡'))
    invariant(
      feature?.projectId === projectId &&
        feature.type === 'feature' &&
        feature.columnKey === 'ready' &&
        !feature.parentCardId,
      'validation',
      '请选择待开发功能卡',
    )
    const plans = this.plans(projectId)
    invariant(
      !plans.some((p) => p.featureId === feature.id) && !this.repo.listSubtasks(feature.id).length,
      'conflict',
      '功能卡已拆分',
    )
    const scope = this.modules(projectId).filter(m => affected.includes(m.id))
    const selected = input.modules ?? affected
    invariant(Array.isArray(selected) && selected.length && scope.length === affected.length, 'validation', '模块范围无效')
    const modules = scope.filter(m => selected.includes(m.id))
    invariant(modules.length === selected.length, 'validation', '请选择要修改的模块')
    invariant(!input.providerId || modules.some(m => m.id === input.providerId), 'validation', '提供方必须属于修改范围')
    const rank = (m: SystemModule) =>
      [
        'shared-lib',
        'service',
        'backend',
        'fullstack',
        'gateway',
        'bff',
        'mf-remote',
        'frontend',
        'mf-host',
        'mobile',
      ].indexOf(m.role)
    modules.sort((a, b) => rank(a) - rank(b))
    const provider =
      modules.find((m) => m.id === input.providerId) ??
      modules.find((m) => ['backend', 'service', 'fullstack'].includes(m.role)) ??
      modules[0]!
    const store = this.core.workflow.collaboration.store
    return this.repo.transaction(() => {
      this.core.cards.update(feature.id, { repoScope: selected })
      const ids: string[] = []
      const create = (
        type: 'contract' | 'task' | 'integration',
        scope: SystemModule[],
        title: string,
        deps: string[],
        detail: string,
      ) => {
        const created = this.core.cards.create(
          {
            projectId,
            type,
            versionCardId: feature.versionCardId,
            repoScope: scope.map((m) => m.id),
            sourceCardId: feature.id,
            title: (title + ' · ' + feature.title).slice(0, 240),
            body: [feature.body, detail].join('\n\n').slice(0, 65536),
            acceptanceCriteria: feature.acceptanceCriteria,
            tags: [
              '跨仓库',
              ...(type === 'contract' && provider.role !== 'shared-lib' ? ['http'] : []),
              ...new Set(scope.map((m) => m.role)),
            ],
            columnKey: 'ready',
          },
          'system',
        )
        if (deps.length)
          store.dependencies(created.id, {
            expectedUpdatedAt: created.updatedAt,
            requestId: randomUUID(),
            dependencies: deps,
          })
        ids.push(created.id)
        return created.id
      }
      const contractFile =
        input.contract === false || provider.role === 'shared-lib' ? null : contractPath(this.core, provider)
      const contract =
        input.contract === false
          ? []
          : [
              create(
                'contract',
                [provider],
                '定义接口契约',
                [],
                contractFile
                  ? '在 ' + contractFile + ' 定义可向后兼容的 OpenAPI 接口，记录字段与示例。'
                  : '定义公共库导出契约和版本。',
              ),
            ]
      if (contractFile && contract[0]) store.record(contract[0], 'targets', [contractFile])
      const migrations =
        input.migration === true
          ? [
              create(
                'task',
                [provider],
                '数据库迁移',
                contract,
                '编写兼容当前版本的增量迁移脚本。先扩展再收缩，不得在共享环境执行。',
              ),
            ]
          : []
      const shared: string[] = [],
        tasks: string[] = [],
        remotes: string[] = []
      for (const m of modules) {
        const deps = [
          ...contract,
          ...migrations,
          ...(m.role === 'shared-lib' ? [] : shared),
          ...(m.role === 'mf-host' ? remotes : []),
        ]
        const task = create(
          'task',
          [m],
          m.name,
          deps,
          '仅修改模块 ' + m.subPath + '，按冻结契约实现，保留兼容性。负责人 ' + m.owners.join('、'),
        )
        tasks.push(task)
        if (m.role === 'shared-lib') shared.push(task)
        if (m.role === 'mf-remote') remotes.push(task)
      }
      create('integration', scope, '联调', tasks, '仅执行联调验证，禁止修改代码。')
      const plan = {
        featureId: feature.id,
        modules: [...selected] as string[],
        affectedModules: affected,
        cardIds: ids,
        releaseOrder: moduleOrder(
          this.core,
          projectId,
          modules.map((m) => m.id),
        ),
      }
      this.repo.setSetting('system.plans:' + projectId, JSON.stringify([...plans, plan]))
      return plan
    })
  }
  plan(card: Card) {
    if (card.mode === 'work' || !card.projectId) return undefined
    return this.plans(cardProjectId(card)).find((plan) => plan.featureId === card.id || plan.cardIds.includes(card.id))
  }
  planReady(plan: SystemPlan) {
    return plan.cardIds.every(
      (id) =>
        this.core.workflow.collaboration.store.state(id)?.phase === 'merged' &&
        this.repo.getCard(id)?.archivedAt === null,
    )
  }
  assertRelease(card: Card) {
    const plan = this.plan(card)
    if (!plan) return
    const parent = this.repo.getCard(plan.featureId)
    invariant(
      parent &&
        this.planReady(plan) &&
        ['release', 'done'].includes(parent.columnKey) &&
        this.repo.findCardsBySource(parent.id, 'acceptance').length === 0,
      'conflict',
      '跨仓库任务尚未全部合并、联调或验收',
    )
    invariant(
      [parent.id, ...plan.cardIds].every((id) => this.repo.getCard(id)?.versionCardId === parent.versionCardId),
      'conflict',
      '跨仓库功能及其任务需要位于同一发布批次',
    )
  }
  prompt(card: Card) {
    if (!card.repoScope?.length) return ''
    const modules = this.modules(cardProjectId(card)).filter((m) => card.repoScope!.includes(m.id))
    return wrapUntrustedData(
      'module-scope',
      JSON.stringify(modules.map((m) => ({ name: m.name, role: m.role, subPath: m.subPath, owners: m.owners }))),
    )
  }

  route(card: Card) {
    return card.repoScope?.length ? this.modules(cardProjectId(card)).find((m) => m.id === card.repoScope![0]) : undefined
  }
  requireDesign(card: Card) {
    invariant(belonging(this.core, card)?.accepted, 'conflict', '请先在重构面板审批设计')
  }
  isContainer(card: Card) {
    return card.type === 'refactor' || (card.type === 'feature' && (!!this.plan(card) || !!belonging(this.core, card)))
  }
  accept(card: Card) {
    const plan = this.plan(card)
    if (plan && plan.featureId === card.id)
      invariant(this.planReady(plan), 'conflict', '各仓库尚未全部合并或联调未通过')
    const error = refactorGate(this.core, card, 'accept')
    invariant(!error, 'conflict', error ?? '尚未达到验收条件')
  }
  acceptance(card: Card) {
    return refactorAcceptance(this.core, card)
  }
  review(card: Card, pass: boolean) {
    return conventionReview(this.core, card, pass)
  }
  schedule(card: Card) {
    if (card.type === 'integration') return '请在系统联调面板重试'
    const scope = this.route(card)
    if (scope) {
      for (const dep of this.core.workflow.collaboration.store.deps(card.id)) {
        const source = this.repo.getCard(dep)
        const mod = source && this.route(source)
        if (mod?.role === 'shared-lib' && mod.repoId !== scope.repoId && !libraryReady(this.core, mod))
          return '等待发布可安装的组件库版本 ' + mod.name
      }
    }
    return refactorGate(this.core, card, 'schedule')
  }
  shouldCodemod(card: Card) {
    return shouldCodemod(this.core, card)
  }
  codemod(card: Card, cwd: string) {
    return refactorCodemod(this.core, card, cwd)
  }
  async verify(card: Card, cwd: string, level: 'L1' | 'L2' | 'L3', files: readonly string[], signal: AbortSignal) {
    const plan = this.modules(cardProjectId(card)).filter((m) => card.repoScope?.includes(m.id))
    if (plan.length && files.some((file) => !plan.some((m) => m.subPath === '.' || file.startsWith(m.subPath + '/'))))
      return '修改超出所选模块范围'
    if (level === 'L1') {
      const reason = refactorGate(this.core, card, 'verify', cwd, files)
      if (reason) return reason
    }
    if (level === 'L2') {
      const reason = await refactorVerify(this.core, card, cwd, files)
      if (reason) return reason
    }
    const result = await verifyModules(this.core, card, cwd, level, signal)
    return result ?? (level === 'L2' ? regressionGate(this.core, card, cwd) : null)
  }
  async beforeMerge(card: Card, cwd: string, signal: AbortSignal) {
    const issue = await verifyModules(this.core, card, cwd, 'L3', signal)
    return issue ?? refactorGate(this.core, card, 'verify', cwd) ?? checkContracts(this.core, card, cwd)
  }
  merged(card: Card) {
    try {
      const plan = this.plan(card)
      const mod = this.route(card)
      if (plan && mod) {
        // The merge commit (not the task tip) is what CI must deploy. Later
        // unrelated pushes must not silently change this plan's expected SHA.
        const store = this.core.workflow.collaboration.store
        const target = store.state(card.id)?.target
        invariant(target, 'conflict', '缺少合并目标分支')
        store.record(plan.featureId, 'merged-revision:' + mod.repoId, {
          revision: head(mod.path, target),
          cardId: card.id,
        })
      }
      refactorGate(this.core, card, 'merged', this.repo.projectForCard(card).path)
      snapshotContracts(this.core, card, this.repo.projectForCard(card).path)
      this.core.workflow.systemMerged(card)
    } catch (error) {
      this.core.comments.add(card.id, '合并后资料更新失败 ' + String(error), 'system')
    }
  }
  findings(card: Card, data: unknown, executionId?: string) {
    refactorFindings(this.core, card, data, executionId)
  }
  instruction(card: Card) {
    const text = refactorPrompt(this.core, card)
    return [this.prompt(card), text].filter(Boolean).join('\n')
  }
  summary(card: Card) {
    const plan = this.plan(card)
    const store = this.core.workflow.collaboration.store
    const modules = this.modules(cardProjectId(card))
    const repos = this.repos(cardProjectId(card))
    const ids = plan && card.id === plan.featureId ? plan.cardIds : card.repoScope?.length ? [card.id] : []
    return ids
      .flatMap((id) => {
        const task = this.repo.getCard(id)
        if (!task) return []
        const flow = store.state(id)
        const last = this.repo.listExecutions(id)[0]
        const check =
          store.latest<{ command: string; exitCode: number }>(id, 'module-verification') ??
          store.latest<{ command: string; exitCode: number }>(id, 'verification')
        const result = store.latest<{ message: string }>(id, 'integration')
        return modules
          .filter((m) => task.repoScope?.includes(m.id))
          .map((m) => ({
            id,
            repo: repos.find((r) => r.id === m.repoId)?.name ?? '',
            module: m.name,
            role: m.role,
            owners: m.owners,
            number: task.cardNumber,
            branch: flow?.branch ?? task.gitBranch,
            head: flow?.head,
            phase: flow?.phase,
            note: flow?.note,
            execution: last ? last.adapterType + ' · ' + last.status : '',
            verification:
              result?.message ?? (check ? check.command + ' · ' + (check.exitCode === 0 ? '通过' : '失败') : ''),
            order: plan ? plan.releaseOrder.indexOf(m.id) + 1 : 0,
          }))
      })
      .sort((a, b) => a.order - b.order)
  }
  async launch(plan: SystemPlan) {
    const { workflow } = this.core
    for (const id of plan.cardIds) {
      const card = this.repo.getCard(id)
      if (card?.columnKey !== 'ready' || card.type === 'integration') continue
      await workflow.move(id, {
        toColumnKey: 'dev',
        gitIsolation: 'worktree',
        gitGranularity: 'task',
        gitBranch: 'card/' + card.cardNumber,
        requestId: 'system-run:' + randomUUID(),
        triggeredBy: 'automatic',
      })
    }
  }
  private integrating = new Set<string>()
  async integrate(card: Card, mode?: 'local' | 'remote' | 'hybrid'): Promise<{ status: string; message: string }> {
    const { workflow, cards } = this.core
    const store = workflow.collaboration.store
    invariant(
      card.type === 'integration' && card.columnKey === 'dev' && !this.integrating.has(card.id),
      'conflict',
      '联调卡未就绪',
    )
    invariant(
      store.deps(card.id).every((id) => store.state(id)?.phase === 'merged'),
      'conflict',
      '请先完成所有依赖任务',
    )
    this.integrating.add(card.id)
    try {
      store.put(card.id, { phase: 'running', since: Date.now() })
      const report = await runIntegration(this.core, card, undefined, mode)
      if (!this.db.open) return report
      if (report.status === 'passed') {
        this.repo.transaction(() => {
          cards.move(card.id, { toColumnKey: 'test', requestId: randomUUID(), triggeredBy: 'automatic' })
          cards.move(card.id, { toColumnKey: 'release', requestId: randomUUID(), triggeredBy: 'automatic' })
          store.put(card.id, { phase: 'merged', since: Date.now(), note: report.message })
        })
      } else
        store.put(card.id, {
          phase: report.status === 'waiting' ? 'waiting' : 'blocked',
          since: Date.now(),
          note: report.message,
        })
      this.core.comments.add(card.id, report.message, 'system')
      return report
    } catch (error) {
      if (this.db.open) store.put(card.id, { phase: 'blocked', since: Date.now(), note: String(error) })
      throw error
    } finally {
      this.integrating.delete(card.id)
      if (this.db.open) store.emit(card.id)
    }
  }
  async advance(card: Card) {
    const plan = this.plan(card)
    if (!plan || plan.featureId === card.id) return
    const tasks = plan.cardIds.map((id) => this.repo.getCard(id))
    const test = tasks.find((t) => t?.type === 'integration' && t.columnKey === 'ready')
    if (
      test?.columnKey === 'ready' &&
      tasks.every(
        (t) => t && (t.id === test.id || this.core.workflow.collaboration.store.state(t.id)?.phase === 'merged'),
      )
    ) {
      await this.core.workflow.move(test.id, {
        toColumnKey: 'dev',
        requestId: 'integration:' + randomUUID(),
        triggeredBy: 'automatic',
      })
    }
  }
  async action(id: string, action: string, input: Input = {}): Promise<unknown> {
    const project = this.project(id)
    if (action === 'state') return this.state(id)
    invariant(project.status === 'active', 'conflict', '项目已暂停')
    if (action === 'attribute') {
      const feature = this.repo.getCard(required(input.featureId, '功能卡'))
      invariant(feature?.projectId === id && feature.columnKey === 'dev', 'conflict', '功能不在开发中')
      const plan = this.plan(feature)
      const store = this.core.workflow.collaboration.store
      const failed = plan?.cardIds
        .map((key) => this.repo.getCard(key))
        .find((c) => c?.type === 'integration' && c.columnKey === 'dev' && store.state(c.id)?.phase === 'blocked')
      invariant(plan?.featureId === feature.id && failed, 'conflict', '未找到失败的联调卡')
      const report = store.latest<{ message: string; moduleId?: string }>(failed.id, 'integration')
      invariant(report, 'conflict', '缺少联调报告')
      if (report.moduleId && plan.modules.includes(report.moduleId))
        return { moduleId: report.moduleId, feedback: report.message }
      const modules = this.modules(id)
        .filter((m) => plan.modules.includes(m.id))
        .map(({ id, name, role }) => ({ id, name, role }))
      const result = await this.core.workflow.launchWorker(
        feature.id,
        '只读分析联调失败原因，从候选模块中选择责任模块。输出 JSON {"moduleId":"模块 ID","feedback":"依据与返工建议"}，不得修改代码。\n' +
          wrapUntrustedData(
            'integration',
            JSON.stringify({
              modules,
              message: report.message.slice(0, 3000),
              evidence: typeof input.evidence === 'string' ? input.evidence.slice(0, 3000) : '',
            }),
          ),
        {},
        { id: randomUUID(), role: 'master', readOnly: true },
        120000,
      )
      invariant(result.exitCode === 0, 'conflict', '归因失败，请手工指定返工模块')
      let suggestion: Input
      try {
        suggestion = JSON.parse(result.summary.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''))
      } catch {
        throw new DomainError('validation', '归因格式无效，请手工指定返工模块')
      }
      const moduleId = required(suggestion?.moduleId, '模块')
      invariant(plan.modules.includes(moduleId), 'validation', '归因模块不在本次计划内')
      return { moduleId, feedback: required(suggestion.feedback, '返工要求') }
    }
    if (action === 'rework') {
      const feature = this.repo.getCard(required(input.featureId, '功能卡'))
      invariant(feature?.projectId === id && feature.columnKey === 'dev', 'conflict', '功能不在开发中')
      const plan = this.plan(feature)
      const moduleId = required(input.moduleId, '返工模块')
      invariant(
        plan?.featureId === feature.id && plan.modules.includes(moduleId),
        'conflict',
        '功能范围发生变化或已在返工',
      )
      const store = this.core.workflow.collaboration.store
      const retry = plan.cardIds
        .map((key) => this.repo.getCard(key))
        .find(
          (c) =>
            c?.type === 'integration' &&
            c.columnKey === 'dev' &&
            !c.archivedAt &&
            ['blocked', 'waiting'].includes(store.state(c.id)?.phase ?? ''),
        )
      invariant(
        this.planReady({ ...plan, cardIds: plan.cardIds.filter((key) => key !== retry?.id) }),
        'conflict',
        '请先处理尚未合并的任务',
      )
      return this.repo.transaction(() => {
        const changes = this.core.cards.create({
          projectId: id,
          type: 'task',
          title: ('联调返工 · ' + feature.title).slice(0, 240),
          sourceCardId: feature.id,
          body: required(input.feedback, '返工要求'),
          tags: ['跨仓库', '联调返工'],
          columnKey: 'ready',
          versionCardId: feature.versionCardId,
          repoScope: [moduleId],
        })
        const test = retry
          ? this.core.cards.move(retry.id, { toColumnKey: 'ready', requestId: randomUUID(), triggeredBy: 'automatic' })
              .card
          : this.core.cards.create({
              projectId: id,
              type: 'integration',
              title: ('重新联调 · ' + feature.title).slice(0, 240),
              sourceCardId: feature.id,
              repoScope: plan.affectedModules ?? plan.modules,
              tags: ['跨仓库', '重新联调'],
              columnKey: 'ready',
              versionCardId: feature.versionCardId,
            })
        store.dependencies(test.id, {
          requestId: randomUUID(),
          expectedUpdatedAt: test.updatedAt,
          dependencies: [...store.deps(test.id), changes.id],
        })
        const plans = this.plans(id).map((p) =>
          p.featureId === feature.id ? { ...p, cardIds: [...p.cardIds, changes.id, ...(retry ? [] : [test.id])] } : p,
        )
        this.repo.setSetting('system.plans:' + id, JSON.stringify(plans))
        return changes
      })
    }
    if (action === 'owners') return this.owners(id, required(input.repoId, '仓库'))
    if (action === 'split' || action === 'impact') {
      const ids = input.modules
      invariant(
        Array.isArray(ids) && ids.length > 0 && ids.every((k) => typeof k === 'string'),
        'validation',
        '请选择模块',
      )
      const modules = affectedModules(this.core, id, ids)
      if (action === 'impact') return modules
      if (input.expectedImpact !== undefined) {
        const expected = input.expectedImpact
        invariant(Array.isArray(expected) && expected.length === modules.length && modules.every(m => expected.includes(m)),
          'conflict', '影响范围已变化，请重新分析后确认')
      }
      return this.split(id, input, modules)
    }
    if (action === 'start' || action === 'integrate') {
      const card = this.repo.getCard(required(input.cardId, '卡片'))
      invariant(card?.projectId === id, 'not_found', '卡片不存在')
      if (action === 'start') {
        const plan = this.plan(card)
        invariant(plan?.featureId === card.id, 'validation', '请先按仓库拆分')
        if (card.columnKey === 'ready')
          await this.core.workflow.move(card.id, { toColumnKey: 'dev', requestId: randomUUID() })
        else {
          invariant(card.columnKey === 'dev', 'conflict', '功能卡不在开发中')
          await this.launch(plan)
        }
        return plan
      }
      invariant(card.type === 'integration', 'validation', '请选择联调卡')
      const mode = input.mode
      invariant(
        mode === undefined || mode === 'local' || mode === 'remote' || mode === 'hybrid',
        'validation',
        '联调模式无效',
      )
      if (card.columnKey === 'ready')
        return this.core.workflow.move(card.id, { toColumnKey: 'dev', requestId: randomUUID() }, mode)
      return this.integrate(card, mode)
    }
    if (action.startsWith('regression.')) return regressionAction(this.core, id, action.slice(11), input)
    if (action.startsWith('integration.') || action.startsWith('refactor.')) {
      const fn = action.startsWith('refactor.') ? refactorAction : integrationAction
      const result = await fn(this.core, id, action.slice(action.indexOf('.') + 1), input)
      if (!action.endsWith('.state')) this.core.workflow.collaboration.wake(id)
      return result
    }
    return this.configure(id, action, input)
  }
}

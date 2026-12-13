import type { Card } from '../domain/card.js'
import { wrapUntrustedData } from './knowledge-service.js'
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
import { invariant } from '../domain/errors.js'
import {
  MODULE_ROLES,
  type SystemRepo,
  type SystemModule,
  type SystemState,
  type SystemPlan,
} from '../domain/system.js'
import { GitService } from './git-service.js'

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
      if (action === 'saveRepo') this.saveRepo(id, input)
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
  prompt(card: Card) {
    if (!card.repoScope?.length) return ''
    const modules = this.modules(card.projectId).filter((m) => card.repoScope!.includes(m.id))
    return wrapUntrustedData(
      'module-scope',
      JSON.stringify(modules.map((m) => ({ name: m.name, role: m.role, subPath: m.subPath, owners: m.owners }))),
    )
  }

  route(card: Card) {
    return card.repoScope?.length ? this.modules(card.projectId).find((m) => m.id === card.repoScope![0]) : undefined
  }
}

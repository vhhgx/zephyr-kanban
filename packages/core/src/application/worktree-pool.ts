import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import type { Project } from '../domain/project.js'
import type { CollaborationStore } from './collaboration-store.js'
import { GitService } from './git-service.js'
import type { Config } from './collaboration-config.js'
import { command, git, head, read } from './verification.js'
import { environmentProblem, installArgs, withCheckCapacity } from './verification-policy.js'
import { invariant } from '../domain/errors.js'
import { worktreesDirectoryFor } from './project-layout.js'
import { assertGitIdle, assertNoLaunch } from './git/runner.js'

const lockFiles = ['pnpm-lock.yaml', 'npm-shrinkwrap.json', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb']

interface Slot {
  path: string
  project_id: string
  state: 'leased' | 'idle' | 'broken' | 'dirty' | 'preview'
  card_id: string | null
  branch: string | null
  pooled: number
  heartbeat: number
  lock_hash: string | null
}
export class WorktreePool {
  readonly git = new GitService()
  private beats = new Map<string, NodeJS.Timeout>()
  constructor(private store: CollaborationStore) {}
  close() {
    for (const timer of this.beats.values()) clearInterval(timer)
    this.beats.clear()
  }

  list(project: string) {
    return this.store.db
      .prepare('SELECT * FROM collaboration_slots WHERE project_id=? ORDER BY path')
      .all(project) as Slot[]
  }

  // 同一看板可以绑定多个独立仓库，空闲槽位只能在原仓库复用。
  private slots(project: Project) {
    const root = resolve(worktreesDirectoryFor(project.path))
    return this.list(project.id).filter((slot) => dirname(resolve(slot.path)) === root)
  }

  private path(project: Project, prefix: string) {
    const dir = worktreesDirectoryFor(project.path)
    invariant(!lstatSync(dirname(dir), { throwIfNoEntry:false })?.isSymbolicLink(), 'validation', '工作树父目录不能是符号链接')
    mkdirSync(dir, { recursive: true })
    invariant(realpathSync(dir) === worktreesDirectoryFor(realpathSync(project.path)), 'validation', '工作树目录不能是符号链接')
    const common = resolve(project.path, git(project.path, 'rev-parse', '--git-common-dir'))
    const exclude = join(common, 'info', 'exclude')
    mkdirSync(join(common, 'info'), { recursive: true })
    const rules = read(exclude).split(/\r?\n/)
    const missing = ['/.zephyr/worktrees/', '/.zephyr/profile/local.yaml'].filter((x) => !rules.includes(x))
    if (missing.length) appendFileSync(exclude, '\n' + missing.join('\n') + '\n')
    return join(dir, prefix + '-' + randomUUID().slice(0, 10))
  }

  detached(project: Project, ref: string, preview?: string | null) {
    assertGitIdle(project.path)
    const path = this.path(project, preview !== undefined ? 'test' : 'ro')
    git(project.path, 'worktree', 'add', '--detach', path, head(project.path, ref))
    if (preview !== undefined)
      this.store.db
        .prepare("INSERT INTO collaboration_slots VALUES(?,?,'preview',?,?,?,NULL,0)")
        .run(path, project.id, ref, preview, this.store.now())
    return path
  }

  releasePreviews(project: Project, ids?: string[]) {
    for (const slot of this.slots(project)) {
      if (slot.state !== 'preview' || !slot.card_id || (ids && !ids.includes(slot.card_id))) continue
      try {
        this.clean(project, slot.path)
      } catch {
        this.store.comments.add(slot.card_id, '验收检出包含改动或正被使用，已保留 ' + slot.path, 'system')
      }
    }
  }

  freeDetached(project: Project, path: string) {
    invariant(
      this.git.currentBranch(path) === null && !git(path, 'status', '--porcelain'),
      'conflict',
      '临时检出存在改动，已保留',
    )
    invariant(
      git(path, 'branch', '--contains', 'HEAD')
        .split('\n')
        .some((x) => x && !x.startsWith('*')),
      'conflict',
      '临时提交未合并',
    )
    this.git.removeWorktree(project.path, path)
    this.store.db.prepare('DELETE FROM collaboration_slots WHERE path=?').run(path)
  }

  warm(project: Project, cfg: Config) {
    const current = this.slots(project).filter((s) => s.pooled)
    for (let i = current.length; i < cfg.poolSize; i++) {
      const path = this.detached(project, project.devBranch ?? this.git.defaultBase(project.path) ?? 'HEAD')
      this.store.db
        .prepare("INSERT INTO collaboration_slots VALUES(?,?,'idle',NULL,NULL,?,NULL,1)")
        .run(path, project.id, this.store.now())
    }
  }

  clean(project: Project, path?: string) {
    for (const slot of this.slots(project)) {
      if (path && slot.path !== path) continue
      // Launcher previews have no owner card and may contain a temporary
      // integration commit. Only their explicit, version-checked release may remove them.
      if (slot.state === 'preview' && !slot.card_id) {
        invariant(!path, 'conflict', '请在项目启动器中移除验收工作树')
        continue
      }
      assertNoLaunch(slot.path)
      invariant(slot.state !== 'leased', 'conflict', '槽位正在使用')
      if (!existsSync(slot.path)) {
        git(project.path, 'worktree', 'prune')
        this.store.db.prepare('DELETE FROM collaboration_slots WHERE path=?').run(slot.path)
      } else if (slot.state === 'dirty') {
        invariant(
          !git(slot.path, 'status', '--porcelain') && slot.branch && this.git.currentBranch(slot.path) === slot.branch,
          'conflict',
          '槽位仍有改动',
        )
        git(slot.path, 'switch', '--detach', head(slot.path))
        this.freeDetached(project, slot.path)
      } else this.freeDetached(project, slot.path)
    }
  }

  async lease(
    project: Project,
    id: string,
    branch: string,
    base: string,
    cfg: Config,
    signal: AbortSignal,
    temporary = false,
  ) {
    signal.throwIfAborted()
    this.git.assertValidBranch(branch)
    this.git.assertValidBranch(base)
    if (cfg.poolSize && !temporary) this.warm(project, cfg)
    let chosen: Slot | undefined
    let slots = this.slots(project)
    while (
      !temporary &&
      cfg.poolSize &&
      cfg.exhausted !== 'temporary' &&
      !slots.some((slot) => slot.state === 'idle' && (!slot.branch || slot.branch === branch)) &&
      slots.some((slot) => slot.pooled && slot.state === 'leased' && slot.branch !== branch)
    ) {
      await sleep(100, undefined, { signal })
      slots = this.slots(project)
    }
    invariant(
      !slots.some((s) => s.branch === branch && ['dirty', 'leased', 'broken'].includes(s.state)),
      'conflict',
      '分支已被占用或需要人工清理',
    )
    for (const slot of slots) {
      // 非池化的批次槽位在两项之间脱离分支，仅允许同一批次取回。
      if (slot.state !== 'idle' || (slot.branch ? slot.branch !== branch : temporary || !cfg.poolSize)) continue
      try {
        if (
          git(slot.path, 'status', '--porcelain') ||
          this.git.currentBranch(slot.path) ||
          !git(slot.path, 'branch', '--contains', 'HEAD')
            .split('\n')
            .some((x) => x && !x.startsWith('*'))
        ) {
          this.store.db.prepare("UPDATE collaboration_slots SET state='dirty' WHERE path=?").run(slot.path)
          continue
        }
      } catch {
        this.store.db.prepare("UPDATE collaboration_slots SET state='broken' WHERE path=?").run(slot.path)
        continue
      }
      chosen = slot
      break
    }
    invariant(temporary || !cfg.poolSize || chosen || cfg.exhausted === 'temporary', 'conflict', '无可用工作树槽位')
    const path = chosen?.path ?? this.path(project, 'task')
    if (chosen) {
      invariant(
        this.store.db
          .prepare(
            "UPDATE collaboration_slots SET state='leased',card_id=?,branch=?,heartbeat=? WHERE path=? AND state='idle'",
          )
          .run(id, branch, this.store.now(), path).changes,
        'conflict',
        '槽位已被租用',
      )
    } else
      this.store.db
        .prepare("INSERT INTO collaboration_slots VALUES(?,?,'leased',?,?,?,NULL,0)")
        .run(path, project.id, branch, id, this.store.now())
    try {
      const exists = this.git.branchExists(project.path, branch)
      if (chosen) git(path, 'switch', ...(exists ? [branch] : ['-c', branch, base]))
      else git(project.path, 'worktree', 'add', ...(exists ? [path, branch] : ['-b', branch, path, base]))
      const beat = setInterval(
        () =>
          this.store.db.prepare('UPDATE collaboration_slots SET heartbeat=? WHERE path=?').run(this.store.now(), path),
        15000,
      )
      beat.unref()
      this.beats.set(path, beat)
      await this.prepareDependencies(project, id, path, cfg, signal)
      return path
    } catch (error) {
      this.release(project, path)
      throw error
    }
  }

  async prepareDependencies(project: Project, id: string, path: string, cfg: Config,
    signal: AbortSignal, changed?: string[]) {
    if (!cfg.install || (changed && (cfg.refreshLock !== 'changed' || !changed.some(file => lockFiles.includes(file))))) return
    const slot = this.slots(project).find(s => s.path === path && s.state === 'leased' && s.card_id === id)
    if (!slot) return
    const lock = lockFiles.find(file => existsSync(join(path, file)))
    if (!lock || (changed && !changed.includes(lock))) return
    const file = join(path, lock)
    invariant(lstatSync(file).isFile(), 'validation', '锁文件必须是仓库内的普通文件')
    const hash = createHash('sha256').update(lock).update(readFileSync(file)).digest('hex')
    if (hash === slot.lock_hash && (changed || existsSync(join(path, 'node_modules')))) return
    const manager = lock === 'package-lock.json' ? 'npm' : lock.split(/[.-]/)[0]!
    const result = await withCheckCapacity(cfg, signal, () => command(
      path, manager, installArgs(manager, cfg.installPolicy, existsSync(join(path, 'pnpm-workspace.yaml'))),
      cfg.commandSeconds, signal,
    ))
    this.store.record(id, 'install', { ...result, lock, event: changed ? 'lock_changed' : 'lease' })
    this.store.saveMeasurements(project.id, cfg.sampleSize)
    invariant(result.exitCode === 0, 'unavailable', '安装依赖失败 · ' +
      (environmentProblem(result.fragment) ?? '请检查包管理器和安装日志') + '\n' + result.fragment)
    this.store.db.prepare('UPDATE collaboration_slots SET lock_hash=? WHERE path=?').run(hash, path)
  }

  release(project: Project, path: string, retainForBatch = false) {
    const slot = this.slots(project).find((x) => x.path === path)
    if (!slot || slot.state !== 'leased') return
    clearInterval(this.beats.get(path))
    this.beats.delete(path)
    try {
      invariant(
        !git(path, 'status', '--porcelain') &&
          this.git.currentBranch(path) === slot.branch &&
          slot.branch &&
          head(path) === head(project.path, slot.branch),
        'conflict',
        '工作区有未保存改动',
      )
      if (slot.pooled || retainForBatch) {
        git(path, 'switch', '--detach', head(path))
        this.store.db
          .prepare("UPDATE collaboration_slots SET state='idle',card_id=NULL,branch=? WHERE path=?")
          .run(retainForBatch ? slot.branch : null, path)
      } else {
        this.git.removeWorktree(project.path, path)
        this.store.db.prepare('DELETE FROM collaboration_slots WHERE path=?').run(path)
      }
      this.store.db
        .prepare('UPDATE cards SET worktree_path=NULL WHERE project_id=? AND worktree_path=?')
        .run(project.id, path)
    } catch {
      this.store.db
        .prepare('UPDATE collaboration_slots SET state=? WHERE path=?')
        .run(existsSync(path) ? 'dirty' : 'broken', path)
      if (slot.card_id) this.store.comments.add(slot.card_id, '工作区未能安全归还，已保留 ' + path, 'system')
    }
  }

  recover(project: Project) {
    this.releasePreviews(project)
    for (const slot of this.slots(project)) {
      if (slot.state !== 'leased' || !slot.card_id) continue
      const state = this.store.state(slot.card_id)
      try {
        // SQL 快照可能早于临时工作树的正常归还。只有完整提交已在分支上且 Git
        // 也不再登记该路径时，才可丢弃过期的租约并为中断的 L3 重新租用。
        if (
          state?.phase === 'verified' &&
          slot.branch &&
          !existsSync(slot.path) &&
          state.head === head(project.path, slot.branch) &&
          !git(project.path, 'worktree', 'list', '--porcelain', '-z')
            .split('\0')
            .includes('worktree ' + slot.path)
        ) {
          this.store.db.prepare('DELETE FROM collaboration_slots WHERE path=?').run(slot.path)
          this.store.db
            .prepare('UPDATE cards SET worktree_path=NULL WHERE project_id=? AND worktree_path=?')
            .run(project.id, slot.path)
          continue
        }
        if (
          state &&
          this.git.currentBranch(slot.path) === slot.branch &&
          this.git.commitAll(slot.path, 'WIP ' + slot.card_id)
        ) {
          state.wip = head(slot.path)
          this.store.put(slot.card_id, state)
        }
      } catch {
        /* release 保留脏工作区 */
      }
      this.release(project, slot.path)
    }
  }
}

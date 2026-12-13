import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import type { Project } from '../domain/project.js'
import type { CollaborationStore } from './collaboration-store.js'
import { GitService } from './git-service.js'
import { digest, type Config } from './collaboration-config.js'
import { command, git, head, read } from './verification.js'
import { invariant } from '../domain/errors.js'
import { worktreesDirectoryFor } from './project-layout.js'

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
    mkdirSync(dir, { recursive: true })
    const common = resolve(project.path, git(project.path, 'rev-parse', '--git-common-dir'))
    const exclude = join(common, 'info', 'exclude')
    mkdirSync(join(common, 'info'), { recursive: true })
    const rules = read(exclude).split(/\r?\n/)
    const missing = ['/.zephyr/worktrees/', '/.zephyr/profile/local.yaml'].filter((x) => !rules.includes(x))
    if (missing.length) appendFileSync(exclude, '\n' + missing.join('\n') + '\n')
    return join(dir, prefix + '-' + randomUUID().slice(0, 10))
  }

  detached(project: Project, ref: string, preview?: string) {
    const path = this.path(project, preview ? 'test' : 'ro')
    git(project.path, 'worktree', 'add', '--detach', path, head(project.path, ref))
    if (preview)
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
      !slots.some((slot) => slot.state === 'idle') &&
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
      if (temporary || !cfg.poolSize || slot.state !== 'idle') continue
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
      const lock = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock'].find((x) =>
        existsSync(join(path, x)),
      )
      if (cfg.install && lock) {
        const hash = digest(read(join(path, lock)))
        if (hash !== chosen?.lock_hash) {
          const manager = lock === 'package-lock.json' ? 'npm' : lock.split(/[.-]/)[0]!
          const result = await command(
            path,
            manager,
            manager === 'npm' ? ['ci'] : ['install', '--frozen-lockfile'],
            cfg.commandSeconds,
            signal,
          )
          this.store.record(id, 'install', result)
          this.store.saveMeasurements(project.id, cfg.sampleSize)
          invariant(result.exitCode === 0, 'unavailable', '安装依赖失败 ' + result.fragment)
          this.store.db.prepare('UPDATE collaboration_slots SET lock_hash=? WHERE path=?').run(hash, path)
        }
      }
      return path
    } catch (error) {
      this.release(project, path)
      throw error
    }
  }

  release(project: Project, path: string) {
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
      if (slot.pooled) {
        git(path, 'switch', '--detach', head(path))
        this.store.db
          .prepare("UPDATE collaboration_slots SET state='idle',card_id=NULL,branch=NULL WHERE path=?")
          .run(path)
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

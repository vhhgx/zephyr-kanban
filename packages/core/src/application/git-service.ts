import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Card } from '../domain/card.js'
import { DomainError } from '../domain/errors.js'
import { isValidRefName, suggestBranchName, worktreeSlug, ZEPHYR_DIR, WORKTREES_SUBDIR } from '../domain/git.js'
import { worktreesDirectoryFor } from './project-layout.js'

export interface GitInfo {
  readonly isRepo: boolean
  readonly currentBranch: string | null
  readonly defaultBase: string | null
  readonly devBranch?: string | null
}

interface GitResult {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

const GITIGNORE_ENTRY = `${ZEPHYR_DIR}/${WORKTREES_SUBDIR}/`
/** 旧版目录名遗留的 .gitignore 行 → 现名，用于原地归一化。 */
const GITIGNORE_RENAMES: Readonly<Record<string, string>> = {
  '.kanflow/worktrees/': GITIGNORE_ENTRY,
  '.kanflow/': `${ZEPHYR_DIR}/`,
  '.kanflow': ZEPHYR_DIR,
}
/** 命中任一条即视为工作树目录已被忽略。 */
const GITIGNORE_COVERING = new Set([
  GITIGNORE_ENTRY,
  `${ZEPHYR_DIR}/${WORKTREES_SUBDIR}`,
  ZEPHYR_DIR,
  `${ZEPHYR_DIR}/`,
])

/**
 * 项目仓库的 Git 操作集。全部通过 git CLI 完成，不引入原生依赖。
 * 工作树统一放在 <repo>/.zephyr/worktrees/<branch-slug>/，并把该目录
 * 追加进项目 .gitignore，避免嵌套仓库污染主工作区的 git status。
 */
export class GitService {
  isRepo(path: string): boolean {
    return this.git(['rev-parse', '--is-inside-work-tree'], path).stdout.trim() === 'true'
  }

  currentBranch(path: string): string | null {
    const result = this.git(['rev-parse', '--abbrev-ref', 'HEAD'], path)
    const branch = result.stdout.trim()
    return result.status === 0 && branch !== '' && branch !== 'HEAD' ? branch : null
  }

  /** 基线分支：origin/HEAD 指向 > main > master > 当前分支。 */
  defaultBase(path: string): string | null {
    const originHead = this.git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], path)
    if (originHead.status === 0 && originHead.stdout.trim() !== '') {
      return originHead.stdout.trim().replace(/^origin\//, '')
    }
    for (const candidate of ['main', 'master']) {
      if (this.branchExists(path, candidate)) return candidate
    }
    return this.currentBranch(path)
  }

  branchExists(path: string, branch: string): boolean {
    return this.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], path).status === 0
  }

  /** 本地分支清单（含最后一次提交摘要），供项目 Git 面板选择基线/主分支。 */
  listBranches(path: string): readonly { name: string; head: string; subject: string }[] {
    const result = this.git(['for-each-ref', '--format=%(refname:short)%09%(objectname:short)%09%(subject)', 'refs/heads'], path)
    if (result.status !== 0) return []
    return result.stdout.split(/\r?\n/).flatMap(line => {
      const [name, head, subject] = line.split('\t')
      return name === undefined || name === '' ? [] : [{ name, head: head ?? '', subject: subject ?? '' }]
    })
  }

  /** 基于指定基线创建本地分支（不切换当前工作区）。 */
  createBranch(repoPath: string, branch: string, base?: string): void {
    const trimmed = branch.trim()
    this.assertValidBranch(trimmed)
    // 基线同样要过格式校验：它会作为 argv 直接交给 git，`-` 开头的值会被当成选项解析。
    const baseRef = base?.trim() ?? ''
    if (baseRef !== '') this.assertValidBranch(baseRef)
    if (this.branchExists(repoPath, trimmed)) {
      throw new DomainError('conflict', '分支已存在', { branch: trimmed })
    }
    const result = this.git(['branch', trimmed, baseRef !== '' ? baseRef : this.defaultBase(repoPath) || 'HEAD'], repoPath)
    if (result.status !== 0) {
      throw new DomainError('conflict', `创建分支失败：${result.stderr.trim() || result.stdout.trim()}`, { branch: trimmed })
    }
  }

  /** 工作树分支相对目标分支的领先提交数（用于面板展示待合并体量）。 */
  aheadCount(worktreePath: string, branch: string, target: string): number {
    const result = this.git(['rev-list', '--count', `${target}..${branch}`], worktreePath)
    const count = Number.parseInt(result.stdout.trim(), 10)
    return Number.isFinite(count) ? count : 0
  }

  /** 合并冲突干跑：返回是否会冲突（不落地任何改动）。 */
  mergeWouldConflict(repoPath: string, branch: string, target: string): boolean {
    const result = this.git(['merge-tree', '--write-tree', target, branch], repoPath)
    // merge-tree 输出首行为 tree oid；冲突时首行为全 0 且退出码非 0。
    return result.status !== 0 || /^0{40}/m.test(result.stdout.split(/\r?\n/)[0] ?? '')
  }

  /** 把分支以 --no-ff 合并进目标分支（要求已跟踪文件无未提交改动）。 */
  mergeBranch(repoPath: string, branch: string, target: string): void {
    // -uno：未跟踪文件（如 .zephyr/knowledge/ 知识文档）不影响合并，不应阻塞自动合并。
    const dirty = this.git(['status', '--porcelain', '-uno'], repoPath)
    if (dirty.stdout.trim() !== '') {
      throw new DomainError('conflict', '项目工作区有未提交改动，无法自动合并', { path: repoPath })
    }
    const current = this.currentBranch(repoPath)
    if (current === null) throw new DomainError('conflict', '项目仓库处于游离 HEAD，无法自动合并', { path: repoPath })
    const checkout = current === target ? null : this.git(['checkout', target], repoPath)
    if (checkout !== null && checkout.status !== 0) {
      throw new DomainError('conflict', `切换目标分支失败：${checkout.stderr.trim()}`, { target })
    }
    try {
      const merge = this.git(['merge', '--no-ff', '--no-edit', branch], repoPath)
      if (merge.status !== 0) {
        this.git(['merge', '--abort'], repoPath)
        throw new DomainError('conflict', `合并冲突：${merge.stderr.trim() || merge.stdout.trim()}`, { branch, target })
      }
    } finally {
      if (current !== target) this.git(['checkout', current], repoPath)
    }
  }

  /** 删除工作树目录（有未提交改动时拒绝）。 */
  removeWorktree(repoPath: string, worktreePath: string): void {
    // 目录已被外部删除：清理 git 的注册信息即可（否则 git worktree list 一直留着悬空条目）。
    if (!this.worktreeExists(worktreePath)) {
      this.git(['worktree', 'prune'], repoPath)
      return
    }
    const dirty = this.git(['status', '--porcelain', '-uno'], worktreePath)
    if (dirty.status !== 0) {
      throw new DomainError('unavailable', `无法读取工作树状态：${dirty.stderr.trim() || 'git status 执行失败'}`, { worktreePath })
    }
    if (dirty.stdout.trim() !== '') {
      throw new DomainError('conflict', '工作树内有未提交改动，已保留', { worktreePath })
    }
    const result = this.git(['worktree', 'remove', worktreePath], repoPath)
    if (result.status !== 0) {
      throw new DomainError('conflict', `删除工作树失败：${result.stderr.trim() || result.stdout.trim()}`, { worktreePath })
    }
  }

  worktreeExists(worktreePath: string): boolean {
    return existsSync(join(worktreePath, '.git'))
  }

  /** 工作树状态：目录是否还在、是否有已跟踪文件的未提交改动（未跟踪文件不算脏）。 */
  worktreeStatus(worktreePath: string): { exists: boolean; dirty: boolean } {
    if (!this.worktreeExists(worktreePath)) return { exists: false, dirty: false }
    const dirty = this.git(['status', '--porcelain', '-uno'], worktreePath)
    return { exists: true, dirty: dirty.status === 0 && dirty.stdout.trim() !== '' }
  }

  /** 分支建议名：feat/ZK-<卡号>-<标题 slug>；标题无 ascii 片段时只用卡号。 */
  suggestBranch(card: Pick<Card, 'cardNumber' | 'title'>): string {
    return suggestBranchName(card)
  }

  worktreePathFor(repoPath: string, branch: string): string {
    return join(worktreesDirectoryFor(repoPath), worktreeSlug(branch))
  }

  /** 分支名格式校验：在写库/建树前统一调用，非法名称不得进入卡片。 */
  assertValidBranch(branch: string): void {
    if (!isValidRefName(branch)) {
      throw new DomainError('validation', '分支名不合法', { branch })
    }
  }

  /**
   * 创建（或复用）工作树并返回其绝对路径。
   * 目录已存在且是合法工作树 → 直接复用；分支已存在 → 挂载现有分支；
   * 否则从 base（缺省 defaultBase/HEAD）新建分支。
   */
  createWorktree(repoPath: string, branch: string, base?: string): string {
    const trimmed = branch.trim()
    this.assertValidBranch(trimmed)
    // 基线同样过格式校验（会被当成 argv 交给 git），显式基线优先于自动探测。
    const requestedBase = base?.trim() ?? ''
    if (requestedBase !== '') this.assertValidBranch(requestedBase)
    const worktreePath = this.worktreePathFor(repoPath, trimmed)
    if (this.worktreeExists(worktreePath)) return worktreePath
    mkdirSync(worktreesDirectoryFor(repoPath), { recursive: true })
    const baseRef = requestedBase !== '' ? requestedBase : this.defaultBase(repoPath) || 'HEAD'
    const args = this.branchExists(repoPath, trimmed)
      ? ['worktree', 'add', worktreePath, trimmed]
      : ['worktree', 'add', '-b', trimmed, worktreePath, baseRef]
    const result = this.git(args, repoPath)
    if (result.status !== 0) {
      throw new DomainError('conflict', `创建工作树失败：${result.stderr.trim() || result.stdout.trim()}`, { branch: trimmed, baseRef })
    }
    this.normalizeGitignore(repoPath)
    return worktreePath
  }

  /**
   * 把工作树目录写进 .gitignore，并把旧 `.kanflow` 行原地归一化为 `.zephyr`。
   * 迁移流程需要主动调用它（历史项目可能从未建过工作树，但 .gitignore 仍是旧行），
   * 此时传 `append: false`：只归一化既有旧行，不给从未配过工作树的项目凭空造 .gitignore。
   */
  normalizeGitignore(repoPath: string, options: { append?: boolean } = {}): void {
    const gitignore = join(repoPath, '.gitignore')
    const existing = existsSync(gitignore) ? readFileSync(gitignore, 'utf8') : ''
    // 旧行原地归一化，避免迁移后出现 .kanflow/worktrees/ 与 .zephyr/worktrees/ 双条目。
    let changed = false
    const content = existing.split('\n').map(line => {
      const eol = line.endsWith('\r') ? '\r' : ''
      const body = eol === '' ? line : line.slice(0, -1)
      const renamed = GITIGNORE_RENAMES[body.trim().replace(/^\/+/, '')]
      if (renamed === undefined) return line
      changed = true
      return `${renamed}${eol}`
    }).join('\n')
    const covered = content.split('\n').some(line => GITIGNORE_COVERING.has(line.trim().replace(/^\/+/, '')))
    if (covered) {
      if (changed) writeFileSync(gitignore, content)
      return
    }
    // 归一化后仍未被覆盖，且调用方要求只做归一化：不动用户的 .gitignore。
    if (options.append === false) return
    const prefix = content === '' || content.endsWith('\n') ? '' : '\n'
    writeFileSync(gitignore, `${content}${prefix}\n# zephyr-kanban 工作树目录\n${GITIGNORE_ENTRY}\n`)
  }

  /** 工作区是否有可提交的改动（含未跟踪文件——agent 新增的实现文件也要入提交）。 */
  hasChanges(path: string): boolean {
    const result = this.git(['status', '--porcelain'], path)
    return result.status === 0 && result.stdout.trim() !== ''
  }

  /**
   * 把工作区的全部改动（含未跟踪文件）提交为一次 commit。
   * 没有改动时静默跳过（返回 false），有改动则 add -A + commit（返回 true）。
   * 调用方负责保证 cwd 是该次执行的工作目录（工作树或项目根）。
   */
  commitAll(path: string, message: string): boolean {
    if (!this.hasChanges(path)) return false
    const add = this.git(['add', '-A'], path)
    if (add.status !== 0) {
      throw new DomainError('unavailable', `暂存改动失败：${add.stderr.trim() || add.stdout.trim()}`, { path })
    }
    const commit = this.git(['commit', '-m', message], path)
    if (commit.status !== 0) {
      throw new DomainError('unavailable', `提交失败：${commit.stderr.trim() || commit.stdout.trim()}`, { path })
    }
    return true
  }

  /** 工作树目录被移动后修复 git 注册（best-effort，失败不影响调用方）。 */
  repairWorktree(repoPath: string, worktreePath: string): boolean {
    return this.git(['worktree', 'repair', worktreePath], repoPath).status === 0
  }

  private git(args: readonly string[], cwd: string): GitResult {
    const result = spawnSync('git', [...args], { cwd, encoding: 'utf8', timeout: 15_000, windowsHide: true })
    if (result.error !== undefined) {
      throw new DomainError('unavailable', `git 不可用：${result.error.message}`)
    }
    return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
  }
}

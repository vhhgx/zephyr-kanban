import { assertGitIdle, assertNoLaunch, hasPendingOperation } from './git/runner.js'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { Card } from '../domain/card.js'
import { DomainError } from '../domain/errors.js'
import { isValidRefName, suggestBranchName, worktreeSlug, ZEPHYR_DIR, WORKTREES_SUBDIR } from '../domain/git.js'
import { worktreesDirectoryFor } from './project-layout.js'
import { parseGitStatusPaths } from './path-scope.js'

export interface GitInfo {
  readonly isRepo: boolean
  readonly unborn?: boolean
  readonly currentBranch: string | null
  readonly defaultBase: string | null
  readonly devBranch?: string | null
}

export type GitDiffScope = 'run' | 'working' | 'branch'
export type GitDiffFileStatus = 'M' | 'A' | 'D' | 'R' | '?'

export interface GitDiffFileSummary {
  readonly path: string
  readonly status: GitDiffFileStatus
  readonly additions: number
  readonly deletions: number
  readonly binary: boolean
}

export interface GitDiffSummary {
  readonly isRepo: boolean
  readonly branch: string | null
  readonly base: string | null
  readonly scope: GitDiffScope
  readonly files: readonly GitDiffFileSummary[]
  readonly totalAdditions: number
  readonly totalDeletions: number
}

export interface GitDiffFilePatch {
  readonly path: string
  readonly status: GitDiffFileStatus
  readonly patch: string
  readonly binary: boolean
  readonly truncated: boolean
}

const MAX_DIFF_BYTES = 200 * 1024

interface GitResult {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

/** 未跟踪的 `.zephyr/` 是 kanban 私有工作目录（知识库/工作树），不视为用户改动、agent 越界写入或待提交改动。 */
const ZEPHYR_UNTRACKED = /^\?\? (?:"?\.zephyr(?:\/|"|$))/
function stripZephyrUntracked(porcelain: string): string {
  return porcelain
    .split('\n')
    .filter(line => line.trim() !== '' && !ZEPHYR_UNTRACKED.test(line))
    .join('\n')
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
    // 首次提交前 HEAD 已指向分支，rev-parse 尚不能解析提交。
    const result = this.git(['symbolic-ref', '--quiet', 'HEAD'], path)
    const ref = result.stdout.trim()
    return result.status === 0 && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null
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
    assertGitIdle(repoPath)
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
    this.assertValidBranch(branch)
    this.assertValidBranch(target)
    const result = this.git(['rev-list', '--count', `${target}..${branch}`, '--'], worktreePath)
    const count = Number.parseInt(result.stdout.trim(), 10)
    return Number.isFinite(count) ? count : 0
  }

  /** 合并冲突干跑：返回是否会冲突（不落地任何改动）。 */
  mergeWouldConflict(repoPath: string, branch: string, target: string): boolean {
    this.assertValidBranch(branch)
    this.assertValidBranch(target)
    const result = this.git(['merge-tree', '--write-tree', target, branch], repoPath)
    // merge-tree 输出首行为 tree oid；冲突时首行为全 0 且退出码非 0。
    return result.status !== 0 || /^0{40}/m.test(result.stdout.split(/\r?\n/)[0] ?? '')
  }

  /** 目标与已验证提交必须仍和验收时一致。旧流程沿用 --no-ff。 */
  mergeBranch(repoPath: string, branch: string, target: string, choice?: import('./git/delivery.js').MergeChoice): void {
    assertGitIdle(repoPath)
    this.assertValidBranch(branch)
    this.assertValidBranch(target)
    // -uno：未跟踪文件（如 .zephyr/knowledge/ 知识文档）不影响合并，不应阻塞自动合并。
    const dirty = this.git(['status', '--porcelain', '-uno'], repoPath)
    if (dirty.status !== 0) {
      throw new DomainError('unavailable', `无法读取项目工作区状态：${dirty.stderr.trim() || 'git status 执行失败'}`, { path: repoPath })
    }
    if (dirty.stdout.trim() !== '') {
      throw new DomainError('conflict', '项目工作区有未提交改动，无法自动合并', { path: repoPath })
    }
    const current = this.currentBranch(repoPath)
    if (current === null) throw new DomainError('conflict', '项目仓库处于游离 HEAD，无法自动合并', { path: repoPath })
    const dir = this.git(['rev-parse', '--absolute-git-dir'], repoPath)
    if (dir.status !== 0 || hasPendingOperation(dir.stdout.trim())) {
      throw new DomainError('conflict', '请先完成主目录中进行的 Git 操作，再确认合并')
    }
    const checkRefs = () => {
      if (!choice) return
      const oid = (name: string) => this.git(['rev-parse', '--verify', 'refs/heads/' + name], repoPath).stdout.trim()
      if (choice.source !== branch || choice.target !== target || oid(branch) !== choice.sourceOid || oid(target) !== choice.targetOid)
        throw new DomainError('conflict', '分支在验证期间更新，请刷新后重新确认合并')
    }
    checkRefs()
    const switchTo = (name: string) => this.git(['switch', '--no-overwrite-ignore', '--no-guess', name], repoPath)
    const checkout = current === target ? null : switchTo(target)
    if (checkout !== null && checkout.status !== 0) {
      throw new DomainError('conflict', `切换目标分支失败：${checkout.stderr.trim()}`, { target })
    }
    try {
      checkRefs()
      if (this.currentBranch(repoPath) !== target) throw new DomainError('conflict', '当前分支已变化，请重新确认合并')
      const mode = choice?.method === 'ff-only' ? '--ff-only' : '--no-ff'
      const merge = this.git(['merge', mode, '--no-edit', '--no-autostash', '--no-overwrite-ignore', choice?.sourceOid ?? 'refs/heads/' + branch], repoPath)
      if (merge.status !== 0) {
        const mergeHead = this.git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], repoPath).stdout.trim()
        const source = choice?.sourceOid ?? this.git(['rev-parse', '--verify', 'refs/heads/' + branch], repoPath).stdout.trim()
        if (mergeHead && mergeHead === source) this.git(['merge', '--abort'], repoPath)
        throw new DomainError('conflict', `合并冲突：${merge.stderr.trim() || merge.stdout.trim()}`, { branch, target })
      }
    } finally {
      if (current !== target && (this.currentBranch(repoPath) !== target || switchTo(current).status !== 0)) {
        throw new DomainError('conflict', '未能恢复原分支 ' + current + '，请检查合并结果和工作区后再确认')
      }
    }
  }

  /** 删除工作树目录（有未提交改动时拒绝）。 */
  removeWorktree(repoPath: string, worktreePath: string): void {
    assertGitIdle(repoPath)
    assertNoLaunch(worktreePath)
    // 目录已被外部删除：清理 git 的注册信息即可（否则 git worktree list 一直留着悬空条目）。
    if (!this.worktreeExists(worktreePath)) {
      this.git(['worktree', 'prune'], repoPath)
      return
    }
    this.assertWorktreeInRepo(repoPath, worktreePath)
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
    assertGitIdle(repoPath)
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
    return result.status === 0 && stripZephyrUntracked(result.stdout).trim() !== ''
  }

  /** 工作树路径是否位于项目 `.zephyr/worktrees/` 目录下。 */
  isWorktreeInRepo(repoPath: string, worktreePath: string): boolean {
    const root = resolve(worktreesDirectoryFor(repoPath))
    const target = resolve(worktreePath)
    const rel = relative(root, target)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  }

  /** 校验工作树路径必须位于项目 `.zephyr/worktrees/` 目录下，防止越界删除/修复或参数注入。 */
  private assertWorktreeInRepo(repoPath: string, worktreePath: string): void {
    if (!this.isWorktreeInRepo(repoPath, worktreePath)) {
      throw new DomainError('validation', '工作树路径不在项目工作树目录内', { worktreePath })
    }
  }

  /**
   * 工作区改动的文件清单（含未跟踪）。用于编排写入范围的事后核对：
   * prompt 里的「只许改这些路径」不可信，必须按实际改动判定。
   * 非 git 仓库返回 null，调用方据此跳过核对。
   */
  changedPaths(path: string): readonly string[] | null {
    if (!this.isRepo(path)) return null
    const result = this.git(['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'], path)
    if (result.status !== 0) return null
    return parseGitStatusPaths(stripZephyrUntracked(result.stdout))
  }

  /**
   * 把工作区的全部改动（含未跟踪文件）提交为一次 commit。
   * 没有改动时静默跳过（返回 false），有改动则 add -A + commit（返回 true）。
   * 调用方负责保证 cwd 是该次执行的工作目录（工作树或项目根）。
   */
  commitAll(path: string, message: string): boolean {
    assertGitIdle(path)
    if (!this.hasChanges(path)) return false
    // 已跟踪文件（含已跟踪的 .zephyr 文件）照常暂存；未跟踪的 .zephyr/ 是 kanban 私有区，
    // 不随执行一起提交，否则切换分支时会把知识库文档从工作区带走。
    const tracked = this.git(['add', '-u'], path)
    if (tracked.status !== 0) {
      throw new DomainError('unavailable', `暂存改动失败：${tracked.stderr.trim() || tracked.stdout.trim()}`, { path })
    }
    const add = this.git(['add', '-A', '--', '.', `:(exclude)${ZEPHYR_DIR}`], path)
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
    assertGitIdle(repoPath)
    if (!this.isWorktreeInRepo(repoPath, worktreePath)) return false
    return this.git(['worktree', 'repair', worktreePath], repoPath).status === 0
  }

  /** 对脏文件做内容指纹，避免同一毫秒内的等长修改漏过范围核对。 */
  snapshotDirtyFingerprints(cwd: string, paths = this.changedPaths(cwd)): ReadonlyMap<string, string> {
    const map = new Map<string, string>()
    if (paths === null) return map
    for (const filePath of paths) {
      const abs = resolve(cwd, filePath)
      try {
        const info = lstatSync(abs, { bigint: true })
        const signature = info.isFile() && info.size <= 8_388_608n
          ? createHash('sha256').update(readFileSync(abs)).digest('hex')
          : String(info.size) + ':' + String(info.mtimeNs)
        map.set(filePath, signature)
      } catch {
        map.set(filePath, 'deleted')
      }
    }
    return map
  }

  /** 对比执行前后脏文件指纹，返回本次执行新增或发生内容变更的文件清单。 */
  diffFingerprints(before: ReadonlyMap<string, string>, cwd: string): readonly string[] {
    const after = this.snapshotDirtyFingerprints(cwd)
    const touched: string[] = []
    for (const [filePath, sig] of after.entries()) {
      if (before.get(filePath) !== sig) touched.push(filePath)
    }
    return touched.sort()
  }

  /**
   * 汇总工作区或相对基线分支的变更文件列表与增删行数统计。
   * - `working`：当前未提交改动（含已暂存 + 未暂存 + 未跟踪新文件）
   * - `branch`：`<base>...HEAD` 相对基线分支的累计提交改动
   * - `onlyPaths`：仅保留指定路径集合（用于「本次改动」精准视图）
   */
  diffSummary(
    cwd: string,
    options: { scope?: GitDiffScope; base?: string | null; onlyPaths?: readonly string[] | null } = {},
  ): GitDiffSummary {
    const requestedScope: GitDiffScope = options.scope === 'branch' ? 'branch' : options.scope === 'run' ? 'run' : 'working'
    const effectiveGitScope: 'working' | 'branch' = requestedScope === 'branch' ? 'branch' : 'working'
    if (!existsSync(cwd) || !this.isRepo(cwd)) {
      return { isRepo: false, branch: null, base: null, scope: requestedScope, files: [], totalAdditions: 0, totalDeletions: 0 }
    }
    const branch = this.currentBranch(cwd)
    const base = this.resolveDiffBase(cwd, options.base)
    const statusMap = new Map<string, GitDiffFileStatus>()
    const statsMap = new Map<string, { additions: number; deletions: number; binary: boolean }>()

    if (effectiveGitScope === 'branch' && base !== null) {
      const nameStatus = this.git(['-c', 'core.quotepath=false', 'diff', '--name-status', `${base}...HEAD`], cwd)
      if (nameStatus.status === 0) {
        for (const line of nameStatus.stdout.split(/\r?\n/)) {
          const parsed = parseNameStatusLine(line)
          if (parsed !== null) statusMap.set(parsed.path, parsed.status)
        }
      }
      const numstat = this.git(['-c', 'core.quotepath=false', 'diff', '--numstat', `${base}...HEAD`], cwd)
      if (numstat.status === 0) {
        for (const line of numstat.stdout.split(/\r?\n/)) {
          const parsed = parseNumstatLine(line)
          if (parsed !== null) statsMap.set(parsed.path, { additions: parsed.additions, deletions: parsed.deletions, binary: parsed.binary })
        }
      }
    } else {
      // working: 对比 HEAD（无提交时回退空树）+ 未跟踪文件
      const hasHead = this.git(['rev-parse', '--verify', 'HEAD'], cwd).status === 0
      const baseRef = hasHead ? 'HEAD' : '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
      const porcelain = this.git(['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-uall'], cwd)
      if (porcelain.status === 0) {
        for (const line of porcelain.stdout.split(/\r?\n/)) {
          if (line.length < 4) continue
          const code = line.slice(0, 2)
          let rawPath = line.slice(3).trim()
          if (rawPath.includes(' -> ')) rawPath = rawPath.split(' -> ').pop()!.trim()
          rawPath = unquoteGitPath(rawPath)
          if (rawPath === '') continue
          const st: GitDiffFileStatus = code === '??'
            ? '?'
            : code.includes('D')
              ? 'D'
              : code.includes('R')
                ? 'R'
                : code.includes('A')
                  ? 'A'
                  : 'M'
          statusMap.set(rawPath, st)
        }
      }
      const numstat = this.git(['-c', 'core.quotepath=false', 'diff', '--numstat', baseRef], cwd)
      if (numstat.status === 0) {
        for (const line of numstat.stdout.split(/\r?\n/)) {
          const parsed = parseNumstatLine(line)
          if (parsed !== null) statsMap.set(parsed.path, { additions: parsed.additions, deletions: parsed.deletions, binary: parsed.binary })
        }
      }
      // 未跟踪文件补算行数
      for (const [filePath, st] of statusMap.entries()) {
        if (st !== '?' || statsMap.has(filePath)) continue
        const abs = resolve(cwd, filePath)
        if (!isInsideDir(cwd, abs) || !existsSync(abs)) continue
        try {
          const info = statSync(abs)
          if (!info.isFile()) continue
          if (info.size > MAX_DIFF_BYTES) {
            statsMap.set(filePath, { additions: 0, deletions: 0, binary: false })
            continue
          }
          const buf = readFileSync(abs)
          const binary = buf.includes(0)
          const additions = binary ? 0 : buf.toString('utf8').split(/\r?\n/).length
          statsMap.set(filePath, { additions, deletions: 0, binary })
        } catch { /* ignore unreadable file */ }
      }
    }

    const onlySet = options.onlyPaths !== undefined && options.onlyPaths !== null
      ? new Set(options.onlyPaths.map(item => item.replace(/\\/g, '/').replace(/^\/+/, '')))
      : null
    const allPaths = new Set([...statusMap.keys(), ...statsMap.keys()])
    const filteredPaths = onlySet === null ? [...allPaths] : [...allPaths].filter(path => onlySet.has(path))
    const files: GitDiffFileSummary[] = filteredPaths.sort().map(path => {
      const stat = statsMap.get(path)
      return {
        path,
        status: statusMap.get(path) ?? 'M',
        additions: stat?.additions ?? 0,
        deletions: stat?.deletions ?? 0,
        binary: stat?.binary ?? false,
      }
    })
    const totalAdditions = files.reduce((sum, item) => sum + item.additions, 0)
    const totalDeletions = files.reduce((sum, item) => sum + item.deletions, 0)
    return { isRepo: true, branch, base, scope: requestedScope, files, totalAdditions, totalDeletions }
  }

  /** 读取单个文件的 unified diff patch（校验路径防止穿越，对未跟踪文件合成 + patch，超限截断）。 */
  diffFile(cwd: string, filePath: string, options: { scope?: GitDiffScope; base?: string | null } = {}): GitDiffFilePatch {
    const scope: 'working' | 'branch' = options.scope === 'branch' ? 'branch' : 'working'
    const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '').trim()
    if (normalized === '' || normalized.includes('\0') || normalized.split('/').includes('..')) {
      throw new DomainError('validation', '非法文件路径', { filePath })
    }
    const abs = resolve(cwd, normalized)
    if (!isInsideDir(cwd, abs)) {
      throw new DomainError('validation', '文件路径越界', { filePath })
    }
    const summary = this.diffSummary(cwd, options)
    const entry = summary.files.find(item => item.path === normalized)
    const status: GitDiffFileStatus = entry?.status ?? 'M'
    if (entry?.binary) {
      return { path: normalized, status, patch: '', binary: true, truncated: false }
    }
    if (scope === 'working' && status === '?') {
      if (!existsSync(abs)) return { path: normalized, status, patch: '', binary: false, truncated: false }
      const buf = readFileSync(abs)
      if (buf.includes(0)) return { path: normalized, status, patch: '', binary: true, truncated: false }
      const truncated = buf.byteLength > MAX_DIFF_BYTES
      const text = (truncated ? buf.subarray(0, MAX_DIFF_BYTES) : buf).toString('utf8')
      const lines = text.split(/\r?\n/)
      const header = [
        `diff --git a/${normalized} b/${normalized}`,
        `new file mode 100644`,
        `--- /dev/null`,
        `+++ b/${normalized}`,
        `@@ -0,0 +1,${lines.length} @@`,
      ]
      const patch = [...header, ...lines.map(line => `+${line}`)].join('\n')
      return { path: normalized, status, patch, binary: false, truncated }
    }

    const base = summary.base
    const args = scope === 'branch' && base !== null
      ? ['-c', 'core.quotepath=false', 'diff', '--no-color', '-U3', `${base}...HEAD`, '--', normalized]
      : [
          '-c', 'core.quotepath=false', 'diff', '--no-color', '-U3',
          this.git(['rev-parse', '--verify', 'HEAD'], cwd).status === 0 ? 'HEAD' : '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
          '--', normalized,
        ]
    const result = this.git(args, cwd)
    const raw = result.status === 0 ? result.stdout : ''
    const binary = /Binary files .* differ/.test(raw)
    if (binary) return { path: normalized, status, patch: '', binary: true, truncated: false }
    const truncated = Buffer.byteLength(raw, 'utf8') > MAX_DIFF_BYTES
    const patch = truncated ? raw.slice(0, MAX_DIFF_BYTES) : raw
    return { path: normalized, status, patch, binary: false, truncated }
  }

  private resolveDiffBase(cwd: string, requested?: string | null): string | null {
    const trimmed = requested?.trim() ?? ''
    if (trimmed !== '' && isValidRefName(trimmed) && this.branchExists(cwd, trimmed)) return trimmed
    return this.defaultBase(cwd)
  }

  private git(args: readonly string[], cwd: string): GitResult {
    const result = spawnSync('git', [...args], { cwd, encoding: 'utf8', timeout: 15_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
    if (result.error !== undefined) {
      throw new DomainError('unavailable', `git 不可用：${result.error.message}`)
    }
    return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
  }
}

function isInsideDir(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function unquoteGitPath(raw: string): string {
  if (raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  return raw
}

function parseNameStatusLine(line: string): { path: string; status: GitDiffFileStatus } | null {
  if (line.trim() === '') return null
  const parts = line.split('\t')
  const code = parts[0]?.trim() ?? ''
  const path = unquoteGitPath((parts[2] ?? parts[1] ?? '').trim())
  if (code === '' || path === '') return null
  const first = code[0]
  const status: GitDiffFileStatus = first === 'A' ? 'A' : first === 'D' ? 'D' : first === 'R' ? 'R' : 'M'
  return { path, status }
}

function parseNumstatLine(line: string): { path: string; additions: number; deletions: number; binary: boolean } | null {
  if (line.trim() === '') return null
  const parts = line.split('\t')
  if (parts.length < 3) return null
  const addRaw = parts[0]!.trim()
  const delRaw = parts[1]!.trim()
  const path = unquoteGitPath(parts.slice(2).join('\t').trim())
  if (path === '') return null
  if (addRaw === '-' || delRaw === '-') return { path, additions: 0, deletions: 0, binary: true }
  return { path, additions: Number.parseInt(addRaw, 10) || 0, deletions: Number.parseInt(delRaw, 10) || 0, binary: false }
}

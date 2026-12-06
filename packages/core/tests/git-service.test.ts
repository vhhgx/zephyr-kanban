import { execSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { GitService, suggestBranchName } from '../src/index.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function gitRepo(): string {
  const directory = mkdtempSync(join(tmpdir(), 'zephyr-git-'))
  directories.push(directory)
  execSync('git init -b main', { cwd: directory, stdio: 'ignore' })
  // 夹具仓库显式关掉 autocrlf：宿主机 core.autocrlf=true（Windows 常见）会让检出内容变 CRLF，
  // 从而让「工作树内容与基线一致」这类断言取决于本机 git 配置而不是代码行为。
  execSync('git config core.autocrlf false', { cwd: directory, stdio: 'ignore' })
  writeFileSync(join(directory, 'README.md'), '# fixture\n')
  execSync('git add README.md && git -c user.email=test@example.com -c user.name=test commit -m init', { cwd: directory, stdio: 'ignore' })
  return directory
}

describe('GitService', () => {
  it('detects git repositories and resolves the default base branch', () => {
    const git = new GitService()
    const repo = gitRepo()
    const plain = mkdtempSync(join(tmpdir(), 'zephyr-not-git-'))
    directories.push(plain)

    expect(git.isRepo(repo)).toBe(true)
    expect(git.isRepo(plain)).toBe(false)
    expect(git.currentBranch(repo)).toBe('main')
    expect(git.defaultBase(repo)).toBe('main')
  })

  it('suggests branch names from card number and ascii title slug', () => {
    expect(suggestBranchName({ cardNumber: 12, title: '修复 SSRF 绕过 risk' })).toBe('feat/ZK-12-ssrf-risk')
    expect(suggestBranchName({ cardNumber: 7, title: '纯中文标题' })).toBe('feat/ZK-7')
  })

  it('creates a worktree on a new branch and reuses it idempotently', () => {
    const git = new GitService()
    const repo = gitRepo()

    const worktree = git.createWorktree(repo, 'feat/ZK-1-demo')
    expect(worktree).toBe(join(repo, '.zephyr', 'worktrees', 'feat-ZK-1-demo'))
    expect(existsSync(join(worktree, '.git'))).toBe(true)
    expect(git.branchExists(repo, 'feat/ZK-1-demo')).toBe(true)
    // 工作树检出的是新分支且内容与基线一致
    expect(readFileSync(join(worktree, 'README.md'), 'utf8')).toBe('# fixture\n')
    // 嵌套工作树目录已加入 .gitignore，且重复创建不会重复追加
    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toContain('.zephyr/worktrees/')
    expect(git.createWorktree(repo, 'feat/ZK-1-demo')).toBe(worktree)
    const gitignore = readFileSync(join(repo, '.gitignore'), 'utf8')
    expect(gitignore.match(/\.zephyr\/worktrees\//g)).toHaveLength(1)
  })

  it('normalizes a legacy .kanflow worktree ignore line in place', () => {
    const git = new GitService()
    const repo = gitRepo()
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n/.kanflow/worktrees/\n')

    git.createWorktree(repo, 'feat/ZK-2-legacy')

    const gitignore = readFileSync(join(repo, '.gitignore'), 'utf8')
    expect(gitignore).toContain('node_modules/')
    expect(gitignore).toContain('.zephyr/worktrees/')
    expect(gitignore).not.toContain('.kanflow')
    expect(gitignore.match(/\.zephyr\/worktrees\//g)).toHaveLength(1)
  })

  it('attaches a worktree to an existing branch', () => {
    const git = new GitService()
    const repo = gitRepo()
    execSync('git branch feature/existing', { cwd: repo, stdio: 'ignore' })

    const worktree = git.createWorktree(repo, 'feature/existing')
    expect(existsSync(join(worktree, '.git'))).toBe(true)
    expect(git.currentBranch(worktree)).toBe('feature/existing')
  })

  it('detects merge conflicts without touching the repo and merges clean branches', () => {
    const git = new GitService()
    const repo = gitRepo()

    // 干净分支：干跑无冲突，合并后 main 包含该提交
    git.createWorktree(repo, 'feat/clean')
    const clean = git.worktreePathFor(repo, 'feat/clean')
    writeFileSync(join(clean, 'clean.txt'), 'done\n')
    execSync('git add -A && git -c user.email=test@example.com -c user.name=test commit -m "feat: clean"', { cwd: clean, stdio: 'ignore' })
    expect(git.mergeWouldConflict(repo, 'feat/clean', 'main')).toBe(false)
    git.mergeBranch(repo, 'feat/clean', 'main')
    expect(execSync('git log --oneline main', { cwd: repo, encoding: 'utf8' })).toContain('feat: clean')

    // 冲突分支：干跑必须报冲突，且不发生任何合并
    git.createWorktree(repo, 'feat/conflict')
    const conflict = git.worktreePathFor(repo, 'feat/conflict')
    writeFileSync(join(conflict, 'clean.txt'), 'from branch\n')
    execSync('git add -A && git -c user.email=test@example.com -c user.name=test commit -m "feat: conflict"', { cwd: conflict, stdio: 'ignore' })
    writeFileSync(join(repo, 'clean.txt'), 'from main\n')
    execSync('git add -A && git -c user.email=test@example.com -c user.name=test commit -m "main change"', { cwd: repo, stdio: 'ignore' })
    expect(git.mergeWouldConflict(repo, 'feat/conflict', 'main')).toBe(true)
    expect(execSync('git log --oneline main', { cwd: repo, encoding: 'utf8' })).not.toContain('feat: conflict')
  })

  it('refuses to remove a dirty worktree and prunes registrations of vanished directories', () => {
    const git = new GitService()
    const repo = gitRepo()
    const worktree = git.createWorktree(repo, 'feat/removable')

    writeFileSync(join(worktree, 'dirty.txt'), 'wip\n')
    execSync('git add dirty.txt', { cwd: worktree, stdio: 'ignore' })
    expect(() => git.removeWorktree(repo, worktree)).toThrow('未提交改动')

    execSync('git reset -q', { cwd: worktree, stdio: 'ignore' })
    rmSync(worktree, { recursive: true, force: true })
    // 目录已消失时只清理注册信息，不报错
    git.removeWorktree(repo, worktree)
    expect(execSync('git worktree list --porcelain', { cwd: repo, encoding: 'utf8' })).not.toContain(worktree)
  })

  it('counts commits ahead of the target branch', () => {
    const git = new GitService()
    const repo = gitRepo()
    const worktree = git.createWorktree(repo, 'feat/ahead')
    expect(git.aheadCount(worktree, 'feat/ahead', 'main')).toBe(0)
    execSync('git -c user.email=test@example.com -c user.name=test commit -q --allow-empty -m one', { cwd: worktree, stdio: 'ignore' })
    expect(git.aheadCount(worktree, 'feat/ahead', 'main')).toBe(1)
  })

  it('commits all changes including untracked files and skips empty workdirs', () => {
    const git = new GitService()
    const repo = gitRepo()
    // 无改动：静默跳过，不产生提交。
    expect(git.hasChanges(repo)).toBe(false)
    expect(git.commitAll(repo, 'feat(ZK-1): nothing')).toBe(false)
    // 已跟踪文件改动 + 未跟踪新文件：一起入提交。
    writeFileSync(join(repo, 'README.md'), '# changed\n')
    writeFileSync(join(repo, 'new-file.ts'), 'export {}\n')
    expect(git.hasChanges(repo)).toBe(true)
    expect(git.commitAll(repo, 'feat(ZK-2): implement')).toBe(true)
    const log = execSync('git log --format=%s -1', { cwd: repo, encoding: 'utf8' }).trim()
    expect(log).toBe('feat(ZK-2): implement')
    expect(execSync('git status --porcelain', { cwd: repo, encoding: 'utf8' }).trim()).toBe('')
  })

  it('rejects invalid branch names', () => {
    const git = new GitService()
    const repo = gitRepo()
    expect(() => git.createWorktree(repo, 'bad name!')).toThrow('分支名不合法')
    expect(() => git.createWorktree(repo, 'foo..bar')).toThrow('分支名不合法')
  })

  it('applies the same ref rules to the base of a branch or worktree', () => {
    const git = new GitService()
    const repo = gitRepo()

    // 基线会作为 argv 交给 git：`-` 开头会被当成选项，`..` / 结尾 `/` 也不是合法 ref
    expect(() => git.createBranch(repo, 'feat/ZK-9', '--upload-pack=evil')).toThrow('分支名不合法')
    expect(() => git.createBranch(repo, 'feat/ZK-9', 'main/..')).toThrow('分支名不合法')
    expect(() => git.createWorktree(repo, 'feat/ZK-10', '--upload-pack=evil')).toThrow('分支名不合法')
    expect(() => git.createWorktree(repo, 'feat/ZK-10', 'main/')).toThrow('分支名不合法')

    // 显式合法基线照常生效
    git.createBranch(repo, 'feat/ZK-11', 'main')
    expect(git.branchExists(repo, 'feat/ZK-11')).toBe(true)
    expect(() => git.createBranch(repo, 'feat/ZK-11')).toThrow('分支已存在')

    // 基线不存在：git 拒绝，报冲突而不是抛未捕获异常
    expect(() => git.createBranch(repo, 'feat/ZK-12', 'no-such-base')).toThrow('创建分支失败')
    expect(() => git.createWorktree(repo, 'feat/ZK-13', 'no-such-base')).toThrow('创建工作树失败')
  })

  it('degrades gracefully for non-repositories and missing worktrees', () => {
    const git = new GitService()
    const plain = mkdtempSync(join(tmpdir(), 'zephyr-plain-'))
    directories.push(plain)

    expect(git.isRepo(plain)).toBe(false)
    expect(git.currentBranch(plain)).toBeNull()
    expect(git.listBranches(plain)).toEqual([])
    // 目录不是工作树：exists=false 且不算脏，删除时只 prune 注册信息
    expect(git.worktreeExists(join(plain, 'nowhere'))).toBe(false)
    expect(git.worktreeStatus(join(plain, 'nowhere'))).toEqual({ exists: false, dirty: false })
    expect(() => git.removeWorktree(plain, join(plain, 'nowhere'))).not.toThrow()
    // repair 对不存在的路径失败也不抛出
    expect(git.repairWorktree(plain, join(plain, 'nowhere'))).toBe(false)
  })
})

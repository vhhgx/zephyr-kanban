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
    expect(worktree).toBe(join(repo, '.kanflow', 'worktrees', 'feat-ZK-1-demo'))
    expect(existsSync(join(worktree, '.git'))).toBe(true)
    expect(git.branchExists(repo, 'feat/ZK-1-demo')).toBe(true)
    // 工作树检出的是新分支且内容与基线一致
    expect(readFileSync(join(worktree, 'README.md'), 'utf8')).toBe('# fixture\n')
    // 嵌套工作树目录已加入 .gitignore，且重复创建不会重复追加
    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toContain('.kanflow/worktrees/')
    expect(git.createWorktree(repo, 'feat/ZK-1-demo')).toBe(worktree)
    const gitignore = readFileSync(join(repo, '.gitignore'), 'utf8')
    expect(gitignore.match(/\.kanflow\/worktrees\//g)).toHaveLength(1)
  })

  it('attaches a worktree to an existing branch', () => {
    const git = new GitService()
    const repo = gitRepo()
    execSync('git branch feature/existing', { cwd: repo, stdio: 'ignore' })

    const worktree = git.createWorktree(repo, 'feature/existing')
    expect(existsSync(join(worktree, '.git'))).toBe(true)
    expect(git.currentBranch(worktree)).toBe('feature/existing')
  })

  it('rejects invalid branch names', () => {
    const git = new GitService()
    const repo = gitRepo()
    expect(() => git.createWorktree(repo, 'bad name!')).toThrow('分支名不合法')
    expect(() => git.createWorktree(repo, 'foo..bar')).toThrow('分支名不合法')
  })
})

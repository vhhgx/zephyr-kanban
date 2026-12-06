import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createKanbanCore, GitService, migrateProjectLayout, type KanbanCore } from '../src/index.js'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** 真 git 仓库夹具（沿用 git-service.test.ts 的写法）。 */
function gitRepo(): string {
  const directory = mkdtempSync(join(tmpdir(), 'zephyr-migrate-'))
  directories.push(directory)
  execSync('git init -q -b main', { cwd: directory, stdio: 'ignore' })
  // 与 git-service.test.ts 同因：关掉 autocrlf，避免检出内容受宿主机 git 配置影响。
  execSync('git config core.autocrlf false', { cwd: directory, stdio: 'ignore' })
  writeFileSync(join(directory, 'README.md'), '# fixture\n')
  execSync('git add README.md && git -c user.email=test@example.com -c user.name=test commit -q -m init', { cwd: directory, stdio: 'ignore' })
  return directory
}

interface LegacyFixture {
  readonly path: string
  readonly core: KanbanCore
  readonly projectId: string
  readonly cardId: string
  readonly rootId: string
}

/**
 * 造一个"旧版目录 + 旧版 DB 状态"的项目：
 * 磁盘上是 `.kanflow/{OVERVIEW.md,DECISIONS.md}` 与 `.kanflow/worktrees/feat-x`（含未提交改动），
 * DB 里 knowledge_directory 与文档根都指向 `.kanflow`，卡片带旧工作树路径。
 */
function legacyFixture(): LegacyFixture {
  const path = gitRepo()
  const legacyRoot = join(path, '.kanflow')
  const legacyWorktrees = join(legacyRoot, 'worktrees')
  mkdirSync(legacyRoot, { recursive: true })
  writeFileSync(join(legacyRoot, 'OVERVIEW.md'), '# Overview\n\n旧知识内容\n')
  writeFileSync(join(legacyRoot, 'DECISIONS.md'), '# Decisions\n\n- 决定一\n')
  execSync(`git worktree add -q ${join(legacyWorktrees, 'feat-x')} -b feat/x`, { cwd: path, stdio: 'ignore' })
  writeFileSync(join(legacyWorktrees, 'feat-x', 'wip.txt'), 'wip\n')
  writeFileSync(join(path, '.gitignore'), '.kanflow/worktrees/\n')

  const core = createKanbanCore(':memory:')
  const project = core.projects.create({ name: 'Legacy', path })
  // 手工把 DB 改回旧状态：projects.knowledge_directory 与一条历史文档根都指向 .kanflow
  core.repository.updateProjectKnowledgeDirectory(project.id, legacyRoot, Date.now())
  const rootId = 'root-legacy'
  core.repository.insertDocumentRoot({ id: rootId, projectId: project.id, label: '旧知识库', path: legacyRoot, createdAt: Date.now() })
  const card = core.cards.create({ projectId: project.id, type: 'feature', title: '旧工作树卡' })
  core.repository.setCardGitBranch(card.id, 'feat/x', Date.now())
  core.repository.setCardWorktreePath(card.id, join(legacyWorktrees, 'feat-x'), Date.now())
  return { path, core, projectId: project.id, cardId: card.id, rootId }
}

/** 迁移完成后的全套不变量，供完整迁移与幂等两个用例共用。 */
function expectMigrated(fixture: LegacyFixture): void {
  const { path, core, projectId, cardId, rootId } = fixture
  const legacyRoot = join(path, '.kanflow')
  const knowledge = join(path, '.zephyr', 'knowledge')
  const worktree = join(path, '.zephyr', 'worktrees', 'feat-x')

  // 知识库整体改名，内容原样
  expect(existsSync(join(knowledge, 'OVERVIEW.md'))).toBe(true)
  expect(readFileSync(join(knowledge, 'OVERVIEW.md'), 'utf8')).toBe('# Overview\n\n旧知识内容\n')
  expect(existsSync(join(knowledge, 'DECISIONS.md'))).toBe(true)
  expect(existsSync(legacyRoot)).toBe(false)

  // 工作树搬到新目录并被 git 重新登记（无 prunable 残留）
  expect(existsSync(worktree)).toBe(true)
  const list = execSync('git worktree list', { cwd: path, encoding: 'utf8' })
  // `git worktree list` 在 Windows 上输出正斜杠路径，与 path.join 产出的反斜杠不同，比较前统一分隔符
  const asPosix = (value: string): string => value.replace(/\\/g, '/')
  expect(asPosix(list)).toContain(asPosix(worktree))
  expect(list).not.toContain('.kanflow')
  expect(list).not.toContain('prunable')
  // 未提交改动随目录一起搬走
  expect(execSync('git status --porcelain', { cwd: worktree, encoding: 'utf8' }).trim()).not.toBe('')

  // DB 跟随磁盘状态
  expect(core.repository.getProject(projectId)?.knowledgeDirectory).toBe(knowledge)
  expect(core.repository.listDocumentRoots(projectId).find(root => root.id === rootId)?.path).toBe(knowledge)
  expect(core.repository.getCard(cardId)?.worktreePath).toBe(worktree)

  // .gitignore 旧行原地归一化：一条新行、无旧名残留
  const gitignore = readFileSync(join(path, '.gitignore'), 'utf8')
  expect(gitignore.match(/\.zephyr\/worktrees\//g)).toHaveLength(1)
  expect(gitignore).not.toContain('.kanflow')
}

describe('migrateProjectLayout', () => {
  it('moves legacy .kanflow knowledge and worktrees to .zephyr and aligns the database afterwards', () => {
    const fixture = legacyFixture()
    const report = migrateProjectLayout(fixture.core.repository, new GitService(), Date.now)

    expect(report.projects).toBe(1)
    expect(report.renamedKnowledge).toBe(1)
    expect(report.movedWorktrees).toBe(1)
    expect(report.skipped).toEqual([])
    expectMigrated(fixture)
    fixture.core.close()
  })

  it('is idempotent: a second run changes nothing', () => {
    const fixture = legacyFixture()
    migrateProjectLayout(fixture.core.repository, new GitService(), Date.now)

    const second = migrateProjectLayout(fixture.core.repository, new GitService(), Date.now)

    expect(second.renamedKnowledge).toBe(0)
    expect(second.movedWorktrees).toBe(0)
    expect(second.skipped).toEqual([])
    expectMigrated(fixture)
    fixture.core.close()
  })

  it('keeps the old database values and moves nothing when the knowledge directory rename is impossible', () => {
    const path = gitRepo()
    const legacyRoot = join(path, '.kanflow')
    const legacyWorktrees = join(legacyRoot, 'worktrees')
    mkdirSync(legacyRoot, { recursive: true })
    writeFileSync(join(legacyRoot, 'OVERVIEW.md'), '# Overview\n\n旧知识内容\n')
    execSync(`git worktree add -q ${join(legacyWorktrees, 'feat-x')} -b feat/x`, { cwd: path, stdio: 'ignore' })

    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Both', path })
    core.repository.updateProjectKnowledgeDirectory(project.id, legacyRoot, Date.now())
    // 新旧目录同时存在：磁盘改名不可做，DB 必须保持旧值（否则知识库被静默丢失、旧文件暴露进审阅面）
    mkdirSync(join(path, '.zephyr', 'knowledge'), { recursive: true })

    const report = migrateProjectLayout(core.repository, new GitService(), Date.now)

    expect(report.renamedKnowledge).toBe(0)
    expect(report.skipped).toHaveLength(1)
    expect(report.skipped[0]).toContain('Both')
    expect(core.repository.getProject(project.id)?.knowledgeDirectory).toBe(legacyRoot)
    expect(existsSync(legacyRoot)).toBe(true)
    expect(readFileSync(join(legacyRoot, 'OVERVIEW.md'), 'utf8')).toBe('# Overview\n\n旧知识内容\n')
    // 冲突项目一步都不动：工作树也不能被搬走，否则会留下"目录已搬、DB 指旧"的半迁移状态
    expect(report.movedWorktrees).toBe(0)
    expect(existsSync(join(legacyWorktrees, 'feat-x'))).toBe(true)
    expect(existsSync(join(path, '.zephyr', 'worktrees'))).toBe(false)
    core.close()
  })

  it('leaves a project without legacy directories untouched, including its .gitignore', () => {
    const path = gitRepo()
    const core = createKanbanCore(':memory:')
    const project = core.projects.create({ name: 'Fresh', path })
    // 与工作树无关的既有 .gitignore：迁移只能归一化旧行，不能追加条目
    writeFileSync(join(path, '.gitignore'), 'node_modules/\n')

    const report = migrateProjectLayout(core.repository, new GitService(), Date.now)

    expect(report.projects).toBe(1)
    expect(report.renamedKnowledge).toBe(0)
    expect(report.movedWorktrees).toBe(0)
    expect(report.skipped).toEqual([])
    expect(existsSync(join(path, '.kanflow'))).toBe(false)
    expect(core.repository.getProject(project.id)?.knowledgeDirectory).toBe(join(path, '.zephyr', 'knowledge'))
    expect(readFileSync(join(path, '.gitignore'), 'utf8')).toBe('node_modules/\n')

    // 完全没有 .gitignore 的仓库也不会被凭空创建出来（否则每次服务启动都改写用户仓库）
    rmSync(join(path, '.gitignore'))
    migrateProjectLayout(core.repository, new GitService(), Date.now)
    expect(existsSync(join(path, '.gitignore'))).toBe(false)
    core.close()
  })
})

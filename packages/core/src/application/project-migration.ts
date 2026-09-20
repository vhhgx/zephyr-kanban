import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { WORKTREES_SUBDIR } from '../domain/git.js'
import type { KanbanRepository } from '../storage/repositories.js'
import type { GitService } from './git-service.js'
import { knowledgeDirectoryFor, worktreesDirectoryFor } from './project-layout.js'

/** 旧版工具私有目录名。 */
const LEGACY_DIR = '.kanflow'

export interface ProjectLayoutMigrationReport {
  readonly projects: number
  readonly renamedKnowledge: number
  readonly movedWorktrees: number
  /** "项目名: 原因"，供启动日志告警；迁移失败绝不阻断启动。 */
  readonly skipped: readonly string[]
}

/** 路径是否落在目录内（含目录自身）。字符串裸比较会被 `/a/.kanflow-x` 之类前缀骗过，故先归一再比较段边界。 */
function inside(directory: string, candidate: string): boolean {
  const root = resolve(directory)
  const target = resolve(candidate)
  return target === root || target.startsWith(`${root}${sep}`)
}

/** 旧目录里的相对部分映射到新目录；等于旧目录自身时 relative 为 ''，join 会得到新目录本身。 */
function remap(oldDirectory: string, newDirectory: string, path: string): string {
  return join(newDirectory, relative(oldDirectory, path))
}

/** 搬空后清理旧工作树根目录（仍非空则保留，失败忽略）。 */
function removeIfEmpty(directory: string): void {
  try {
    if (readdirSync(directory).length === 0) rmdirSync(directory)
  } catch {
    // 目录已消失或不可删：无关紧要，继续迁移。
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 老项目的一次性目录迁移：`<项目>/.kanflow/*` → `<项目>/.zephyr/knowledge/*`，
 * `<repo>/.kanflow/worktrees/<slug>` → `<repo>/.zephyr/worktrees/<slug>`。
 *
 * 为什么不做 SQL 迁移：DB 里要改的两处（projects.knowledge_directory、document_roots.path）
 * 都只是磁盘目录的指针，而磁盘改名可能失败。若 SQL 先把 DB 指向新路径而改名失败，
 * 后果是知识库被"静默丢失"（读新路径只读到空模板），且旧 `.kanflow/*.md` 因不再落在
 * knowledgeDirectory 内而重新暴露到文档审阅面（安全回归）。因此 DB 改写在应用层执行，
 * 并且只在磁盘改名确认落地（旧目录已不存在）之后才动 DB —— DB 永远以磁盘状态为准。
 *
 * 为什么先搬工作树：知识目录是靠整体 rename(`.kanflow` → `.zephyr/knowledge`) 完成的，
 * 若工作树还留在 `.kanflow/worktrees` 下，它们会被一起卷进新的知识目录（既污染知识库，
 * 又让工作树进入知识库读写的搜索面）。所以先把工作树逐个搬出去。
 *
 * 为什么用 `git worktree repair <新路径>`：工作树目录用 mv 搬家后，git 的注册信息仍指向
 * 旧路径并在 `git worktree list` 里标 prunable；实测不带参数的 `git worktree repair`
 * 修不好，必须逐个对新路径调用一次 repair，之后 `git worktree prune` 也不会误删，
 * 工作树里未提交的改动完好无损。
 *
 * 冲突前置：新旧知识目录同时存在时，整个项目一步都不动（工作树也不搬），
 * 避免留下"工作树已搬走、DB 仍指向旧路径"的半迁移状态。
 *
 * .gitignore 只做旧行归一化，不追加新条目（追加交给下次 createWorktree），
 * 否则每次服务启动都会给从未配过工作树的仓库凭空造一个 .gitignore。
 *
 * 幂等：可重复执行，已迁移的项目不会产生任何改动。
 */
export function migrateProjectLayout(
  repository: KanbanRepository,
  git: GitService,
  now: () => number,
): ProjectLayoutMigrationReport {
  const projects = repository.listProjects()
  const skipped: string[] = []
  let renamedKnowledge = 0
  let movedWorktrees = 0

  for (const project of projects) {
    // 单个项目失败只记 skipped：迁移是启动路径上的尽力而为，不能阻断服务启动。
    try {
      const oldRoot = join(project.path, LEGACY_DIR)
      const oldWorktrees = join(oldRoot, WORKTREES_SUBDIR)
      const newKnowledge = knowledgeDirectoryFor(project.path)
      const newWorktrees = worktreesDirectoryFor(project.path)

      // 0) 冲突前置判定：新旧知识目录同时存在时本项目必须一步都不动（连工作树也不搬），
      //    否则会留下"工作树已搬走、DB 仍指向旧路径"的半迁移状态，比不迁移更难收拾。
      if (existsSync(oldRoot) && existsSync(newKnowledge)) {
        skipped.push(`${project.name}: ${oldRoot} 与 ${newKnowledge} 同时存在，未自动合并`)
        continue
      }

      // 1) 先搬工作树，避免第 2 步的整体改名把它们一起卷进新的知识目录。
      if (existsSync(oldWorktrees)) {
        for (const entry of readdirSync(oldWorktrees, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const from = join(oldWorktrees, entry.name)
          const to = join(newWorktrees, entry.name)
          // 目标已存在：无法判断哪份是要保留的内容，交给人工处理。
          if (existsSync(to)) {
            skipped.push(`${project.name}: 目标工作树已存在，未覆盖 ${to}`)
            continue
          }
          mkdirSync(newWorktrees, { recursive: true })
          renameSync(from, to)
          movedWorktrees += 1
          // repair 是 best-effort：git 不可用等异常绝不能中断后续 DB 改写，
          // 否则会出现"磁盘已改名、DB 未跟随"的错位（知识库静默丢失）。修不好只是 list 里留 prunable。
          try {
            git.repairWorktree(project.path, to)
          } catch {
            // 保持继续迁移。
          }
        }
        removeIfEmpty(oldWorktrees)
      }

      // 2) 再改名知识目录（"新旧同时存在"的冲突已在第 0 步排除）。
      if (existsSync(oldRoot)) {
        mkdirSync(dirname(newKnowledge), { recursive: true })
        renameSync(oldRoot, newKnowledge)
        renamedKnowledge += 1
      }

      // 3) 磁盘已就位（或本来就无旧目录）才改写 DB；失败也只记 skipped。
      try {
        // 只把遗留的 `.kanflow` 行原地归一化：迁移不该给从未配过工作树的仓库凭空造 .gitignore
        // （那会在每次服务启动时改写用户仓库），追加交给下次 createWorktree。
        git.normalizeGitignore(project.path, { append: false })
      } catch {
        // .gitignore 归一化失败不应阻断 DB 对齐（DB 与磁盘的一致性优先级更高）。
      }

      if (inside(oldRoot, project.knowledgeDirectory)) {
        repository.updateProjectKnowledgeDirectory(project.id, remap(oldRoot, newKnowledge, project.knowledgeDirectory), now())
      }

      for (const root of repository.listDocumentRoots(project.id)) {
        if (!inside(oldRoot, root.path)) continue
        repository.updateDocumentRootPath(root.id, remap(oldRoot, newKnowledge, root.path), now())
      }

      for (const card of repository.listProjectGitCards(project.id)) {
        const worktreePath = card.worktreePath
        if (worktreePath === null || worktreePath === '' || !inside(oldWorktrees, worktreePath)) continue
        repository.setCardWorktreePath(card.id, remap(oldWorktrees, newWorktrees, worktreePath), now())
      }
    } catch (error) {
      skipped.push(`${project.name}: ${describe(error)}`)
    }
  }

  return { projects: projects.length, renamedKnowledge, movedWorktrees, skipped }
}

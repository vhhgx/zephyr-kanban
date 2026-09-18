import { DomainError, GitService, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

/** 工作树管理：全局清单 + 合并到开发主分支 + 删除工作树。 */
export function registerWorktreeRoutes(server: FastifyInstance, core: KanbanCore): void {
  const git = new GitService()

  // 所有项目的工作树汇总（按项目 + 分支去重），带可用性与脏状态。
  server.get('/api/v1/worktrees', async () => {
    const worktrees = []
    for (const project of core.projects.list()) {
      if (!git.isRepo(project.path)) continue
      const target = project.devBranch ?? git.defaultBase(project.path)
      const seen = new Set<string>()
      for (const card of core.repository.listProjectGitCards(project.id)) {
        const branch = card.gitBranch!
        if (seen.has(branch)) continue
        seen.add(branch)
        const status = card.worktreePath === null ? { exists: false, dirty: false } : git.worktreeStatus(card.worktreePath)
        worktrees.push({
          projectId: project.id,
          projectName: project.name,
          projectPath: project.path,
          cardId: card.id,
          cardTitle: card.title,
          cardColumn: card.columnKey,
          branch,
          worktreePath: card.worktreePath,
          exists: status.exists,
          dirty: status.dirty,
          target,
          ahead: card.worktreePath !== null && status.exists && target !== null
            ? git.aheadCount(card.worktreePath, branch, target)
            : 0,
        })
      }
    }
    return { worktrees }
  })

  // 合并工作树分支到项目开发主分支（先干跑，冲突则不落地）。
  server.post<{ Params: { cardId: string } }>('/api/v1/cards/:cardId/git-merge', async request => {
    const card = core.repository.getCard(request.params.cardId)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId: request.params.cardId })
    if (card.gitBranch === null) throw new DomainError('validation', '卡片没有关联分支')
    const project = core.repository.getProject(card.projectId)
    if (project === null) throw new DomainError('not_found', 'Project not found')
    const target = project.devBranch ?? git.defaultBase(project.path)
    if (target === null) throw new DomainError('conflict', '无法确定开发主分支')
    if (target === card.gitBranch) throw new DomainError('conflict', '分支即开发主分支，无需合并')
    if (git.mergeWouldConflict(project.path, card.gitBranch, target)) {
      throw new DomainError('conflict', `分支 ${card.gitBranch} 与 ${target} 存在合并冲突，请人工处理`, { branch: card.gitBranch, target })
    }
    git.mergeBranch(project.path, card.gitBranch, target)
    return { merged: true, branch: card.gitBranch, target }
  })

  // 删除工作树目录并清空卡片的 Git 关联（分支保留）。
  server.delete<{ Params: { cardId: string } }>('/api/v1/cards/:cardId/git-worktree', async request => {
    const card = core.repository.getCard(request.params.cardId)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId: request.params.cardId })
    if (card.gitBranch === null) throw new DomainError('validation', '卡片没有关联分支')
    const project = core.repository.getProject(card.projectId)
    if (project === null) throw new DomainError('not_found', 'Project not found')
    // 路径未物化（仅加入分支）时无需删目录；已物化时 removeWorktree 内部处理
    // "目录已消失 → prune 注册信息"，脏工作树会抛错，不做清理。
    if (card.worktreePath !== null) git.removeWorktree(project.path, card.worktreePath)
    // 同一分支可能被多张卡片引用（按功能/文档维度或手动加入），一并清除避免悬空引用。
    const cleared = core.repository.clearCardGitByBranch(project.id, card.gitBranch, Date.now())
    return { removed: true, clearedCards: cleared }
  })
}

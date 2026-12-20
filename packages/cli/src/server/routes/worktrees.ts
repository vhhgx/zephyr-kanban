import { DomainError, GitService, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'

/** 工作树管理：全局清单 + 合并到开发主分支 + 删除工作树。 */
export function registerWorktreeRoutes(server: FastifyInstance, core: KanbanCore): void {
  const git = new GitService()

  function assertBranchIdle(projectId: string, path: string, branch: string) {
    if (core.workflow.collaboration.isMerging(path))
      throw new DomainError('conflict', '此仓库正在进行合并验证，请等待完成')
    const managed = core.repository.overviewCards(projectId).some(c => c.branch === branch && c.target &&
      c.phase && c.phase !== 'merged' && core.system.repos(projectId).some(r => r.id === c.repoId && r.path === path))
    if (managed) throw new DomainError('conflict', '请在项目总览按卡片验收或确认合并')
    const shared = core.repository.listProjectGitCards(projectId)
      .filter(c => c.gitBranch === branch && core.repository.projectForCard(c).path === path)
    for (const card of shared) {
      if (core.workflow.collaboration.store.state(card.id)) {
        throw new DomainError('conflict', '协同分支必须通过验收后由引擎处理')
      }
      if (core.repository.hasActiveExecution(card.id)) {
        throw new DomainError('conflict', '此分支仍有卡片在执行，请先停止或等待完成')
      }
    }
  }

  // 同一项目的两个仓库可使用同名分支，按仓库和分支去重。

  server.get('/api/v1/worktrees', async () => {
    const worktrees = []
    for (const item of core.projects.list()) {
      const seen = new Set<string>()
      const names = new Map(core.system.repos(item.id).map(repo => [repo.id, repo.name]))
      const flows = core.repository.overviewCards(item.id)
      const bindings = [...core.repository.listProjectGitCards(item.id)]
        .sort((a, b) => Number(!!b.worktreePath) - Number(!!a.worktreePath))
      for (const card of bindings) {
        const project = core.repository.projectForCard(card)
        const branch = card.gitBranch!
        const repoId = project.repoId ?? project.id
        const key = JSON.stringify([repoId, branch])
        if (seen.has(key) || !git.isRepo(project.path)) continue
        seen.add(key)
        const target = flows.find(c => c.repoId === repoId && c.branch === branch && c.target && c.phase !== 'merged')?.target
          ?? project.devBranch ?? git.defaultBase(project.path)
        const status = card.worktreePath === null ? { exists: false, dirty: false } : git.worktreeStatus(card.worktreePath)
        worktrees.push({
          projectId: project.id,
          projectName: project.name,
          projectPath: project.path,
          repoId,
          repoName: names.get(repoId) ?? item.name,
          cardId: card.id,
          cardTitle: card.title,
          cardColumn: card.columnKey,
          branch,
          worktreePath: card.worktreePath,
          exists: status.exists,
          dirty: status.dirty,
          target,
          ahead: target !== null && git.branchExists(project.path, branch)
            ? git.aheadCount(project.path, branch, target)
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
    const project = core.repository.projectForCard(card)
    assertBranchIdle(project.id, project.path, card.gitBranch)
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
    const project = core.repository.projectForCard(card)
    assertBranchIdle(project.id, project.path, card.gitBranch)
    // 路径未物化（仅加入分支）时无需删目录；已物化时 removeWorktree 内部处理
    // "目录已消失 → prune 注册信息"，脏工作树会抛错，不做清理。
    if (card.worktreePath !== null) git.removeWorktree(project.path, card.worktreePath)
    // 同一分支可能被多张卡片引用（按功能/文档维度或手动加入），一并清除避免悬空引用。
    const cleared = core.repository.clearCardGitByBranch(project.id, card.gitBranch, Date.now(), project.repoId)
    return { removed: true, clearedCards: cleared }
  })

  // 卡片 Diff 查看：支持 scope=run（仅本次执行/运行组改动，默认）| working（工作区全部）| branch（相对基线分支）。
  server.get<{
    Params: { cardId: string }
    Querystring: { scope?: string; base?: string; file?: string; groupId?: string }
  }>('/api/v1/cards/:cardId/git-diff', async request => {
    const card = core.repository.getCard(request.params.cardId)
    if (card === null) throw new DomainError('not_found', 'Card not found', { cardId: request.params.cardId })
    const project = core.repository.projectForCard(card)
    if (project === null) throw new DomainError('not_found', 'Project not found')
    const hasWorktree = card.worktreePath !== null && git.worktreeExists(card.worktreePath)
    const cwd = hasWorktree ? card.worktreePath! : project.path
    const scope = request.query.scope === 'branch'
      ? 'branch'
      : request.query.scope === 'working'
        ? 'working'
        : 'run'
    const base = request.query.base?.trim() || project.devBranch || null
    const file = request.query.file?.trim()
    if (file) {
      return { file: git.diffFile(cwd, file, { scope: scope === 'branch' ? 'branch' : 'working', base }) }
    }

    // 收集本次执行/运行组实际改动的文件清单
    const requestedGroupId = request.query.groupId?.trim() || null
    const executions = core.repository.listExecutions(card.id)
    const latestGroupId = requestedGroupId ?? executions.find(item => item.runGroupId !== null)?.runGroupId ?? null
    const runExecutions = latestGroupId !== null
      ? core.repository.listExecutionsByRunGroup(latestGroupId)
      : executions.slice(0, 1)
    const recordedPaths = [...new Set(runExecutions.flatMap(item => item.changedFiles ?? []))]

    if (scope === 'run') {
      // 有本次记录的文件：精准过滤；若是独立工作树但尚无记录（旧执行或已自动提交），回退到该工作树的 working/branch。
      if (recordedPaths.length > 0) {
        return {
          cwd,
          hasRunScope: true,
          summary: git.diffSummary(cwd, { scope: 'run', base, onlyPaths: recordedPaths }),
        }
      }
      if (hasWorktree) {
        const working = git.diffSummary(cwd, { scope: 'working', base })
        if (working.files.length > 0) {
          return { cwd, hasRunScope: true, summary: { ...working, scope: 'run' } }
        }
        const branchDiff = git.diffSummary(cwd, { scope: 'branch', base })
        return { cwd, hasRunScope: true, summary: { ...branchDiff, scope: 'run' } }
      }
      // 尚未记录单次文件指纹（如历史卡片或正在执行中）：自动回退展示当前工作区改动，避免首屏空白。
      const fallbackWorking = git.diffSummary(cwd, { scope: 'working', base })
      return {
        cwd,
        hasRunScope: false,
        summary: { ...fallbackWorking, scope: 'working' },
      }
    }

    return {
      cwd,
      hasRunScope: recordedPaths.length > 0 || hasWorktree,
      summary: git.diffSummary(cwd, { scope, base }),
    }
  })
}

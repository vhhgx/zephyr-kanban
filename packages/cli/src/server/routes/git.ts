import {
  DomainError, executeGitAction, gitCompare, gitHistory, gitPatch, gitPatchContext, gitSnapshot, gitSummary, invariant,
  initializeGitRepository, projectOverview, rehearseIntegration, previewStash, type IntegrationSelection, type ProjectRepository, type GitAction, type GitPatchQuery, type GitProjectContext, type GitSnapshot, type KanbanCore,
} from '@zephyr-kanban/core'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { isPrivilegedRequest } from '../permissions.js'

type Params = { id: string }
type Target = { repoId?: string }

/** Only resolve registered repositories inside this project. Never accept a directory from a Git request. */
export function gitTarget(core: KanbanCore, id: string, repoId?: string) {
  const project = core.repository.getProject(id)
  if (!project) throw new DomainError('not_found', '项目不存在')
  if (repoId === undefined || repoId === id) return { ...project, repoId: id }
  const repo = core.system.repos(id).find(item => item.id === repoId)
  invariant(repo, 'not_found', '此项目中找不到指定仓库')
  return { ...project, repoId: repo.id, path: repo.path, devBranch: repo.devBranch }
}

function clientSignal(reply: FastifyReply) {
  const controller = new AbortController()
  reply.raw.once('close', () => controller.abort())
  return controller.signal
}

export function registerGitRoutes(server: FastifyInstance, core: KanbanCore, invalidate: (path: string) => void) {
  const url = '/api/v1/projects/:id/git'
  server.get('/api/v1/projects/overview', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return projectOverview(core, clientSignal(reply))
  })
  server.get<{ Params: Params; Querystring: { status?: string } }>('/api/v1/projects/:id/repositories', async (request, reply) => {
    const { id } = request.params
    const modules = core.system.modules(id)
    const repos: ProjectRepository[] = core.system.repos(id).map(({ id, name, path, devBranch, isPrimary }) => ({
      id, name, path, devBranch, isPrimary, modules: modules.filter(m => m.repoId === id).length,
    }))
    if (request.query.status !== '1') return { repos }
    const signal = clientSignal(reply)
    // 限制大项目预览的并发进程数。单仓库离线不影响其它仓库。
    for (let offset = 0; offset < repos.length && !signal.aborted; offset += 4) {
      await Promise.all(repos.slice(offset, offset + 4).map(async (repo, i) => {
        const status = await gitSummary(repo.path, signal).catch(() => null)
        repos[offset + i] = { ...repo, status }
      }))
    }
    return { repos }
  })
  function context(id: string, repoId?: string): GitProjectContext {
    return {
      read() {
        const { path, devBranch } = gitTarget(core, id, repoId)
        const active = core.repository.listActiveProjectExecutions(id).filter(execution => {
          if (execution.repoId) return execution.repoId === (repoId ?? id)
          const card = core.repository.getCard(execution.cardId)
          if (!card) return true
          if (card.mode === 'work') return false
          return core.repository.spansRepositories(card) || core.repository.projectForCard(card).path === path
        })
        const running = new Set(active.map(e => e.cardId))
        const flows = core.workflow.collaboration.store.states(id)
        const cards: GitSnapshot['cards'] = core.repository.listProjectGitCards(id).filter(c => core.repository.projectForCard(c)?.path === path).map(c => ({
          id: c.id, title: c.title, number: c.cardNumber, branch: c.gitBranch!, running: running.has(c.id), collaboration: !!flows[c.id],
        }))
        // A document can own the branch while a feature owns the approval. Match by repository and ref.
        for (const item of core.repository.overviewCards(id)) {
          if (item.repoId !== (repoId ?? id) || !item.branch || !item.target || !item.phase || item.phase === 'merged' || item.parentId) continue
          let owner = cards.find(c => c.branch === item.branch)
          if (!owner) {
            owner = { id: item.id, title: item.title, number: item.cardNumber, branch: item.branch, running: !!item.running }
            cards.push(owner)
          }
          owner.collaboration = true
          if (item.acceptanceId || (item.phase === 'awaiting_merge' && !owner.delivery))
            owner.delivery = { cardId: item.acceptanceId ?? item.id, action: item.acceptanceId ? 'accept' : 'merge', target: item.target }
        }
        const slots = core.workflow.collaboration.pool.list(id).map(({ path, state }) => ({ path, state }))
        return { active: active.length + Number(core.workflow.collaboration.isMerging(path)), cards, devBranch, slots }
      },
      setDev(name) { core.system.setRepoDevBranch(id, repoId ?? id, name) },
      clearTree(name) { core.repository.clearCardGitByBranch(id, name, Date.now(), repoId) },
    }
  }
  async function state(id: string, repoId?: string) {
    const repo = await gitSnapshot(gitTarget(core, id, repoId).path, context(id, repoId).read())
    invariant(repo, 'validation', '项目不是 Git 仓库')
    return repo
  }

  server.get<{ Params: Params; Querystring: Target }>(url, async request => {
    const { id } = request.params
    const { repoId } = request.query
    return { repo: await gitSnapshot(gitTarget(core, id, repoId).path, context(id, repoId).read()) }
  })

  server.post<{ Params: Params; Querystring: Target }>(url + '/init', async request => {
    invariant(isPrivilegedRequest(request), 'forbidden', '初始化仓库仅限本机或管理员')
    const { id } = request.params
    const { path, repoId } = gitTarget(core, id, request.query.repoId)
    await initializeGitRepository(path, context(id, repoId))
    invalidate(path)
    return { ok: true }
  })

  server.get<{ Params: Params; Querystring: Target & { source: string; target: string } }>(url + '/compare', async (request, reply) => {
    return gitCompare(gitTarget(core, request.params.id, request.query.repoId).path, request.query.source, request.query.target, clientSignal(reply))
  })

  server.post<{ Params: Params; Querystring: Target; Body: IntegrationSelection }>(url + '/rehearse', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return rehearseIntegration(gitTarget(core, req.params.id, req.query.repoId).path, req.body, clientSignal(reply))
  })
  server.get<{ Params: Params; Querystring: Target & { oid: string } }>(url + '/stash-check', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return previewStash(gitTarget(core, req.params.id, req.query.repoId).path, req.query.oid, clientSignal(reply))
  })

  server.get<{ Params: Params; Querystring: Target & { ref?: string; exclude?: string; author?: string; search?: string; offset?: string } }>(
    url + '/history', async request => {
      const { offset, repoId, ...query } = request.query
      return gitHistory(gitTarget(core, request.params.id, repoId).path, { ...query, offset: Number(offset ?? 0) })
    },
  )

  server.get<{ Params: Params; Querystring: Target & GitPatchQuery }>(url + '/patch', async (request, reply) => {
    const signal = clientSignal(reply)
    const { repoId, ...query } = request.query
    return gitPatch(await gitPatchContext(gitTarget(core, request.params.id, repoId).path, query), query, signal)
  })

  server.post<{ Params: Params; Querystring: Target; Body: { version: string } }>(url + '/message', async (request, reply) => {
    const signal = clientSignal(reply)
    const repo = await state(request.params.id, request.query.repoId)
    invariant(request.body?.version === repo.version, 'conflict', '暂存区已变化，请刷新')
    return core.workflow.suggestGitMessage(repo.root, signal)
  })

  server.post<{ Params: Params; Querystring: Target; Body: { version: string; action: GitAction } }>(url + '/actions', async (request, reply) => {
    const { id } = request.params
    const { path, repoId } = gitTarget(core, id, request.query.repoId)
    const { action, version } = request.body ?? {}
    if (['add-remote', 'edit-remote', 'remove-remote', 'delete-remote-branch'].includes(action?.type)) {
      invariant(isPrivilegedRequest(request), 'forbidden', '此远程操作仅限本机或管理员')
    }
    try {
      await executeGitAction(path, context(id, repoId), version, action, clientSignal(reply))
      return { ok: true }
    } finally {
      invalidate(path)
    }
  })
}

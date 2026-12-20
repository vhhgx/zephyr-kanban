import {
  createLaunchPreview, invariant, launchWorkspace, launchWorkspaces, localEditsFingerprint, removeLaunchPreview,
  type KanbanCore, type LaunchAction, type LaunchWorkspace, type IntegrationSelection,
} from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { gitTarget } from './git.js'
import { ProjectLauncher } from '../launcher/processes.js'
import { launchConfig, missingInstallSteps, validateServices } from '../launcher/config.js'

type Scope = { repoId?: string; workspaceId?: string }
type Target = { Params: { id: string }; Querystring: Scope }
type Action = Target & { Body: { action: LaunchAction; serviceId?: string; expectedHead?: string; expectedBranch?: string | null; expectedEdits?: string; exact?: boolean; prepare?: boolean } }
type Configure = Target & { Body: { services?: unknown; reset?: boolean } }
type Output = Target & { Querystring: Scope & { serviceId: string; cursor?: string; startedAt?: string } }
type Repo = ReturnType<typeof gitTarget>

function workspaceId(scope: Scope) {
  const id = scope.workspaceId ?? 'primary'
  invariant(typeof id === 'string' && /^(primary|tree-[0-9a-f]{24})$/.test(id), 'validation', '无效工作树标识')
  return id
}

export function registerLaunchRoutes(server: FastifyInstance, core: KanbanCore) {
  const launcher = new ProjectLauncher()
  const endpoint = '/api/v1/launcher/:id'
  const key = (id: string, workspace = 'primary') => 'launcher:' + id + (workspace === 'primary' ? '' : ':' + workspace)
  function config(repo: Repo, workspace: LaunchWorkspace) {
    const override = core.repository.getSetting(key(repo.repoId, workspace.id))
    const saved = override ?? core.repository.getSetting(key(repo.repoId))
    const result = launchConfig(workspace.path, saved)
    result.workspace = workspace
    result.inherited = workspace.kind !== 'primary' && !override && !!saved
    try {
      if (result.custom) validateServices(workspace.path, result.services)
      const setup = launcher.list(repo.repoId, workspace.id).find(s => s.serviceId === '@install')
      const retry = workspace.kind !== 'primary' && (setup?.phase === 'failed' || setup?.phase === 'stopped')
      result.install = workspace.blocked ? [] : missingInstallSteps(workspace.path, result.services, retry)
    } catch (e) {
      // Keep configuration editable if this branch has a different layout.
      result.problem = e instanceof Error ? e.message : '请核对当前运行目录和启动配置'
    }
    return result
  }
  server.addHook('onClose', () => launcher.close())
  server.get<{ Querystring: { catalog?: string } }>('/api/v1/launcher', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (req.query.catalog === '1') {
      const counts: Record<string, number> = {}
      for (const project of core.projects.list()) for (const repo of core.system.repos(project.id)) {
        try { counts[repo.id] = launchConfig(repo.path, core.repository.getSetting(key(repo.id))).services.length }
        catch { counts[repo.id] = 0 }
      }
      return { services: launcher.list(), counts }
    }
    return { services: launcher.list() }
  })
  server.get<Target>(endpoint + '/workspaces', async (req, reply) => {
    const repo = gitTarget(core, req.params.id, req.query.repoId)
    reply.header('Cache-Control', 'no-store')
    return { workspaces:await launchWorkspaces(core, repo) }
  })
  server.post<Target & { Body:IntegrationSelection }>(endpoint + '/previews', async req => {
    const repo = gitTarget(core, req.params.id, req.query.repoId)
    return { workspace:await createLaunchPreview(core, repo, req.body) }
  })
  server.post<Target & { Body:{ expectedHead:string } }>(endpoint + '/remove-preview', async req => {
    const repo = gitTarget(core, req.params.id, req.query.repoId)
    const id = workspaceId(req.query)
    launcher.assertIdle(repo.repoId, id)
    await removeLaunchPreview(core, repo, id, req.body?.expectedHead)
    launcher.clear(repo.repoId, id)
    return { ok:true }
  })
  server.get<Target>(endpoint, async (req, reply) => {
    const repo = gitTarget(core, req.params.id, req.query.repoId)
    reply.header('Cache-Control', 'no-store')
    return config(repo, await launchWorkspace(core, repo, workspaceId(req.query)))
  })
  server.put<Configure>(endpoint, async req => {
    const repo = gitTarget(core, req.params.id, req.query.repoId)
    const workspace = await launchWorkspace(core, repo, workspaceId(req.query))
    launcher.assertIdle(repo.repoId, workspace.id)
    const settings = req.body?.reset === true ? '' : JSON.stringify(validateServices(workspace.path, req.body?.services))
    core.repository.setSetting(key(repo.repoId, workspace.id), settings)
    launcher.clear(repo.repoId, workspace.id)
    return config(repo, workspace)
  })
  server.post<Action>(endpoint + '/actions', async req => {
    const repo = gitTarget(core, req.params.id, req.query.repoId)
    const { action, serviceId, expectedHead, prepare } = req.body ?? {}
    const id = workspaceId(req.query)
    invariant(['start','stop','restart'].includes(action) && (serviceId === undefined || typeof serviceId === 'string'),
      'validation', '无效的启停操作')
    // Stopping and reading logs remain possible even if the worktree was deleted externally.
    if (action === 'stop') return { services: await launcher.action(repo, [], action, serviceId, { workspaceId:id }) }
    invariant(repo.status !== 'archived', 'conflict', '归档项目不能启动')
    async function checkedWorkspace() {
      const ws = await launchWorkspace(core, repo, id)
      invariant(!ws.blocked, 'conflict', ws.blocked ?? '')
      invariant((id === 'primary' && expectedHead === undefined) || (ws.head && expectedHead === ws.head),
        'conflict', '运行版本已变化，请重新打开启动器确认')
      if (req.body.exact === true)
        invariant(ws.branch === req.body.expectedBranch && !ws.stale && !ws.dirty, 'conflict', '检出内容已变化，请重新检查版本后启动')
      // Only scan an unversioned directory for an explicit trial launch.
      if (ws.kind !== 'preview' && (req.body.expectedEdits !== undefined || ws.dirty !== undefined))
        ws.fingerprint = localEditsFingerprint(core.workflow.collaboration.pool.git, ws.path)
      if (req.body.expectedEdits !== undefined)
        invariant(ws.fingerprint === req.body.expectedEdits && ws.branch === req.body.expectedBranch,
          'conflict', '本地代码已变化，请刷新验收卡后启动')
      return ws
    }
    const workspace = await checkedWorkspace()
    const { services, problem, install = [] } = config(repo, workspace)
    invariant(!problem, 'validation', problem ?? '')
    invariant(prepare !== true || (action === 'start' && serviceId === undefined),
      'validation', '请在启动前按当前版本统一安装依赖')
    return { services: await launcher.action({ ...repo, path:workspace.path, workspace }, services, action, serviceId, {
      install:prepare === true ? install : [], verify: async () => { await checkedWorkspace() },
    }) }
  })
  server.get<Output>(endpoint + '/output', async (req, reply) => {
    const repo = gitTarget(core, req.params.id, req.query.repoId)
    const { serviceId, cursor, startedAt } = req.query
    reply.header('Cache-Control', 'private, no-store')
    return launcher.output(repo.repoId, serviceId, Number(cursor), Number(startedAt), workspaceId(req.query))
  })
  return launcher
}

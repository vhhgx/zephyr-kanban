import { ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import type { AcceptanceTrial, IntegrationSelection, LaunchAction, LaunchConfig, LaunchLog, LaunchService, LaunchStatus, LaunchWorkspace } from '@zephyr-kanban/core'
import { request } from '../api/client.ts'
import { showToast } from '../toast.ts'

export type LauncherTab = 'output' | 'config' | 'accounts'
export interface LaunchTarget {
  id: string
  repoId: string
  name: string
  path: string
  workspace?: LaunchWorkspace
  exact?: boolean
  trial?: boolean
  expectedEdits?: string
}
export const launchKey = (target: LaunchTarget) => target.repoId +
  (target.workspace && target.workspace.id !== 'primary' ? ':' + target.workspace.id : '')
const root = '/api/v1/launcher'
function endpoint(target: LaunchTarget, path = '') {
  const query = new URLSearchParams({ repoId:target.repoId })
  if (target.workspace && target.workspace.id !== 'primary') query.set('workspaceId',target.workspace.id)
  return root + '/' + encodeURIComponent(target.id) + path + '?' + query.toString()
}
export const launcherApi = {
  choices: (target: LaunchTarget) => request<{ workspaces: LaunchWorkspace[] }>(endpoint(target,'/workspaces')),
  preview: (target: LaunchTarget, selection: IntegrationSelection) => request<{ workspace:LaunchWorkspace }>(
    endpoint(target,'/previews'), { method:'POST', body:JSON.stringify(selection) }),
  remove: (target: LaunchTarget) => request(endpoint(target,'/remove-preview'), {
    method:'POST', body:JSON.stringify({ expectedHead:target.workspace?.head }),
  }),
  load: (target: LaunchTarget) => request<LaunchConfig>(endpoint(target)),
  save: (target: LaunchTarget, services: LaunchService[] | null) => request<LaunchConfig>(endpoint(target), {
    method: 'PUT', body: JSON.stringify(services ? { services } : { reset: true }),
  }),
  output: (target: LaunchTarget, serviceId: string, cursor: number, startedAt: number, signal: AbortSignal) =>
    request<LaunchLog>(endpoint(target, '/output') + '&' + new URLSearchParams({
      serviceId, cursor: String(cursor), startedAt: String(startedAt),
    }), { signal }),
}

export const useLauncherStore = defineStore('launcher', () => {
  const services = shallowRef<LaunchStatus[]>([])
  const counts = ref<Record<string, number>>({})
  const target = shallowRef<LaunchTarget | null>(null)
  const tab = ref<LauncherTab>('output')
  const busy = ref(new Set<string>())
  const failure = ref('')
  let revision = 0
  let loading = false
  const preparing = ref(new Set<string>())
  const trialViews = ref(0)
  const list = (repoId: string, workspaceId?: string) => services.value.filter(s => s.repoId === repoId &&
    (!workspaceId || (s.workspace?.id ?? 'primary') === workspaceId))
  const activeIn = (target: LaunchTarget) => list(target.repoId, target.workspace?.id ?? 'primary').filter(s => !s.endedAt)
  function open(project: LaunchTarget, page: LauncherTab = 'output') {
    target.value = project
    tab.value = page
    void refresh()
  }
  async function refresh(catalog = false) {
    if (loading && !catalog) return
    const id = revision
    loading = true
    try {
      const result = await request<{ services: LaunchStatus[]; counts?: Record<string, number> }>(root + (catalog ? '?catalog=1' : ''))
      if (result.counts) counts.value = result.counts
      if (id === revision) services.value = result.services
      failure.value = ''
    } catch (err) {
      failure.value = err instanceof Error ? err.message : '无法读取启动器'
    } finally { loading = false }
  }
  async function operate(project: LaunchTarget, action: LaunchAction, serviceId?: string, prepare = false) {
    const key = launchKey(project)
    if (busy.value.has(key)) return false
    busy.value.add(key)
    try {
      const result = await request<{ services: LaunchStatus[] }>(endpoint(project, '/actions'), {
        method: 'POST', body: JSON.stringify({ action, serviceId, ...(prepare ? { prepare:true } : {}),
          ...(action !== 'stop' && project.workspace?.head ? { expectedHead:project.workspace.head } : {}),
          ...(action !== 'stop' && project.exact ? { exact:true, expectedBranch:project.workspace?.branch } : {}),
          ...(action !== 'stop' && project.expectedEdits ? { expectedEdits:project.expectedEdits, expectedBranch:project.workspace?.branch } : {}) }),
      })
      revision++
      services.value = services.value.filter(s => s.repoId !== project.repoId).concat(result.services)
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : '启停失败'
      if (message.includes('配置启动器')) open(project, 'config')
      showToast(message, 'error')
      return false
    } finally { busy.value.delete(key) }
  }

  async function launchChecked(version: LaunchTarget, latest: boolean) {
    const config = await launcherApi.load(version)
    const configure = !config.services.length || config.problem || (version.trial && config.buildOnly)
    open(version, configure ? 'config' : 'output')
    if (configure || config.install?.length || config.workspace?.blocked || version.workspace?.blocked) return
    const running = activeIn(version)
    if (!running.length) await operate(version, 'start')
    else if (latest && !running.some(s => s.serviceId === '@install')) await operate(version, 'restart')
  }

  /** Direct development includes local edits. Never replace it with a clean HEAD checkout. */
  async function launchLocal(project: LaunchTarget, trial: AcceptanceTrial) {
    if (preparing.value.has(project.repoId)) return
    preparing.value.add(project.repoId)
    try {
      const { workspaces } = await launcherApi.choices(project)
      const workspace = workspaces.find(w => w.path === trial.path && w.branch === trial.branch && w.head === trial.head)
      if (!workspace || !trial.fingerprint) throw new Error('验收目录或分支已变化，请刷新验收卡')
      await launchChecked({ ...project, trial:true, workspace, expectedEdits:trial.fingerprint }, false)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '无法打开验收目录', 'error')
    } finally { preparing.value.delete(project.repoId) }
  }

  /** A branch already checked out with local edits is not the committed version. */
  async function launchVersion(project: LaunchTarget, selection: IntegrationSelection, latest = false) {
    if (preparing.value.has(project.repoId)) return
    preparing.value.add(project.repoId)
    try {
      let workspace: LaunchWorkspace | undefined
      if (latest && !selection.sources.length) {
        const { workspaces } = await launcherApi.choices(project)
        workspace = workspaces.find(w => w.branch === selection.target.name && w.head === selection.target.oid &&
          !w.dirty && !w.blocked)
      }
      workspace ??= (await launcherApi.preview(project, selection)).workspace
      await launchChecked({ ...project, workspace, exact:true, trial:!latest }, latest)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '无法准备运行版本', 'error')
    } finally { preparing.value.delete(project.repoId) }
  }

  return { target, tab, busy, preparing, trialViews, failure, services, counts, list, activeIn, open, refresh, operate, launchVersion, launchLocal }
})

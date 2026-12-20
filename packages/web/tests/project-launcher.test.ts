import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { LaunchStatus } from '@zephyr-kanban/core'
import { useLauncherStore } from '../src/stores/launcher.ts'
import { request } from '../src/api/client.ts'
import ProjectAccounts from '../src/components/overview/ProjectAccounts.vue'
import DshLaunchHelp from '../src/components/overview/DshLaunchHelp.vue'
import { listAccounts, accountPassword, saveAccount, deleteAccount } from '../src/components/overview/credentials.ts'

vi.mock('../src/api/client.ts', () => ({ request: vi.fn() }))
vi.mock('../src/components/overview/credentials.ts', () => ({
  listAccounts: vi.fn(), accountPassword: vi.fn(), saveAccount: vi.fn(), deleteAccount: vi.fn(),
}))
vi.mock('../src/toast.ts', () => ({ showToast: vi.fn() }))
const target = { id: 'atlas', repoId: 'atlas-api', name: 'API', path: '/fixture' }
const active = { repoId: target.repoId, phase: 'running', serviceId: 'server' } as LaunchStatus
const api = vi.mocked(request)

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('copies the pinned DSH trial command for a fresh local profile and leaves execution to the user', async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const head = 'a'.repeat(40)
  const help = mount(DshLaunchHelp, { props:{ head } })
  expect(help.text()).not.toContain('切换日常插件')
  expect(writeText).not.toHaveBeenCalled()
  await help.get('button').trigger('click')
  await flushPromises()
  const command = writeText.mock.calls[0]![0]
  expect(command).toContain(head)
  expect(command).toContain('npm exec --offline')
  expect(command).toContain('DSH_HOME="$trial/.dsh"')
  expect(command).toContain('plugin --profile web add "$PWD"')
  expect(command).toContain('--host 127.0.0.1 --port 0')
  expect(help.emitted('terminal')).toHaveLength(1)
  expect(api).not.toHaveBeenCalled()
  await help.get('button').trigger('click')
  await flushPromises()
  expect(help.get('pre').text()).toBe(command)
  expect(help.emitted('terminal')).toHaveLength(1)
  help.unmount()
})

it('offers switching the daily DSH profile only in the main directory after an explicit choice', async () => {
  const help = mount(DshLaunchHelp, { props:{ head:null, primary:true } })
  await help.get('button[aria-expanded]').trigger('click')
  expect(help.get('pre').text()).toContain('DSH_HOME')
  await help.get('button[aria-pressed=false]').trigger('click')
  expect(help.text()).toContain('按原命令重启 DSH Web')
  expect(help.get('pre').text()).not.toContain('DSH_HOME')
  expect(help.get('pre').text()).toContain('plugin --profile web add "$PWD"')
  expect(help.get('pre').text()).not.toContain('"$cli" web')
  expect(help.emitted('terminal')).toBeUndefined()
  help.unmount()
})

it('keeps a stale status refresh from overwriting a start and sends one action to the selected repository', async () => {
  const launcher = useLauncherStore()
  const prior = Promise.withResolvers<{ services: LaunchStatus[] }>()
  const operation = Promise.withResolvers<{ services: LaunchStatus[] }>()
  api.mockReturnValueOnce(prior.promise).mockReturnValueOnce(operation.promise)
  const poll = launcher.refresh()
  const start = launcher.operate(target, 'start', 'server')
  expect(await launcher.operate(target, 'start')).toBe(false)
  expect(api).toHaveBeenCalledTimes(2)
  expect(api).toHaveBeenLastCalledWith('/api/v1/launcher/atlas/actions?repoId=atlas-api',
    { method:'POST', body:JSON.stringify({action:'start', serviceId:'server'}) })
  operation.resolve({ services:[active] })
  expect(await start).toBe(true)
  prior.resolve({ services:[] })
  await poll
  expect(launcher.list(target.repoId)).toEqual([active])
  expect(launcher.list('atlas')).toEqual([])
  expect(launcher.busy.size).toBe(0)
})

it('opens configuration for build-only trials and never runs a watcher as the application', async () => {
  const launcher = useLauncherStore()
  const selection = { target:{name:'topic',oid:'new'}, sources:[] }
  const workspace = { id:'tree-1', path:'/full/preview', label:'独立检出', branch:null, head:'new', kind:'preview' }
  api.mockImplementation(async url => {
    if (url.includes('/previews?')) return {workspace}
    if (url.includes('workspaceId=tree-1')) return {workspace, services:[active], buildOnly:true}
    return {services:[]}
  })
  await launcher.launchVersion(target,selection)
  expect(launcher.target).toMatchObject({ trial:true, workspace, exact:true })
  expect(launcher.tab).toBe('config')
  expect(api.mock.calls.some(([url]) => url.includes('/actions'))).toBe(false)
})

it('restarts the clean target checkout after merging without stopping a live preview', async () => {
  const launcher = useLauncherStore()
  const main = { id:'primary', branch:'main', head:'latest', path:target.path, kind:'primary', label:'主目录' }
  const preview = { ...active, workspace:{ ...main, id:'tree-old', kind:'preview' } }
  launcher.services = [active,preview as LaunchStatus]
  api.mockImplementation(async (url) => {
    if (url.includes('/workspaces?')) return { workspaces:[main] }
    if (url.includes('/previews?')) throw new Error('must reuse the target')
    return {services:[active,preview]}
  })
  await launcher.launchVersion(target,{ target:{name:'main',oid:'latest'}, sources:[] },true)
  expect(launcher.target).toMatchObject({ ...target, workspace:main, exact:true })
  const calls = api.mock.calls.filter(([url]) => url.includes('/actions'))
  expect(calls).toHaveLength(1)
  expect(calls[0]![0]).toBe('/api/v1/launcher/atlas/actions?repoId=atlas-api')
  expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({
    action:'restart', expectedHead:'latest', expectedBranch:'main', exact:true,
  })
})

it('uses a pinned independent checkout for a dirty target and waits for an explicit install decision', async () => {
  const launcher = useLauncherStore()
  const selection = {target:{name:'main',oid:'new'},sources:[]}
  const workspace = { id:'tree-1', path:'/full/preview', label:'独立检出', branch:null, head:'new', kind:'preview' }
  api.mockImplementation(async url => {
    if (url.includes('/workspaces?')) return {workspaces:[{...workspace,id:'primary',branch:'main',dirty:true}]}
    if (url.includes('/previews?')) return {workspace}
    if (url.includes('workspaceId=tree-1')) return {workspace, services:[active],install:[{command:'npm ci'}]}
    return {services:[]}
  })
  await launcher.launchVersion(target,selection,true)
  expect(launcher.target?.workspace).toEqual(workspace)
  expect(api).toHaveBeenCalledWith('/api/v1/launcher/atlas/previews?repoId=atlas-api',
    {method:'POST',body:JSON.stringify(selection)})
  expect(api.mock.calls.some(([url]) => url.includes('/actions'))).toBe(false)
  expect(launcher.preparing.size).toBe(0)
  await launcher.operate(launcher.target!,'start',undefined,true)
  expect(api).toHaveBeenLastCalledWith('/api/v1/launcher/atlas/actions?repoId=atlas-api&workspaceId=tree-1',
    {method:'POST',body:JSON.stringify({action:'start',prepare:true,expectedHead:'new',exact:true,expectedBranch:null})})
})

it('copies credentials only on request and never emits a password to the server or rendered list', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('indexedDB', {})
  vi.stubGlobal('crypto', { subtle:{} })
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const account = { id:'user', label:'测试', username:'user@example.invalid', note:'' }
  const password = 'demo-only'
  vi.mocked(listAccounts).mockResolvedValue([account])
  vi.mocked(accountPassword).mockResolvedValue(password)
  const panel = mount(ProjectAccounts,{ props: {projectId:target.id} })
  await flushPromises()
  const click = async (title: string) => {
    await panel.findAll('button').find(b => b.text() === title)!.trigger('click')
    await flushPromises()
  }
  await click('复制账号')
  expect(writeText).toHaveBeenCalledWith(account.username)
  expect(accountPassword).not.toHaveBeenCalled()
  await click('复制密码')
  expect(accountPassword).toHaveBeenCalledWith('atlas',account.id)
  expect(writeText).toHaveBeenCalledWith(password)
  expect(panel.html()).not.toContain(password)
  await panel.get('[aria-label="编辑账号"]').trigger('click')
  expect(panel.get<HTMLInputElement>('input[type="password"]').element.value).toBe('')
  await panel.get('form').trigger('submit')
  await flushPromises()
  expect(saveAccount).toHaveBeenCalledWith('atlas',account,'')
  await panel.get('[aria-label="删除账号"]').trigger('click')
  expect(deleteAccount).not.toHaveBeenCalled()
  await click('确认删除')
  expect(deleteAccount).toHaveBeenCalledWith('atlas',account.id)
  expect(api).not.toHaveBeenCalled()
  panel.unmount()
})

it('does not offer plaintext storage when encrypted browser storage is unavailable', async () => {
  vi.stubGlobal('isSecureContext',false)
  const panel = mount(ProjectAccounts, { props: {projectId:target.id} })
  await flushPromises()
  expect(panel.get('[role=alert]').text()).toContain('HTTPS')
  expect(panel.find('input').exists()).toBe(false)
  expect(listAccounts).not.toHaveBeenCalled()
  panel.unmount()
})

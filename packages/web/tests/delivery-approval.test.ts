import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useLauncherStore } from '../src/stores/launcher.ts'
import { afterEach, expect, it, vi } from 'vitest'
import type { AcceptanceTrial, DeliveryPlan, LaunchStatus, MergeChoice } from '@zephyr-kanban/core'
import { api } from '../src/api/client.ts'
import DeliveryApproval from '../src/components/detail/DeliveryApproval.vue'
import JointTrial from '../src/components/overview/JointTrial.vue'

vi.mock('../src/api/client.ts', () => ({ api: { deliveryPlan: vi.fn(), recordTrial:vi.fn() } }))
const load = vi.mocked(api.deliveryPlan)
const choice: MergeChoice = {
  timing:'on-acceptance', method:'rebase-merge', cleanup:'keep',
  source:'fix/review-13', target:'codex/feature', sourceOid:'a'.repeat(40), targetOid:'b'.repeat(40),
}
const plan: Extract<DeliveryPlan, { kind: 'branch' }> = {
  kind:'branch', current:'feature/current', choice, ahead:4, behind:0, files:25, shared:0, pending:0,
  conflicts:[], error:null, hold:null,
}
let dispose: () => void
afterEach(() => { dispose?.(); load.mockReset() })
async function show(p: DeliveryPlan | null, confirmed = false) {
  load.mockResolvedValueOnce(p)
  const wrapper = mount(DeliveryApproval, {
    props: { id:'card', confirmed, busy:false, targets:[], target:'', rejection:'' },
  })
  dispose = () => wrapper.unmount()
  await flushPromises()
  return wrapper
}

it('keeps manual cards without a Git plan actionable and omits merge controls', async () => {
  const form = await show(null)
  expect(form.text()).toContain('没有关联的合并计划')
  expect(form.find('select').exists()).toBe(false)
  await form.get('.button-primary').trigger('click')
  expect(form.emitted('submit')).toHaveLength(1)
})

it('launches the source card repository and reviewed commit directly from an acceptance card', async () => {
  setActivePinia(createPinia())
  const start = vi.spyOn(useLauncherStore(),'launchVersion').mockResolvedValue()
  const launch = { id:'project', repoId:'second-repo', name:'Music', path:'/repo/server' }
  const form = await show({ ...plan, launch })
  await form.get('.acceptance-launch button').trigger('click')
  expect(start).toHaveBeenCalledWith(launch,{ target:{name:choice.source,oid:choice.sourceOid}, sources:[] })
  expect(form.emitted('submit')).toBeUndefined()
})

const launch = { id:'project', repoId:'second-repo', name:'Sample', path:'/repo' }
const trial:AcceptanceTrial = { mode:'branch', policy:'guided', version:'trial1', head:choice.sourceOid,
  branch:choice.source, target:choice.target, targetOid:choice.targetOid, checks:['Open the new inbox'] }

it('uses only running, matching versions and separates trial, approval and merge', async () => {
  setActivePinia(createPinia())
  const store = useLauncherStore()
  const form = await show({ ...plan, launch, trial })
  const { source:name, sourceOid:oid } = choice
  const workspace = { id:'preview1', kind:'preview', branch:null, head:oid, managed:true,
    path:'/checkout', label:'Trial', selection:{ target:{ name, oid }, sources:[] } } as const
  const live:LaunchStatus = { projectId:launch.id, repoId:launch.repoId, serviceId:'app', name:'Web', startedAt:1000,
    phase:'running', port:5312, pid:11, endedAt:null, url:'http://127.0.0.1:5312/', exitCode:null,
    workspace:{ ...workspace, selection:{target:{name,oid}, sources:[]} } }
  expect(form.text()).toContain('启动验收版')
  expect(form.find('.delivery-buttons .button-primary').exists()).toBe(false)
  expect(form.text()).toContain('驳回返工')
  for (const invalid of [{ ...live, repoId:'another' }, { ...live, serviceId:'@install' }, { ...live, buildOnly:true },
    { ...live, phase:'failed' as const, endedAt:1200 }, { ...live, workspace:{ ...live.workspace!, head:'old' } }]) {
    store.services = [invalid]
    await flushPromises()
    expect(form.find('.trial-confirm').exists()).toBe(false)
    expect(form.find('[aria-label="合并时机"]').exists()).toBe(false)
  }
  store.services = [live]
  await flushPromises()
  expect(form.get('.trial a').attributes('href')).toBe(live.url)
  expect(form.text()).toContain('Open the new inbox')
  vi.mocked(api.recordTrial).mockResolvedValueOnce({method:'launcher', version:trial.version, at:1010, note:'Web'})
  await form.get('.trial-confirm button').trigger('click')
  await flushPromises()
  expect(api.recordTrial).toHaveBeenCalledWith('card',{method:'launcher',version:'trial1',serviceId:'app',workspaceId:workspace.id,startedAt:1000})
  expect(form.emitted('submit')).toBeUndefined()
  expect(form.get('.delivery-buttons .button-primary').text()).toBe('验收并合并')
  await form.get('.delivery-buttons .button-primary').trigger('click')
  expect(form.emitted('submit')).toEqual([[choice]])
})

it('records only the chosen card in a combined preview and rejects a different target revision', async () => {
  const run:LaunchStatus = {
    projectId:launch.id, repoId:launch.repoId, serviceId:'app', name:'Web', startedAt:1000, phase:'running',
    port:5312, pid:11, endedAt:null, url:'http://127.0.0.1:5312/', exitCode:null,
    workspace:{ id:'combined', kind:'preview', branch:null, head:'joint', managed:true, path:'/checkout', label:'Joint',
      selection:{ target:{ name:choice.target, oid:choice.targetOid },
        sources:[{ name:choice.source, oid:choice.sourceOid },{name:'topic', oid:'new'}] } },
  }
  const cards = ['first','second'].map((id,i) => ({
    id, acceptanceId:id+'-test', title:'Item '+i, type:'task', cardNumber:i+1,
  })) as InstanceType<typeof JointTrial>['$props']['cards']
  load.mockResolvedValueOnce({ ...plan,launch,trial })
    .mockResolvedValueOnce({ ...plan,launch,trial:{ ...trial,branch:'topic',head:'new',targetOid:'old' } })
  vi.mocked(api.recordTrial).mockClear().mockResolvedValueOnce({method:'launcher',version:trial.version,at:1010,note:'Web'})
  const form = mount(JointTrial,{ props:{ cards,service:run } })
  dispose = () => form.unmount()
  await form.get('button').trigger('click')
  await flushPromises()
  expect(form.text()).toContain('Open the new inbox')
  await form.get('button.button-secondary').trigger('click')
  await flushPromises()
  expect(api.recordTrial).toHaveBeenCalledExactlyOnceWith('first-test',{
    version:trial.version,method:'launcher',workspaceId:'combined',serviceId:'app',startedAt:1000,
  })
  expect(form.emitted('tested')).toHaveLength(1)
  expect(form.get('[role="alert"]').text()).toContain('重新预检')
  expect(form.find('button.button-secondary').exists()).toBe(false)
})

it('allows a documented external trial on a direct project, with no automatic approval', async () => {
  setActivePinia(createPinia())
  const local = { ...trial, mode:'direct' as const, path:launch.path, fingerprint:'hash', branch:'main' }
  const form = await show({ kind:'direct', branch:'main',error:null,launch,trial:local })
  const launchLocal = vi.spyOn(useLauncherStore(),'launchLocal').mockResolvedValue()
  await form.get('.trial .run').trigger('click')
  expect(launchLocal).toHaveBeenCalledWith(launch,local)
  await form.get('.trial-line button').trigger('click')
  expect(form.get('.trial-confirm button').attributes('disabled')).toBeDefined()
  await form.get('textarea').setValue('  Verified on staging  ')
  vi.mocked(api.recordTrial).mockResolvedValueOnce({method:'external',version:'trial1',note:'Verified on staging',at:1000})
  await form.get('.trial-confirm button').trigger('click')
  await flushPromises()
  expect(api.recordTrial).toHaveBeenLastCalledWith('card',{method:'external',version:'trial1',note:'Verified on staging'})
  expect(form.emitted('submit')).toBeUndefined()
  expect(form.text()).toContain('验收通过')
  load.mockResolvedValueOnce({kind:'direct',branch:'main',error:null,launch,trial:{...local,policy:'launcher',version:'trial2'}})
  await form.get('[aria-label="重新检查合并"]').trigger('click')
  await flushPromises()
  expect(form.text()).not.toContain('已在其他环境验证')
  expect(form.find('.delivery-buttons .button-primary').exists()).toBe(false)
})

it('pins the local source and target when overriding just one approval', async () => {
  const form = await show(plan)
  expect(form.text()).toContain(choice.target)
  expect(form.text()).toContain('主目录保留在 feature/current')
  expect(form.text()).toContain('只更新本地，不推送')
  await form.get('[aria-label="合并方式"]').setValue('ff-only')
  await form.get('[aria-label="合并成功后"]').setValue('delete')
  await form.get('.button-primary').trigger('click')
  expect(form.emitted('submit')).toEqual([[{ ...choice, method:'ff-only', cleanup:'delete' }]])
  expect(plan.choice.cleanup).toBe('keep')
})

it('defaults to deferral when work must be saved, and allows verification without merging', async () => {
  const form = await show({ ...plan, hold:'请先储存改动', manualChecks:true })
  expect(form.text()).toContain('人工补验')
  expect(form.text()).toContain('请先储存改动')
  expect(form.get('.button-primary').text()).toBe('通过，暂不合并')
  await form.get('[aria-label="合并时机"]').setValue('on-acceptance')
  expect(form.get('.button-primary').attributes('disabled')).toBeDefined()
  await form.get('[aria-label="合并时机"]').setValue('manual')
  await form.get('.button-primary').trigger('click')
  expect(form.emitted('submit')).toEqual([[{ ...choice, timing:'manual' }]])
})

it('respects shared approvals and prevents a fast-forward of diverged history', async () => {
  const form = await show({ ...plan, pending:1, shared:1, behind:1 }, true)
  expect(form.find('[aria-label="合并时机"]').exists()).toBe(false)
  expect(form.get('.button-primary').attributes('disabled')).toBeDefined()
  expect(form.text()).toContain('请先验收')
  load.mockResolvedValueOnce({ ...plan, shared:1, behind:1 })
  await form.get('[aria-label="重新检查合并"]').trigger('click')
  await flushPromises()
  await form.get('[aria-label="合并方式"]').setValue('ff-only')
  expect(form.text()).toContain('分叉')
  expect(form.get('.button-primary').attributes('disabled')).toBeDefined()
  await form.get('[aria-label="合并方式"]').setValue('rebase-merge')
  expect(form.text()).toContain('改写源分支')
  await form.get('.button-primary').trigger('click')
  expect(form.emitted('submit')).toEqual([[choice]])
})

it('offers renewal instead of merge when an approved source gained commits', async () => {
  const previousOid = 'c'.repeat(40)
  const form = await show({ ...plan, previousOid, error:'源分支有新提交' }, true)
  expect(form.find('select').exists()).toBe(false)
  expect(form.get('.button-primary').text()).toBe('重新发起验收')
  await form.get('.button-primary').trigger('click')
  expect(form.emitted('reopen')).toEqual([[choice, previousOid]])
  expect(form.emitted('submit')).toBeUndefined()
})

it('omits merge options for direct work and drops late previews after changing cards', async () => {
  const form = await show({ kind:'direct', branch:'main', error:'请先切回 main' })
  expect(form.text()).toContain('无需合并')
  expect(form.get('.button-primary').attributes('disabled')).toBeDefined()
  const old = Promise.withResolvers<DeliveryPlan>()
  load.mockReturnValueOnce(old.promise)
  await form.setProps({ id:'old-request' })
  load.mockResolvedValueOnce({ kind:'direct', branch:'ready', error:null })
  await form.setProps({ id:'ready' })
  old.resolve(plan)
  await flushPromises()
  expect(form.text()).toContain('ready')
  expect(form.find('select').exists()).toBe(false)
  await form.get('.button-primary').trigger('click')
  expect(form.emitted('submit')).toEqual([[]])
})

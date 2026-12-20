import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DeliveryPlan, IntegrationSelection, OverviewCard, OverviewWorkspace, ProjectOverview } from '@zephyr-kanban/core'
import { api, request } from '../src/api/client.ts'
import { useLauncherStore } from '../src/stores/launcher.ts'
import ProjectDrawer from '../src/components/overview/ProjectOverview.vue'
import { cardState, deliveryAdvice, groupCards } from '../src/components/overview/overview.ts'

vi.mock('../src/api/client.ts', () => ({ request: vi.fn(), api: {
  deliveryPlan: vi.fn(), approve: vi.fn(), reject: vi.fn(), confirmMerge: vi.fn(), globalBoard: vi.fn(),
} }))
vi.mock('../src/toast.ts', () => ({ showToast: vi.fn() }))
const git = vi.hoisted(() => ({ load: vi.fn(), compare: vi.fn(), act: vi.fn(), rehearse: vi.fn() }))
vi.mock('../src/api/git.ts', () => ({ projectGit: () => git }))

const plan: Extract<DeliveryPlan, { kind: 'branch' }> = {
  kind: 'branch', current: 'main', ahead: 3, behind: 0, files: 41, shared: 0, pending: 0,
  conflicts: [], error: null, hold: null,
  choice: {
    timing: 'on-acceptance', method: 'rebase-merge', cleanup: 'keep',
    source: 'fix/review-23', target: 'release/v1', sourceOid: '5'.repeat(40), targetOid: '6'.repeat(40),
  },
}

const primary: OverviewWorkspace = {
  kind: 'primary', branch: 'main', head: '1234', path: '/repo', locked: false, slot: null,
  changes: { total: 0, staged: 0, unstaged: 0, untracked: 0, internal: 3, conflicts: 0, truncated: false },
  base: null, committed: null, ahead: null, behind: null, cards: [], issue: null,
}
const parent: OverviewCard = {
  id: 'parent', cardNumber: 23, title: '修复项目审查问题', type: 'feature', columnKey: 'test',
  parentId: null, phase: 'in_acceptance', running: false, manualChecks: false,
  target: 'release/v1', acceptanceId: 'accept-parent', verifiedHead: '5678', directBranch: null,
}
const tasks: OverviewCard[] = Array.from({ length: 20 }, (_, i) => ({
  ...parent, parentId: parent.id, id: 'task-' + i, type: 'bug', cardNumber: i + 2, title: '检查问题 ' + i, acceptanceId: null,
}))
const pending: OverviewWorkspace = {
  ...primary, kind: 'branch', head: '5678', branch: 'fix/review-23', path: null, base: 'release/v1',
  changes: null, ahead: 3, behind: 0, committed: 41, cards: [parent, ...tasks],
}
const tree: OverviewWorkspace = { ...primary, kind: 'worktree', branch: null, path: '/tree', slot: 'idle' }
function fixture(): ProjectOverview {
  return { checkedAt: 1000, projects: [
    { id: 'a', name:'reader', status: 'active', repos: [
      { id: 'a', name:'reader', path: '/repo', git:'ready', isPrimary:true, workspaces:[primary, tree, pending] },
    ] },
    { id: 'b', name:'second', status: 'active', repos: [
      { id: 'b', name:'second', path: '/second', git:'ready', isPrimary:true, workspaces:[{ ...primary, path: '/second',
        cards: [{ ...parent, id: 'second-parent', acceptanceId: 'accept-second', directBranch: 'main', target: null }] }] },
    ] },
  ] }
}

let dispose: () => void
beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.mocked(api.deliveryPlan).mockImplementation(async id => id === 'accept-second'
    ? { kind: 'direct', branch: 'main', error: null } : plan)
  vi.mocked(api.globalBoard).mockRejectedValue(new Error('offline'))
})
afterEach(() => {
  dispose?.()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})
async function show(data = fixture(), props: { showTrees?: boolean; initialProject?: string } = {}) {
  vi.mocked(request).mockImplementation(async url => url === '/api/v1/projects/overview'
    ? data : { services: [], counts: { a: 1, b: 0 } })
  const wrapper = mount(ProjectDrawer, {
    props: { suspended: false, ...props },
    global: { stubs: { BaseDialog: { template: '<main><slot name="header-extra" /><slot /></main>' } } },
  })
  dispose = () => wrapper.unmount()
  await flushPromises()
  return wrapper
}

it('shows one row per repo, folds 20 children and opens the exact acceptance card across repeated project numbers', async () => {
  const page = await show()
  expect(page.findAll('.pd-repo')).toHaveLength(2)
  expect(page.get('[data-key="accept"] span').text()).toBe('2')
  const row = page.get('[data-repo="a"]')
  expect(row.get('.pd-start').text()).toBe('启动主目录')
  await row.get('.pd-next').trigger('click')
  await flushPromises()
  expect(page.emitted('card')).toBeUndefined()
  expect(row.text()).toContain('20 项子任务')
  expect(row.find('.pd-children').exists()).toBe(false)
  expect(row.get('.pd-route').text()).toContain('来源分支fix/review-23')
  expect(row.get('.pd-route').text()).toContain('合入目标release/v1')
  expect(row.get('.pd-route').text()).toContain('41 个文件')
  await row.get('.pd-fold').trigger('click')
  expect(row.findAll('.pd-children button')).toHaveLength(20)
  await row.get('.delivery-box header .pd-link').trigger('click')
  await row.get('[data-section="trees"]').trigger('click')
  expect(row.text()).toContain('可自动复用，无需合并')
  await row.get('.pd-trees > .pd-link').trigger('click')
  expect(page.emitted('git')?.[0]).toEqual(['a', 'a', { tab: 'trees' }])
  await page.get('[data-repo="b"] .pd-next').trigger('click')
  await flushPromises()
  await page.get('[data-repo="b"] .delivery-box header .pd-link').trigger('click')
  expect(page.emitted('card')).toEqual([['accept-parent'], ['accept-second']])
  expect(api.approve).not.toHaveBeenCalled()
  expect(api.confirmMerge).not.toHaveBeenCalled()
  await page.get('[aria-label="second 开发账号"]').trigger('click')
  expect(useLauncherStore().target?.repoId).toBe('b')
  expect(useLauncherStore().tab).toBe('accounts')
  await page.get('[aria-label="配置启动 second"]').trigger('click')
  expect(useLauncherStore().tab).toBe('config')
})

it('retains search and task visibility when returning from Git or a card, and can open at the worktree filter', async () => {
  const page = await show(fixture(), { showTrees: true })
  expect(page.findAll('.pd-repo')).toHaveLength(1)
  expect(page.text()).toContain('/tree')
  await page.get('input').setValue('bug-04')
  expect(page.findAll('.pd-children button')).toHaveLength(1)
  await page.get('.pd-children button').trigger('click')
  expect(page.emitted('card')).toEqual([['task-2']])
  await page.setProps({ suspended:true })
  expect(page.find('.pd-repo').exists()).toBe(false)
  await page.setProps({ suspended:false })
  await flushPromises()
  expect(page.get('.pd-children button').text()).toContain('BUG-04')
  await page.get('[aria-label="清除搜索"]').trigger('click')
  await page.get('[data-key="all"]').trigger('click')
  expect(page.findAll('.pd-repo')).toHaveLength(2)
})

it('routes an accepted branch to its parent and never offers a second merge for direct work', async () => {
  const data = fixture()
  const branch = data.projects[0]!.repos[0]!.workspaces[2]!
  data.projects[0]!.repos[0]!.workspaces[2] = { ...branch, cards: [{ ...parent,
    phase:'awaiting_merge', columnKey:'release', acceptanceId:null }, ...tasks] }
  const page = await show(data, { initialProject:'b' })
  expect(page.findAll('.pd-repo')[0]?.attributes('data-repo')).toBe('b')
  expect(page.get('[data-repo="b"]').text()).toContain('直接修改 main · 无需合并')
  expect(page.get('[data-repo="b"] .pd-next').attributes('aria-expanded')).toBe('true')
  expect(page.find('.merge-options').exists()).toBe(false)
  await page.get('.delivery-box .button-primary').trigger('click')
  await flushPromises()
  expect(api.approve).toHaveBeenCalledWith('accept-second', undefined)
  expect(api.confirmMerge).not.toHaveBeenCalled()
  await page.get('[data-key="merge"]').trigger('click')
  expect(page.findAll('.pd-repo')).toHaveLength(1)
  expect(page.get('.pd-next').text()).toContain('合并分支')
  await page.get('.pd-next').trigger('click')
  await flushPromises()
  expect(api.confirmMerge).not.toHaveBeenCalled()
  await page.get('.pd-card-title').trigger('click')
  expect(page.emitted('card')).toEqual([['parent']])
  await page.get('.delivery-box .button-primary').trigger('click')
  await flushPromises()
  expect(api.confirmMerge).toHaveBeenCalledWith('parent', plan.choice)
  expect(cardState({ ...parent, directBranch:'main', phase:'merged', acceptanceId:null })).toBe('已验收')
})

it('checks the actual base, source version and primary edits independently of pooled worktrees', () => {
  const advice = (w: Partial<OverviewWorkspace>, p: OverviewWorkspace = primary) =>
    deliveryAdvice(groupCards([{ ...pending, ...w }])[0]!, p)
  expect(advice({ head:'moved' })).toContain('已变化')
  expect(advice({ ahead:null, behind:null })).toContain('无法比较')
  expect(advice({ kind:'worktree' })).toContain('源分支正在其他工作树使用')
  expect(deliveryAdvice(groupCards([pending])[0]!, primary, [{ ...tree, branch:parent.target }])).toContain('目标分支已在其他工作树检出')
  expect(advice({ ahead:0, behind:2 })).toContain('无需重复合并')
  expect(advice({ behind:2 })).toContain('分叉')
  expect(advice({}, { ...primary, branch: parent.target, changes: { ...primary.changes!, staged:1, total:1 } })).toContain('Stash')
  expect(advice({}, { ...primary, changes: { ...primary.changes!, staged:1, total:1 } })).toContain('主目录保留在 main')
  const groups = groupCards([{ ...primary, cards:tasks }, { ...pending, cards:[parent] }])
  expect(groups).toHaveLength(1)
  expect(groups[0]?.children).toHaveLength(20)
})

it('invalidates a stale delivery preview and sends an explicit version-pinned choice only after rechecking', async () => {
  git.compare.mockResolvedValueOnce({ sourceOid: 'moved', targetOid: plan.choice.targetOid })
  const page = await show()
  const row = page.get('[data-repo="a"]')
  await row.get('.pd-next').trigger('click')
  await flushPromises()
  await row.get('.pd-route button').trigger('click')
  await vi.waitFor(() => expect(row.text()).toContain('预检后分支已变化'))
  expect(git.compare).toHaveBeenCalledWith('refs/heads/fix/review-23', 'refs/heads/release/v1', expect.anything())
  expect(row.get('.button-primary').attributes('disabled')).toBeDefined()
  expect(api.approve).not.toHaveBeenCalled()
  vi.mocked(api.deliveryPlan).mockResolvedValueOnce({ ...plan, hold: '主目录有修改', choice: { ...plan.choice, sourceOid: 'new' } })
  await row.get('[aria-label="重新检查合并"]').trigger('click')
  await flushPromises()
  const timing = row.get('select[aria-label="合并时机"]')
  expect(row.get('.button-primary').text()).toBe('通过，暂不合并')
  await timing.setValue('on-acceptance')
  expect(row.get('.button-primary').attributes('disabled')).toBeDefined()
  await timing.setValue('manual')
  await row.get('.button-primary').trigger('click')
  await flushPromises()
  expect(api.approve).toHaveBeenCalledWith('accept-parent', { ...plan.choice, sourceOid: 'new', timing: 'manual' })
  expect(git.act).not.toHaveBeenCalled()
})

const base = {name:plan.choice.target, oid:plan.choice.targetOid}
const review = {name:plan.choice.source, oid:plan.choice.sourceOid}
const sibling = {name:'feat/bookmarks', oid:'7'.repeat(40)}
const alternative = {name:'feat/alternative', oid:'8'.repeat(40)}
function guideData() {
  const data = fixture()
  const workspaces = data.projects[0]!.repos[0]!.workspaces
  workspaces[1] = { ...tree, branch:sibling.name, head:sibling.oid, base:base.name, slot:null, ahead:1 }
  workspaces[2] = { ...pending, head:review.oid, cards:[parent,...tasks,
    { ...parent,id:'peer',cardNumber:41,acceptanceId:'peer-accept',title:'共享修复分支' }] }
  git.load.mockResolvedValue({
    head:'root', current:'main', base:'main', version:'v1', active:0, cards:[], files:[], remotes:[], stashes:[], trees:[],
    refs:[base,review,sibling,alternative].map(r => ({ ...r, kind:'local', ref:'refs/heads/'+r.name })),
  })
  git.rehearse.mockImplementation(async ({target,sources}:IntegrationSelection) => ({
    target, steps:sources.map(s => ({ ...s, state:s.name===alternative.name?'conflict':'ready', fastForward:s.name===review.name,
      conflicts:s.name===alternative.name?['book.ts']:[] })),
    impact:{ collisions:[], checks:[{files:4,conflicts:['query.py','export.py'],overlap:['query.py','export.py','index.js']}] },
  }))
  return data
}

it('groups shared cards by branch, reorders the cumulative preview and keeps the latest-version action locked', async () => {
  const launch = vi.spyOn(useLauncherStore(),'launchVersion').mockResolvedValue()
  const page = await show(guideData(),{initialProject:'a'})
  await page.get('[data-section="guide"]').trigger('click')
  await vi.waitFor(() => expect(page.text()).toContain('已包含 0 / 2'))
  const g = page.get('.merge-guide')
  expect(g.findAll('.guide-sources li')).toHaveLength(2)
  expect(g.get('.source-name').text()).toContain('FEA-23')
  expect(g.get('.source-name').text()).toContain('FEA-41')
  expect(g.get('.guide-state').text()).toBe('分支可快进')
  expect(g.text()).toContain('分支无冲突')
  expect(g.text()).toContain('预计有 2 个冲突')
  expect(g.get('.merge-impact details').text()).toContain('index.js')
  expect(g.get('.guide-finish button').attributes('disabled')).toBeDefined()
  expect(git.rehearse).toHaveBeenCalledWith({target:base,sources:[review,sibling]},expect.anything())
  await g.get('[aria-label="上移 feat/bookmarks"]').trigger('click')
  await vi.waitFor(() => expect(git.rehearse).toHaveBeenLastCalledWith({target:base,sources:[sibling,review]},expect.anything()))
  await g.get('.guide-phase .button-secondary').trigger('click')
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({repoId:'a'}),{target:base,sources:[sibling,review]},false)
  await g.get('.add-source').setValue(alternative.name)
  await vi.waitFor(() => expect(g.text()).toContain('book.ts'))
  expect(g.get('.guide-phase .button-secondary').attributes('disabled')).toBeDefined()
  await g.get('[aria-label="从计划移出 feat/alternative"]').trigger('click')
  await vi.waitFor(() => expect(g.text()).toContain('已包含 0 / 2'))
  expect(git.act).not.toHaveBeenCalled()
  expect(api.approve).not.toHaveBeenCalled()
})

it('requires the card decision to match both tips even when the target already contains the source', async () => {
  const data = guideData()
  git.rehearse.mockImplementation(async ({target,sources}:IntegrationSelection) => ({
    target, steps:sources.map(s=>({...s,state:'included',conflicts:[]})),
  }))
  const page = await show(data,{initialProject:'a'})
  await page.get('[data-section="guide"]').trigger('click')
  await vi.waitFor(() => expect(page.text()).toContain('已包含 2 / 2'))
  expect(page.get('.guide-finish button').attributes('disabled')).toBeDefined()
  vi.mocked(api.deliveryPlan).mockResolvedValueOnce({...plan,choice:{...plan.choice,targetOid:'other'}})
  await page.get('.next-merge button').trigger('click')
  await flushPromises()
  expect(page.text()).toContain('卡片版本与合并引导不一致')
  expect(page.get('.delivery-box .button-primary').attributes('disabled')).toBeDefined()
  expect(api.approve).not.toHaveBeenCalled()
  expect(git.act).not.toHaveBeenCalled()
})

it('prefills a worktree merge and sends its checked references without a push or deletion', async () => {
  const data = fixture()
  data.projects[0]!.repos[0]!.workspaces[1] = { ...tree, branch: 'feat/reader', slot: null, base: 'main', ahead: 1, behind: 0, committed: 2 }
  git.load.mockResolvedValue({
    current: 'main', base: 'main', head: 'base', version: 'v1', active: 0, cards: [], files: [], remotes: [],
    refs: ['main', 'feat/reader'].map(name => ({ name, kind: 'local', ref: 'refs/heads/' + name, oid: name === 'main' ? 'base' : 'tip' })),
    trees: [{ main: false, path: '/tree', branch: 'feat/reader', dirty: false }],
  })
  git.compare.mockResolvedValue({ sourceOid: 'tip', targetOid: 'base', conflicts: [], count: 1,
    files: 2, additions: 1, deletions: 0, commits: [], patch: '+example', fastForward: true })
  const page = await show(data)
  const row = page.get('[data-repo="a"]')
  await row.get('.pd-trees-link').trigger('click')
  await row.get('.pd-tree .button').trigger('click')
  await vi.waitFor(() => expect(row.find('.gm-inline-actions button:enabled').exists()).toBe(true))
  expect(git.compare).toHaveBeenCalledWith('refs/heads/feat/reader', 'refs/heads/main', expect.anything())
  expect(git.act).not.toHaveBeenCalled()
  await row.get('.gm-inline-actions button').trigger('click')
  await flushPromises()
  expect(git.act).toHaveBeenCalledTimes(1)
  expect(git.act).toHaveBeenCalledWith('v1', {
    type: 'merge', source: 'refs/heads/feat/reader', target: 'main', strategy: 'no-ff', sourceOid: 'tip', targetOid: 'base',
  }, expect.anything())
})

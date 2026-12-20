import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitRef, GitSnapshot } from '@zephyr-kanban/core'
import ProjectGitDialog from '../src/components/ProjectGitDialog.vue'
import { buttonByTextAny, getAny, textAny } from './support/dom.ts'
import { mountProbed } from './support/mount.ts'

const api = vi.hoisted(() => ({
  load: vi.fn(), init: vi.fn(), act: vi.fn(), history: vi.fn(), compare: vi.fn(), patch: vi.fn(), suggest: vi.fn(),
}))
vi.mock('../src/api/git.ts', () => ({ projectGit: () => api, repositories: async () => [{ id: 'test', path: '/test', name: 'Atlas', isPrimary: true }] }))

function branch(name: string, kind: 'local' | 'remote' = 'local'): GitRef {
  return {
    name, kind, ref: (kind === 'local' ? 'refs/heads/' : 'refs/remotes/') + name,
    oid: name, date: 1000, subject: 'commit subject', upstream: null, ahead: 0, behind: 0, gone: false,
  }
}
const repo: GitSnapshot = {
  root: '/test', current: 'dev', head: 'dev', version: 'v1', devBranch: 'main', base: 'main', fetchedAt: null, operation: null,
  refs: [branch('main'), { ...branch('dev'), upstream: 'refs/remotes/origin/dev', ahead: 2, behind: 1 }, branch('origin/remote', 'remote')],
  remotes: [{ name: 'origin', url: 'git@example.org:team/repo', pushUrl: 'git@example.org:team/repo', head: 'main' }],
  stashes: [], cards: [], files: [], active: 0, trees: [],
}

let wrapper: VueWrapper
async function show(snapshot: GitSnapshot | null = repo) {
  api.load.mockResolvedValue(snapshot)
  wrapper = mountProbed(ProjectGitDialog, {
    props: { project: { id: 'test', path: '/test', name: 'Atlas' } }, events: ['changed', 'close'],
  })
  await flushPromises()
}
async function click(text: string) {
  await buttonByTextAny(wrapper, text).trigger('click')
  await flushPromises()
}
beforeEach(() => {
  vi.resetAllMocks()
  api.history.mockResolvedValue({ commits: [], more: false })
  api.act.mockResolvedValue({ ok: true })
})
afterEach(() => {
  wrapper?.unmount()
  document.body.innerHTML = ''
})

describe('Git manager', () => {
  it('opens the requested comparison and sends managed merges through the linked acceptance card', async () => {
    api.compare.mockResolvedValue({ sourceOid:'dev', targetOid:'main', conflicts:[], count:1,
      files:1, additions:1, deletions:0, commits:[], patch:'+example', fastForward:true })
    api.load.mockResolvedValue({ ...repo, cards: [{
      id:'parent', title:'Review', number:23, branch:'dev', running:false, collaboration:true,
      delivery:{ cardId:'review-id', action:'accept', target:'main' },
    }] })
    wrapper = mountProbed(ProjectGitDialog, {
      props:{ project:{ id:'test', repoId:'test', path:'/test', name:'Atlas' },
        focus:{ tab:'branches', compare:{ source:'dev', target:'main' } } },
      events:['openCard','close','changed'],
    })
    await vi.waitFor(() => expect(textAny(wrapper)).toContain('去验收'))
    expect(api.compare).toHaveBeenCalledWith('refs/heads/dev', 'refs/heads/main', expect.anything())
    expect(textAny(wrapper)).toContain('合并目标为 main')
    expect(textAny(wrapper)).not.toContain('确认合并')
    await click('去验收')
    expect(wrapper.emitted('openCard')).toEqual([['review-id']])
    expect(api.act).not.toHaveBeenCalled()
  })

  it('labels reusable detached directories and avoids offering merge for the default branch', async () => {
    const tree = { path:'/test', main:true, branch:'main', managed:false, dirty:false, locked:false, ahead:null }
    await show({ ...repo, current:'main', trees:[tree, {
      ...tree, path:'/test/.zephyr/worktrees/task-1', main:false, branch:null, slot:'idle',
    }] })
    await getAny(wrapper, '.gm-nav button:nth-child(3)').trigger('click')
    await flushPromises()
    expect(textAny(wrapper)).toContain('空闲，可自动复用 · 无需合并')
    expect(textAny(wrapper)).not.toContain('比较与合并')
    expect(api.act).not.toHaveBeenCalled()
  })

  it('offers initialization on demand and opens the workspace before the first commit', async () => {
    await show(null)
    expect(textAny(wrapper)).toContain('/test')
    expect(api.init).not.toHaveBeenCalled()
    api.load.mockResolvedValue({ ...repo, head: null, current: 'main', refs: [] })
    await click('初始化仓库')
    expect(api.init).toHaveBeenCalledOnce()
    expect(wrapper.emitted('changed')).toHaveLength(1)
    expect(textAny(wrapper)).toContain('首次提交')
    expect(getAny(wrapper, '.gm-nav [aria-current]').text()).toContain('工作区')
    expect(api.act).not.toHaveBeenCalled()
  })

  it('handles non-repositories and retries after initialization', async () => {
    await show(null)
    expect(textAny(wrapper)).toContain('不是 Git 仓库')
    api.load.mockResolvedValue(repo)
    await click('重新读取')
    expect(textAny(wrapper)).toContain('origin/dev')
    expect(textAny(wrapper)).toContain('开发主分支')
  })

  it('keeps tags in the branch list and never checks out a same-named branch on tag selection', async () => {
    const tag = { ...branch('dev'), kind: 'tag' as const, ref: 'refs/tags/dev', oid: 'tag', commitOid: 'hash' }
    api.history.mockResolvedValue({ commits: [{ oid: 'hash', author: 'Test', subject: 'Release', date: 1000, parents: [] }], more: false })
    await show({ ...repo, refs: [...repo.refs, tag] })
    const nav = getAny(wrapper, '.gm-nav')
    expect(nav.findAll('button')).toHaveLength(5)
    expect(nav.text()).toContain('分支与历史')
    expect(nav.text()).not.toContain('标签')
    await click('标签')
    await getAny(wrapper, '.gm-branch:has(.gm-kind-tag) .gm-ref-name').trigger('click')
    await vi.waitFor(() => expect(api.history).toHaveBeenCalledWith(expect.objectContaining({ ref: 'refs/tags/dev' }), expect.anything()))
    expect(getAny(wrapper, '.gm-chip').text()).toBe('dev')
    await getAny(wrapper, '[aria-label="dev 标签 更多操作"]').trigger('click')
    const menu = getAny(wrapper, '.gm-menu')
    expect(menu.text()).toContain('推送标签')
    expect(menu.text()).not.toContain('删除远程分支')
    await click('删除本地标签')
    expect(api.act).not.toHaveBeenCalled()
    api.load.mockResolvedValue(repo)
    await getAny(wrapper, '.gm-form form').trigger('submit')
    await flushPromises()
    expect(api.act).toHaveBeenCalledWith('v1', { type: 'delete-tag', name: 'dev' }, expect.anything())
    expect(getAny(wrapper, '.gm-all').attributes('aria-pressed')).toBe('true')
  })

  it('creates the first tag from the current branch and selects its history', async () => {
    await show()
    await getAny(wrapper, '[aria-label="创建标签"]').trigger('click')
    await getAny(wrapper, '.gm-form input').setValue('v1')
    api.load.mockResolvedValue({ ...repo, refs: [...repo.refs, { ...branch('v1'), kind: 'tag', ref: 'refs/tags/v1' }] })
    await getAny(wrapper, '.gm-form form').trigger('submit')
    await flushPromises()
    expect(api.act).toHaveBeenCalledWith('v1', { type: 'tag', name: 'v1', base: 'refs/heads/dev', message: '' }, expect.anything())
    expect(getAny(wrapper, '.gm-scope').text()).toBe('v1')
    expect(getAny(wrapper, '.gm-branch.is-selected').text()).toContain('v1')
  })

  it('pulls only when confirmed and defaults to fast-forward with the actual upstream', async () => {
    await show()
    await click('拉取')
    expect(api.act).not.toHaveBeenCalled()
    await getAny(wrapper, '.gm-form form').trigger('submit')
    await flushPromises()
    expect(api.act).toHaveBeenCalledWith('v1', {
      type: 'pull', remote: 'origin', branch: 'dev', strategy: 'ff-only', track: false,
    }, expect.anything())
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })

  it('creates a local tracking branch from the full remote ref', async () => {
    await show()
    await click('拉到本地')
    await getAny(wrapper, '.gm-form form').trigger('submit')
    await flushPromises()
    expect(api.act).toHaveBeenCalledWith('v1', {
      type: 'create', mode: 'switch', base: 'refs/remotes/origin/remote', name: 'remote', track: true,
    }, expect.anything())
  })

  it('blocks conflict merges and displays the exact affected paths', async () => {
    api.compare.mockResolvedValue({ count: 1, commits: [], conflicts: ['src/hello.ts'], patch: '' })
    await show()
    await click('合并分支')
    await vi.waitFor(() => expect(textAny(wrapper)).toContain('src/hello.ts'))
    expect(getAny(wrapper, '.gm-form [type="submit"]').attributes('disabled')).toBeDefined()
    expect(api.act).not.toHaveBeenCalled()
  })

  it('requires the full remote name before destructive operations', async () => {
    await show()
    await getAny(wrapper, '[aria-label="origin/remote 更多操作"]').trigger('click')
    await click('删除远程分支')
    const submit = getAny(wrapper, '.gm-form [type="submit"]')
    expect(submit.attributes('disabled')).toBeDefined()
    await getAny(wrapper, '.gm-form input').setValue('remote')
    expect(submit.attributes('disabled')).toBeDefined()
    await getAny(wrapper, '.gm-form input').setValue('origin/remote')
    expect(submit.attributes('disabled')).toBeUndefined()
    expect(api.act).not.toHaveBeenCalled()
  })

  it('keeps the list usable after an error and prevents duplicate writes', async () => {
    const pending = Promise.withResolvers<void>()
    api.act.mockReturnValue(pending.promise)
    await show()
    await click('获取')
    await click('获取')
    expect(api.act).toHaveBeenCalledTimes(1)
    pending.reject(new Error('authentication failed'))
    await flushPromises()
    expect(textAny(wrapper)).toContain('authentication failed')
    expect(textAny(wrapper)).toContain('origin/remote')
    expect(buttonByTextAny(wrapper, '获取').attributes('disabled')).toBeUndefined()
  })
})

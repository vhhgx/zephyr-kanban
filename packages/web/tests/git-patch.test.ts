import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitComparison, GitPatch, GitPatchQuery } from '@zephyr-kanban/core'
import GitPatchView from '../src/components/git/GitPatch.vue'

const revision = { kind: 'compare', sourceOid: 'a'.repeat(40), targetOid: 'b'.repeat(40) } as const
const files = Array.from({ length: 41 }, (_, index) => ({ path: 'src/' + (index + 1) + '.ts', additions: 1, deletions: 0 }))
const comparison: GitComparison = {
  sourceOid: revision.sourceOid, targetOid: revision.targetOid, fastForward: true, count: 46, commits: [], conflicts: [],
  files: 41, fileList: files, additions: 41, deletions: 0, truncated: true, nextOffset: 262144,
  patch: files.slice(0, 3).map(f => 'diff --git a/' + f.path + ' b/' + f.path + '\n+change').join('\n'),
}
const loader = () => vi.fn<(query: GitPatchQuery, signal: AbortSignal) => Promise<GitPatch>>()
let wrapper: VueWrapper
afterEach(() => wrapper?.unmount())

describe('Git patch file navigation', () => {
  it('shows and filters every file even when only three headings fit, and restores the original comparison', async () => {
    const load = loader().mockResolvedValue({ patch: '+last change', truncated: false })
    const value = { ...comparison, fileList: [...files.slice(0, 40), { ...files[40]!, previousPath: '旧 文件.ts' }] }
    wrapper = mount(GitPatchView, { props: { value, load } })
    expect(wrapper.get('.all').text()).toContain('41')
    expect(wrapper.findAll('.gm-file-list button')).toHaveLength(41)
    expect(wrapper.findAll('.gm-file-picker option')).toHaveLength(42)
    expect(load).not.toHaveBeenCalled()
    const search = wrapper.get('input[type=search]')
    await search.setValue('旧 文件')
    expect(wrapper.findAll('.gm-file-list button')).toHaveLength(1)
    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true })
    search.element.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(true)
    await wrapper.get('.gm-file-list button').trigger('click')
    await vi.waitFor(() => expect(wrapper.get('pre').text()).toBe('+last change'))
    expect(load).toHaveBeenCalledWith({ ...revision, path: 'src/41.ts', previousPath: '旧 文件.ts' }, expect.anything())
    expect(wrapper.find('.gm-patch-pages').exists()).toBe(false)
    await wrapper.get('.all').trigger('click')
    expect(wrapper.get('pre').element.textContent).toBe(comparison.patch)
    expect(wrapper.findAll('.gm-file-list button')).toHaveLength(41)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('pages all changes and individual files independently and discards late responses', async () => {
    const slow = Promise.withResolvers<GitPatch>()
    const load = loader()
      .mockResolvedValueOnce({ patch: 'next page', truncated: false })
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ patch: 'selected', truncated: true, nextOffset: 262141 })
      .mockResolvedValueOnce({ patch: 'end', truncated: false })
    wrapper = mount(GitPatchView, { props: { value: comparison, load } })
    const next = () => wrapper.get('[aria-label="下一段差异"]').trigger('click')
    const select = (name: string) => wrapper.get('select').setValue(name)
    await next()
    await vi.waitFor(() => expect(wrapper.get('pre').text()).toBe('next page'))
    expect(load.mock.calls[0]![0]).toEqual({ ...revision, offset: '262144' })
    await select('src/3.ts')
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    await select('src/4.ts')
    await vi.waitFor(() => expect(wrapper.get('pre').text()).toBe('selected'))
    expect(load.mock.calls[1]![1].aborted).toBe(true)
    slow.resolve({ patch: 'stale', truncated: false })
    await flushPromises()
    expect(wrapper.get('pre').text()).toBe('selected')
    expect(load.mock.calls[2]![0]).toEqual({ ...revision, path: 'src/4.ts' })
    await next()
    await vi.waitFor(() => expect(wrapper.get('pre').text()).toBe('end'))
    expect(load.mock.calls[3]![0]).toEqual({ ...revision, path: 'src/4.ts', offset: '262141' })
    await wrapper.setProps({ value: { ...comparison, patch: 'new revision', sourceOid: 'c'.repeat(40) } })
    expect(wrapper.get('pre').text()).toBe('new revision')
    expect(wrapper.get('.all').attributes('aria-pressed')).toBe('true')
  })

  it('retries a failed commit file request with the same revision and returns to the first segment', async () => {
    const load = loader().mockRejectedValueOnce(new Error('read error'))
      .mockResolvedValueOnce({ patch: '+first', truncated: true, nextOffset: 9 })
      .mockResolvedValueOnce({ patch: 'rest', truncated: false })
      .mockResolvedValueOnce({ patch: '+first', truncated: true, nextOffset: 9 })
    const value = { patch: 'commit', fileList: files, truncated: false }
    wrapper = mount(GitPatchView, { props: { value, commitOid: revision.sourceOid, load } })
    await wrapper.get('.gm-file-list button').trigger('click')
    await vi.waitFor(() => expect(wrapper.get('[role=alert]').text()).toContain('read error'))
    await wrapper.get('[role=alert] button').trigger('click')
    await vi.waitFor(() => expect(wrapper.get('pre').text()).toBe('+first'))
    const query = { kind: 'commit', oid: revision.sourceOid, path: 'src/1.ts' }
    await wrapper.get('[aria-label="下一段差异"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.get('pre').text()).toBe('rest'))
    await wrapper.get('[aria-label="上一段差异"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.get('pre').text()).toBe('+first'))
    expect(load.mock.calls.map(([q]) => q)).toEqual([query, query, { ...query, offset: '9' }, query])
  })
})

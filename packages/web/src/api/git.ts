import type { ProjectRepository, GitAction, GitComparison, GitHistory, GitPatch, GitPatchQuery, GitSnapshot,
  GitMergeImpact, IntegrationSelection, IntegrationPlan } from '@zephyr-kanban/core'
import { request } from './client.ts'

export async function repositories(id: string, status = false, signal?: AbortSignal) {
  const url = '/api/v1/projects/' + encodeURIComponent(id) + '/repositories' + (status ? '?status=1' : '')
  return (await request<{ repos: ProjectRepository[] }>(url, signal ? { signal } : {})).repos
}

export function projectGit(id: string, repoId?: string) {
  const root = '/api/v1/projects/' + encodeURIComponent(id) + '/git'
  function url(path = '', params = new URLSearchParams()) {
    if (repoId) params.set('repoId', repoId)
    return root + path + (params.size ? '?' + params.toString() : '')
  }
  return {
    init() {
      return request(url('/init'), { method: 'POST', body: '{}' })
    },
    async load() {
      return (await request<{ repo: GitSnapshot | null }>(url())).repo
    },
    history(params: Record<string, string>, signal: AbortSignal) {
      return request<GitHistory>(url('/history', new URLSearchParams(params)), { signal })
    },
    compare(source: string, target: string, signal: AbortSignal) {
      return request<GitComparison>(url('/compare', new URLSearchParams({ source, target })), { signal })
    },
    rehearse(selection: IntegrationSelection, signal: AbortSignal) {
      return request<IntegrationPlan>(url('/rehearse'), { method:'POST', body:JSON.stringify(selection), signal })
    },
    checkStash(oid: string, signal: AbortSignal) {
      return request<GitMergeImpact>(url('/stash-check', new URLSearchParams({ oid })), { signal })
    },
    patch(query: GitPatchQuery, signal: AbortSignal) {
      return request<GitPatch>(url('/patch', new URLSearchParams(query)), { signal })
    },
    act(version: string, action: GitAction, signal: AbortSignal) {
      return request(url('/actions'), { method: 'POST', body: JSON.stringify({ version, action }), signal })
    },
    suggest(version: string, signal: AbortSignal) {
      return request<{ message: string; truncated: boolean }>(url('/message'), {
        method: 'POST', body: JSON.stringify({ version }), signal,
      })
    },
  }
}

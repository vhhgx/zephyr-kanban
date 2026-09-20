import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from '../src/api/client.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('API client', () => {
  it('returns the authoritative project list', async () => {
    const projects = [{
      id: 'project-1',
      name: 'Atlas',
      path: '/workspace/atlas',
      knowledgeDirectory: '/workspace/atlas/.zephyr/knowledge',
      status: 'active',
      revision: 0,
      createdAt: 1,
      updatedAt: 1,
    }]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ projects }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })))

    await expect(api.projects()).resolves.toEqual(projects)
  })

  it('sends structured project review options', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ trigger: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await api.reviewProject('project-1', {
      adapterType: 'claude',
      permissionMode: 'acceptEdits',
      reviewScope: ['architecture', 'tests'],
    })

    expect(fetchMock).toHaveBeenCalledWith('/api/v1/projects/project-1/review', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"reviewScope":["architecture","tests"]'),
    }))
  })

  it('normalizes server failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'invalid_transition', message: 'Cannot move card' },
    }), {
      status: 409,
      headers: { 'content-type': 'application/json' },
    })))

    await expect(api.moveCard('card-1', 'release', 'request-1')).rejects.toEqual(
      new ApiError('Cannot move card', 409, 'invalid_transition'),
    )
  })
})

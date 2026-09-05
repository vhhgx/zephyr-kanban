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
      knowledgeDirectory: '/workspace/atlas/.kanflow',
      status: 'active',
      createdAt: 1,
      updatedAt: 1,
    }]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ projects }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })))

    await expect(api.projects()).resolves.toEqual(projects)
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

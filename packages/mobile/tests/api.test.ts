import { describe, expect, it, vi } from 'vitest'
import { baseUrl, MobileApi } from '../src/api.js'

describe('mobile API', () => {
  it('normalizes the configured server and sends a bearer token', async () => {
    expect(baseUrl('https://example.test///')).toBe('https://example.test')
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ notifications: [] }) })
    vi.stubGlobal('fetch', fetchMock)
    const api = new MobileApi('https://example.test/', 'secret-token')

    await api.notifications()

    expect(fetchMock).toHaveBeenCalledWith('https://example.test/api/v1/notifications', expect.objectContaining({
      headers: expect.objectContaining({ authorization: 'Bearer secret-token' }),
    }))
  })
})

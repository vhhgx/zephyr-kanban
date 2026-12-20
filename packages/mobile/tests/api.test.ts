import { afterEach, describe, expect, it, vi } from 'vitest'
import { baseUrl, MobileApi } from '../src/api.js'

class FakeWebSocket {
  static calls: { url: string; protocols: string[] }[] = []
  constructor(url: string | URL, protocols: string | string[]) {
    FakeWebSocket.calls.push({ url: String(url), protocols: Array.isArray(protocols) ? protocols : [protocols] })
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('mobile API', () => {
  it('normalizes the configured server and sends a bearer token', async () => {
    expect(baseUrl('https://example.test///')).toBe('https://example.test')
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => JSON.stringify({ notifications: [] }) })
    vi.stubGlobal('fetch', fetchMock)
    const api = new MobileApi('https://example.test/', 'secret-token')

    await api.notifications()

    expect(fetchMock).toHaveBeenCalledWith('https://example.test/api/v1/notifications', expect.objectContaining({
      headers: expect.objectContaining({ authorization: 'Bearer secret-token' }),
    }))
  })

  it('passes the selected Agent and permission mode when continuing a card', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => '{}' })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('crypto', { randomUUID: () => 'request-1' })
    const api = new MobileApi('https://example.test', 'mobile-token')

    await api.comment('card/1', 'Use the existing API', true, { adapterType: 'claude', permissionMode: 'acceptEdits' })

    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://example.test/api/v1/cards/card%2F1/continue', expect.objectContaining({
      body: JSON.stringify({ requestId: 'request-1', adapterType: 'claude', permissionMode: 'acceptEdits' }),
    }))
  })

  it('loads a complete approval card detail for mobile deep links', async () => {
    const choice = { source:'topic', sourceOid:'aaa', target:'main', targetOid:'bbb', timing:'on-acceptance', method:'ff-only', cleanup:'keep' }
    const plan = { kind:'branch', choice, trial:{ branch:'topic', head:'aaa', receipt:{ note:'Checked locally' } } }
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      text: async () => JSON.stringify({ card: { id: 'card/1', title: 'Review', body: '', acceptanceCriteria: '', type: 'acceptance', columnKey: 'test' }, comments: [], checklist: [], subtasks: [] }),
    }).mockResolvedValueOnce({ ok:true, text:async () => JSON.stringify({ plan }) })
      .mockResolvedValueOnce({ ok:true, text:async () => '{}' })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('crypto', { randomUUID: () => 'approve-mobile' })
    const api = new MobileApi('https://example.test', 'mobile-token')

    const detail = await api.card('card/1')

    expect(detail.card.id).toBe('card/1')
    expect(detail.delivery).toEqual(plan)
    expect(fetchMock).toHaveBeenNthCalledWith(2,'https://example.test/api/v1/cards/card%2F1/delivery',expect.anything())
    await api.approve(detail.card.id, detail.delivery!.choice)
    expect(fetchMock).toHaveBeenNthCalledWith(3,'https://example.test/api/v1/cards/card%2F1/approve',expect.objectContaining({
      method:'POST', body:JSON.stringify({ requestId:'approve-mobile', merge:{ ...choice, timing:'manual' } }),
    }))
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/api/v1/cards/card%2F1', expect.objectContaining({
      headers: expect.objectContaining({ authorization: 'Bearer mobile-token' }),
    }))
  })

  it('authenticates Agent events and project terminals over bearer WebSocket subprotocols', () => {
    FakeWebSocket.calls = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const api = new MobileApi('https://example.test/', 'mobile-token')

    api.eventSocket('project one')
    api.terminalSocket('project/two', 96, 32)

    expect(FakeWebSocket.calls).toEqual([
      { url: 'wss://example.test/ws/events?projectId=project+one', protocols: ['zephyr-kanban', 'bearer.mobile-token'] },
      { url: 'wss://example.test/ws/terminal?projectId=project%2Ftwo&cols=96&rows=32', protocols: ['zephyr-kanban', 'bearer.mobile-token'] },
    ])
  })

  it('passes a persisted terminal session id when reconnecting', () => {
    FakeWebSocket.calls = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const api = new MobileApi('http://127.0.0.1:4178', 'mobile-token')

    api.terminalSocket('project-one', 80, 24, 'pty-session-1')

    expect(FakeWebSocket.calls[0]?.url).toBe('ws://127.0.0.1:4178/ws/terminal?projectId=project-one&cols=80&rows=24&sessionId=pty-session-1')
  })
})

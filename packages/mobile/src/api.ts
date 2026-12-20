export interface MobileCard {
  readonly id: string
  readonly projectId: string | null
  readonly mode?: 'development' | 'work'
  readonly title: string
  readonly body: string
  readonly acceptanceCriteria: string
  readonly type: 'project' | 'requirement' | 'bug' | 'task' | 'acceptance' | 'memo'
  readonly columnKey: string
}

export interface MobileChecklistItem {
  readonly id: string
  readonly cardId: string
  readonly title: string
  readonly completed: boolean
}

export interface MobileComment {
  readonly id: string
  readonly cardId: string
  readonly body: string
  readonly author: string
  readonly createdAt: number
}

export interface MobileDelivery {
  kind: 'direct' | 'legacy' | 'branch'
  choice?: { source: string; target: string; sourceOid: string; targetOid: string; timing: string; method: string; cleanup: string }
  error?: string | null
  automatic?: boolean
  trial?: { receipt?: { note: string }; branch: string | null; head: string | null }
}

export interface MobileCardDetail {
  readonly card: MobileCard
  readonly delivery?: MobileDelivery | null
  readonly comments: readonly MobileComment[]
  readonly checklist: readonly MobileChecklistItem[]
  readonly subtasks: readonly (MobileCard & { readonly checklist: readonly MobileChecklistItem[] })[]
}

export interface ApprovalNotification {
  readonly id: string
  readonly projectId: string
  readonly projectName: string
  readonly kind: 'review' | 'acceptance'
  readonly card: MobileCard
}

export interface ConnectionSettings {
  readonly serverUrl: string
  readonly token: string
  readonly biometric: boolean
}

export interface MobileProject {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly status: 'active' | 'paused' | 'archived'
}

export interface MobileBoard {
  readonly projects: readonly MobileProject[]
  readonly cards: readonly MobileCard[]
}

export interface MobileRuntime {
  readonly defaultAdapter: string
  readonly adapters: readonly {
    readonly type: string
    readonly permissionModes: readonly string[]
    readonly defaultPermissionMode: string | null
    readonly available: boolean
    readonly version: string | null
  }[]
}

function baseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

export class MobileApi {
  readonly serverUrl: string

  constructor(serverUrl: string, private readonly token: string) {
    this.serverUrl = baseUrl(serverUrl)
  }

  async notifications(): Promise<readonly ApprovalNotification[]> {
    return (await this.request<{ notifications: ApprovalNotification[] }>('/api/v1/notifications')).notifications
  }

  async board(): Promise<MobileBoard> {
    return await this.request<MobileBoard>('/api/v1/board')
  }

  async runtime(): Promise<MobileRuntime> {
    return await this.request<MobileRuntime>('/api/v1/runtime')
  }

  async card(cardId: string): Promise<MobileCardDetail> {
    const endpoint = '/api/v1/cards/' + encodeURIComponent(cardId)
    const detail = await this.request<MobileCardDetail>(endpoint)
    if (detail.card.type !== 'acceptance') return detail
    const { plan } = await this.request<{ plan: MobileDelivery | null }>(endpoint + '/delivery')
    return { ...detail, delivery:plan }
  }

  async approve(cardId: string, choice?: MobileDelivery['choice']): Promise<void> {
    await this.request(`/api/v1/cards/${encodeURIComponent(cardId)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ requestId: crypto.randomUUID(), merge: choice && { ...choice, timing:'manual' } }),
    })
  }

  async reject(cardId: string, feedback: string): Promise<void> {
    await this.request(`/api/v1/cards/${encodeURIComponent(cardId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ requestId: crypto.randomUUID(), feedback }),
    })
  }

  async stop(cardId: string): Promise<void> {
    await this.request(`/api/v1/cards/${encodeURIComponent(cardId)}/stop`, { method: 'POST' })
  }

  async comment(cardId: string, body: string, sendToAgent: boolean, options: { adapterType?: string; permissionMode?: string } = {}): Promise<void> {
    await this.request(`/api/v1/cards/${encodeURIComponent(cardId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    })
    if (sendToAgent) {
      await this.request(`/api/v1/cards/${encodeURIComponent(cardId)}/continue`, {
        method: 'POST',
        body: JSON.stringify({ requestId: crypto.randomUUID(), ...options }),
      })
    }
  }

  notificationSocket(): WebSocket {
    const url = new URL(this.serverUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.pathname = '/ws/notifications'
    url.search = ''
    return new WebSocket(url, ['zephyr-kanban', `bearer.${this.token}`])
  }

  eventSocket(projectId: string): WebSocket {
    return this.socket('/ws/events', { projectId })
  }

  terminalSocket(projectId: string, cols = 80, rows = 24, sessionId?: string): WebSocket {
    return this.socket('/ws/terminal', {
      projectId,
      cols: String(cols),
      rows: String(rows),
      ...(sessionId === undefined ? {} : { sessionId }),
    })
  }

  private socket(path: string, query: Record<string, string>): WebSocket {
    const url = new URL(this.serverUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.pathname = path
    url.search = new URLSearchParams(query).toString()
    return new WebSocket(url, ['zephyr-kanban', `bearer.${this.token}`])
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`${this.serverUrl}${path}`, {
      ...init,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${this.token}`,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
    })
    // 先判状态再解析：非 JSON / 204 响应不应让解析错误掩盖真实 HTTP 错误。
    const text = await response.text()
    let body: (T & { error?: { message?: string } }) | null = null
    if (text !== '') {
      try { body = JSON.parse(text) as T & { error?: { message?: string } } } catch { body = null }
    }
    if (!response.ok) throw new Error(body?.error?.message ?? `Request failed (${response.status})`)
    return (body ?? ({} as T))
  }
}

export { baseUrl }

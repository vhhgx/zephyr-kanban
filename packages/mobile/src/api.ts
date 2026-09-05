export interface MobileCard {
  readonly id: string
  readonly projectId: string
  readonly title: string
  readonly body: string
  readonly acceptanceCriteria: string
  readonly type: 'project' | 'requirement' | 'bug' | 'task' | 'acceptance'
  readonly columnKey: string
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

  async approve(cardId: string): Promise<void> {
    await this.request(`/api/v1/cards/${encodeURIComponent(cardId)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ requestId: crypto.randomUUID() }),
    })
  }

  async reject(cardId: string, feedback: string): Promise<void> {
    await this.request(`/api/v1/cards/${encodeURIComponent(cardId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ requestId: crypto.randomUUID(), feedback }),
    })
  }

  async comment(cardId: string, body: string, sendToAgent: boolean): Promise<void> {
    await this.request(`/api/v1/cards/${encodeURIComponent(cardId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    })
    if (sendToAgent) {
      await this.request(`/api/v1/cards/${encodeURIComponent(cardId)}/continue`, {
        method: 'POST',
        body: JSON.stringify({ requestId: crypto.randomUUID() }),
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

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`${this.serverUrl}${path}`, {
      ...init,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${this.token}`,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
    })
    const body = await response.json() as T & { error?: { message?: string } }
    if (!response.ok) throw new Error(body.error?.message ?? `Request failed (${response.status})`)
    return body
  }
}

export { baseUrl }

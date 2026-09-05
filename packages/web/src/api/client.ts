import type {
  BoardSnapshot,
  Card,
  CardType,
  ColumnKey,
  CreateCardRequest,
  CreateProjectRequest,
  MoveCardResult,
  Project,
  Comment,
  Execution,
  KnowledgeEntry,
  KnowledgeFile,
} from '@zephyr-kanban/core'

export interface CardDetail {
  readonly card: Card
  readonly comments: readonly Comment[]
  readonly executions: readonly Execution[]
}

export interface AuthStatus {
  readonly configured: boolean
  readonly loopback: boolean
  readonly authenticated: boolean
}

export interface ApprovalNotification {
  readonly id: string
  readonly projectId: string
  readonly projectName: string
  readonly card: Card
  readonly kind: 'review' | 'acceptance'
}

let bearerToken: string | null = null
let csrfToken: string | null = null

function cookie(name: string): string | null {
  const prefix = `${name}=`
  const entry = document.cookie.split(';').map(item => item.trim()).find(item => item.startsWith(prefix))
  return entry === undefined ? null : decodeURIComponent(entry.slice(prefix.length))
}

export function configureBearer(token: string | null): void {
  bearerToken = token
}

export class ApiError extends Error {
  override readonly name = 'ApiError'

  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message)
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      accept: 'application/json',
      ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(bearerToken === null ? {} : { authorization: `Bearer ${bearerToken}` }),
      ...(['GET', 'HEAD'].includes(init?.method ?? 'GET') ? {} : { 'x-csrf-token': csrfToken ?? cookie('zephyr_csrf') ?? '' }),
      ...init?.headers,
    },
  })
  const body = await response.json() as T & { error?: { code?: string; message?: string } }
  if (!response.ok) {
    throw new ApiError(
      body.error?.message ?? `Request failed with status ${response.status}`,
      response.status,
      body.error?.code ?? 'request_failed',
    )
  }
  return body
}

export const api = {
  async authStatus(): Promise<AuthStatus> {
    return await request<AuthStatus>('/api/v1/auth/status')
  },

  async login(password: string): Promise<void> {
    const result = await request<{ csrfToken: string }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    })
    csrfToken = result.csrfToken
  },

  async setup(setupToken: string, password: string): Promise<void> {
    const result = await request<{ csrfToken: string }>('/api/v1/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ setupToken, password }),
    })
    csrfToken = result.csrfToken
  },

  async projects(): Promise<readonly Project[]> {
    return (await request<{ projects: Project[] }>('/api/v1/projects')).projects
  },

  async board(projectId: string): Promise<BoardSnapshot> {
    return await request<BoardSnapshot>(`/api/v1/projects/${encodeURIComponent(projectId)}/board`)
  },

  async createProject(input: CreateProjectRequest): Promise<Project> {
    return (await request<{ project: Project }>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    })).project
  },

  async createCard(input: {
    projectId: string
    type: Exclude<CardType, 'project'>
    title: string
    body?: string
    acceptanceCriteria?: string
  }): Promise<Card> {
    return (await request<{ card: Card }>('/api/v1/cards', {
      method: 'POST',
      body: JSON.stringify(input satisfies CreateCardRequest),
    })).card
  },

  async moveCard(cardId: string, toColumnKey: ColumnKey, requestId: string): Promise<MoveCardResult> {
    return await request<MoveCardResult>(`/api/v1/cards/${encodeURIComponent(cardId)}/transitions`, {
      method: 'POST',
      body: JSON.stringify({ toColumnKey, requestId, triggeredBy: 'drag' }),
    })
  },

  async card(cardId: string): Promise<CardDetail> {
    return await request<CardDetail>(`/api/v1/cards/${encodeURIComponent(cardId)}`)
  },

  async addComment(cardId: string, body: string): Promise<Comment> {
    return (await request<{ comment: Comment }>(`/api/v1/cards/${encodeURIComponent(cardId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    })).comment
  },

  async approve(cardId: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ requestId: crypto.randomUUID() }),
    })
  },

  async reject(cardId: string, feedback: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ requestId: crypto.randomUUID(), feedback }),
    })
  },

  async continueCard(cardId: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/continue`, {
      method: 'POST',
      body: JSON.stringify({ requestId: crypto.randomUUID() }),
    })
  },

  async stopCard(cardId: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/stop`, { method: 'POST' })
  },

  async knowledge(projectId: string): Promise<readonly KnowledgeEntry[]> {
    return (await request<{ entries: KnowledgeEntry[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/knowledge`)).entries
  },

  async knowledgeFile(projectId: string, file: KnowledgeFile): Promise<{ markdown: string; html: string }> {
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/knowledge/${encodeURIComponent(file)}`)
  },

  async notifications(): Promise<readonly ApprovalNotification[]> {
    return (await request<{ notifications: ApprovalNotification[] }>('/api/v1/notifications')).notifications
  },

  async renderMarkdown(markdown: string): Promise<string> {
    return (await request<{ html: string }>('/api/v1/markdown/render', {
      method: 'POST',
      body: JSON.stringify({ markdown }),
    })).html
  },
}

import type {
  BoardSnapshot,
  Card,
  CardType,
  ColumnKey,
  CreateCardRequest,
  CreateProjectRequest,
  MoveCardResult,
  Project,
} from '@zephyr-kanban/core'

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
    headers: {
      accept: 'application/json',
      ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }),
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
}

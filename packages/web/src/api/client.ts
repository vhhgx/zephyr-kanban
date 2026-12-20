import { uuid } from '../uuid.ts'
import type {
  BoardSnapshot,
  DeliveryPlan,
  TrialInput,
  TrialReceipt,
  MergeChoice,
  Flow,
  Step,
  Plan,
  GlobalBoardSnapshot,
  MemoNotice,
  ReviewFixRequest,
  Card,
  CardTreeNode,
  CardType,
  ColumnKey,
  CreateCardRequest,
  CreateProjectRequest,
  GlobalSettings,
  MoveCardResult,
  Project,
  UpdateSettingsInput,
  Comment,
  Execution,
  KnowledgeEntry,
  KnowledgeFile,
  AgentRunOptions,
  ProjectStatus,
  CardPriority,
  CardChange,
  ChecklistItem,
  DocumentAnnotation,
  DocumentFile,
  DocumentReview,
  DocumentRoot,
  RequirementSession,
  RequirementSessionMessage,
  SessionFeatureInput,
  SessionFeatureLink,
  SessionFeaturePreview,
  SessionSnapshot,
  Transition,
  GitInfo,
  GitDiffFilePatch,
  GitDiffScope,
  GitDiffSummary,
} from '@zephyr-kanban/core'

export type { RequirementSession, RequirementSessionMessage }

export interface PendingPlan {
  readonly since: number
  readonly mode: Plan['mode']
  readonly steps: readonly Step[]
  readonly sensitiveFiles?: readonly string[]
  readonly extraFiles?: readonly string[]
  readonly branch?: string | undefined
  readonly workspace: string
}

export type PlanDecision =
  | { action: 'approve'; steps?: Step[] }
  | { action: 'reject'; text: string }
  | { action: 'solo' }

export interface CardDetail {
  readonly sourceMemo?: MemoNotice | null
  readonly pendingPlan?: PendingPlan | null
  readonly canAssign?: boolean
  readonly canSetScope?: boolean
  readonly moduleProgress?: ReturnType<import('@zephyr-kanban/core').KanbanCore['system']['summary']>
  readonly card: Card
  readonly collaborationState?: {
    readonly phase: NonNullable<Card['phase']>
    readonly manualChecks?: boolean
    readonly since?: number
    readonly question?: string
    readonly options?: readonly string[]
    readonly note: string | null
    readonly reason: string | null
  } | null
  readonly comments: readonly Comment[]
  readonly executions: readonly Execution[]
  readonly checklist: readonly ChecklistItem[]
  readonly subtasks: readonly CardTreeNode[]
  readonly changes: readonly CardChange[]
  readonly transitions: readonly Transition[]
  readonly documentReview: (DocumentReview & { readonly annotations: readonly DocumentAnnotation[] }) | null
}

export interface ContextPreview {
  readonly stablePrefix: string
  readonly dynamicSuffix: string
  readonly prompt: string
}

export interface AccessTokenInfo {
  readonly id: string
  readonly label: string
  readonly scopes: readonly string[]
  readonly createdAt: number
  readonly lastUsedAt: number | null
  readonly revokedAt: number | null
}

export interface IssuedToken {
  readonly id: string
  readonly token: string
  readonly label: string
  readonly scopes: readonly string[]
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
  readonly kind: 'review' | 'acceptance' | 'plan'
}

export interface ManagedWorktree {
  readonly repoId: string
  readonly repoName: string
  readonly projectId: string
  readonly projectName: string
  readonly projectPath: string
  readonly cardId: string
  readonly cardTitle: string
  readonly cardColumn: string
  readonly branch: string
  readonly worktreePath: string | null
  readonly exists: boolean
  readonly dirty: boolean
  readonly target: string | null
  readonly ahead: number
}

export interface GitBranch {
  readonly name: string
  readonly head: string
  readonly subject: string
}

export interface ProjectWorktree {
  readonly cardId: string | null
  readonly cardTitle: string
  readonly branch: string
  readonly worktreePath: string | null
  readonly available: boolean
}

export interface RuntimeAdapter {
  readonly supportsBoardAnalysis?: boolean
  readonly supportsAssistantMemory?: boolean
  readonly type: string
  readonly permissionModes: readonly string[]
  readonly defaultPermissionMode: string | null
  readonly silentModes: { readonly review: string; readonly write: string } | null
  readonly available: boolean
  readonly version: string | null
}

export interface RuntimeInfo {
  readonly defaultAdapter: string
  readonly assistantMemoryIsolation?: boolean
  readonly adapters: readonly RuntimeAdapter[]
}

export interface AdapterModelOption {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly isDefault?: boolean
}

export interface AdapterModelsResult {
  readonly adapterType: string
  readonly source: 'cli' | 'config' | 'preset'
  readonly models: readonly AdapterModelOption[]
  readonly supportedEfforts: readonly string[]
  readonly error?: string
}

export interface DirectoryListing {
  readonly path: string
  readonly parent: string | null
  readonly directories: readonly { readonly name: string; readonly path: string }[]
  readonly shortcuts: readonly { readonly name: string; readonly path: string }[]
  /** 可用根：Windows 为各盘符，其它平台为文件系统根。 */
  readonly roots: readonly { readonly name: string; readonly path: string }[]
}

let bearerToken: string | null = null
let csrfToken: string | null = null

function cookie(name: string): string | null {
  const prefix = `${name}=`
  const entry = document.cookie.split(';').map(item => item.trim()).find(item => item.startsWith(prefix))
  if (entry === undefined) return null
  const raw = entry.slice(prefix.length)
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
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

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      accept: 'application/json',
      ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(bearerToken === null ? {} : { authorization: `Bearer ${bearerToken}` }),
      ...(['GET', 'HEAD'].includes((init?.method ?? 'GET').toUpperCase()) ? {} : { 'x-csrf-token': csrfToken ?? cookie('zephyr_csrf') ?? '' }),
      ...init?.headers,
    },
  })
  // 先判状态再解析：204/非 JSON 响应不能让 JSON 解析错误掩盖真实 HTTP 错误。
  const text = await response.text()
  let body: (T & { error?: { code?: string; message?: string } }) | null = null
  if (text !== '') {
    try { body = JSON.parse(text) as T & { error?: { code?: string; message?: string } } }
    catch { body = null }
  }
  if (!response.ok) {
    throw new ApiError(
      body?.error?.message ?? `Request failed with status ${response.status}`,
      response.status,
      body?.error?.code ?? 'request_failed',
    )
  }
  return (body ?? ({} as T))
}

export const api = {
  request,
  
  async createRequirementSession(projectId: string | null, title = ''): Promise<RequirementSession> {
    return (await request<{ session: RequirementSession }>('/api/v1/requirement-sessions', { method: 'POST', body: JSON.stringify({ projectId, title }) })).session
  },
  async requirementSession(id: string): Promise<{ session: RequirementSession; messages: readonly { id:string; sessionId:string; role:string; content:string; channel?:'answer'|'reasoning'|null; createdAt:number }[] }> {
    return await request(`/api/v1/requirement-sessions/${encodeURIComponent(id)}`)
  },
  async addRequirementMessage(id: string, role: 'user'|'assistant'|'system', content: string, channel?: 'answer'|'reasoning'): Promise<{ id: string }> {
    return (await request<{ message: { id: string } }>(`/api/v1/requirement-sessions/${encodeURIComponent(id)}/messages`, { method:'POST', body: JSON.stringify({ role, content, ...(channel === undefined ? {} : { channel }) }) })).message
  },
  async updateRequirementMessage(id: string, messageId: string, content: string): Promise<void> {
    await request(`/api/v1/requirement-sessions/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`, { method:'PATCH', body: JSON.stringify({ content }) })
  },
  async updateRequirementSession(id: string, status: RequirementSession['status'], draftContent: string): Promise<void> {
    await request(`/api/v1/requirement-sessions/${encodeURIComponent(id)}`, { method:'PATCH', body: JSON.stringify({ status, draftContent }) })
  },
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

  async logout(): Promise<void> {
    try {
      await request('/api/v1/auth/logout', { method: 'POST' })
    } finally {
      csrfToken = null
    }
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

  async globalBoard(): Promise<GlobalBoardSnapshot> {
    return await request<GlobalBoardSnapshot>('/api/v1/board')
  },

  async createProject(input: CreateProjectRequest): Promise<Project> {
    return (await request<{ project: Project }>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    })).project
  },

  async boardAction(card: Card, action: import('@zephyr-kanban/core').BoardAction, adapterType?: string) {
    return request<import('@zephyr-kanban/core').BoardActionResult>(`/api/v1/cards/${encodeURIComponent(card.id)}/board-action`, {
      method: 'POST', body: JSON.stringify({ action, expectedUpdatedAt: card.updatedAt, adapterType }),
    })
  },

  async assignProject(card: Card, projectId: string | null): Promise<Card> {
    return (await request<{ card: Card }>(`/api/v1/cards/${encodeURIComponent(card.id)}/project`, {
      method: 'PUT', body: JSON.stringify({ projectId, expectedUpdatedAt: card.updatedAt }),
    })).card
  },

  async createCard(input: {
    repoScope?: readonly string[]
    projectId: string | null
    mode?: 'development' | 'work'
    type: Exclude<CardType, 'project'>
    title: string
    body?: string
    acceptanceCriteria?: string
    columnKey?: ColumnKey
    parentCardId?: string
    versionCardId?: string | null
    priority?: CardPriority
    tags?: readonly string[]
    dueAt?: number | null
    sessionId?: string | null
    sessionAdapterType?: string | null
  }): Promise<Card> {
    return (await request<{ card: Card }>('/api/v1/cards', {
      method: 'POST',
      body: JSON.stringify(input satisfies CreateCardRequest),
    })).card
  },

  async updateCard(cardId: string, input: {
    repoScope?: readonly string[]
    expectedUpdatedAt?: number
    title?: string
    body?: string
    acceptanceCriteria?: string
    priority?: CardPriority
    tags?: readonly string[]
    dueAt?: number | null
    versionCardId?: string | null
  }): Promise<Card> {
    return (await request<{ card: Card }>(`/api/v1/cards/${encodeURIComponent(cardId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    })).card
  },

  /** 按版本容器发布：版本卡与归入它的待发布卡一起进入已上线列。 */
  async releaseVersion(cardId: string, requestId: string): Promise<readonly Card[]> {
    return (await request<{ cards: Card[] }>(`/api/v1/cards/${encodeURIComponent(cardId)}/release`, {
      method: 'POST',
      body: JSON.stringify({ requestId }),
    })).cards
  },

  async addSubtask(cardId: string, title: string): Promise<Card> {
    return (await request<{ card: Card }>(`/api/v1/cards/${encodeURIComponent(cardId)}/subtasks`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    })).card
  },

  async addChecklistItem(cardId: string, title: string): Promise<ChecklistItem> {
    return (await request<{ item: ChecklistItem }>(`/api/v1/cards/${encodeURIComponent(cardId)}/checklist`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    })).item
  },

  async updateChecklistItem(cardId: string, itemId: string, input: { title?: string; completed?: boolean }): Promise<ChecklistItem> {
    return (await request<{ item: ChecklistItem }>(`/api/v1/cards/${encodeURIComponent(cardId)}/checklist/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    })).item
  },

  async deleteChecklistItem(cardId: string, itemId: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/checklist/${encodeURIComponent(itemId)}`, { method: 'DELETE' })
  },

  /**
   * 迁移卡片。`triggeredBy` 必须由调用方声明：拖拽是 'drag'，详情面板改状态是 'manual'。
   * 恒定写 'drag' 会让 `transitions.triggered_by` 与活动流把人工改状态误标成拖拽。
   */
  async moveCard(cardId: string, toColumnKey: ColumnKey, requestId: string, options: AgentRunOptions & { beforeCardId?: string; triggeredBy?: 'drag' | 'manual' | 'automatic' } = {}): Promise<MoveCardResult> {
    return await request<MoveCardResult>(`/api/v1/cards/${encodeURIComponent(cardId)}/transitions`, {
      method: 'POST',
      body: JSON.stringify({ toColumnKey, requestId, triggeredBy: options.triggeredBy ?? 'drag', ...options }),
    })
  },

  async startReviewFixes(projectId: string, input: ReviewFixRequest): Promise<Card> {
    return (await request<{ card: Card }>(`/api/v1/projects/${encodeURIComponent(projectId)}/review-fixes`, {
      method: 'POST', body: JSON.stringify(input),
    })).card
  },

  async reorderCard(cardId: string, beforeCardId?: string): Promise<Card> {
    return (await request<{ card: Card }>(`/api/v1/cards/${encodeURIComponent(cardId)}/reorder`, {
      method: 'POST',
      body: JSON.stringify(beforeCardId === undefined ? {} : { beforeCardId }),
    })).card
  },

  async archivedCards(projectId?: string): Promise<readonly Card[]> {
    const query = projectId === undefined || projectId === '' ? '' : `?projectId=${encodeURIComponent(projectId)}`
    return (await request<{ cards: Card[] }>(`/api/v1/cards/archived${query}`)).cards
  },

  async archiveCard(cardId: string): Promise<Card> {
    return (await request<{ card: Card }>(`/api/v1/cards/${encodeURIComponent(cardId)}/archive`, { method: 'POST' })).card
  },

  async restoreCard(cardId: string): Promise<Card> {
    return (await request<{ card: Card }>(`/api/v1/cards/${encodeURIComponent(cardId)}/restore`, { method: 'POST' })).card
  },

  async card(cardId: string): Promise<CardDetail> {
    const path = `/api/v1/cards/${encodeURIComponent(cardId)}`
    const detail = await request<CardDetail>(path)
    const state = detail.collaborationState
    // 兼容正在跑任务、尚未重启的旧服务，仅为待审批卡读取缺少的计划。
    if (state?.phase === 'awaiting_approval' && detail.card.type !== 'integration' &&
        detail.card.projectId && detail.pendingPlan === undefined) {
      const query = new URLSearchParams({ project: detail.card.projectId, card: cardId })
      const legacy = await request<{ states: Record<string, Flow> }>(
        '/api/v1/collaboration?' + query,
      ).catch(() => null)
      const flow = legacy?.states[cardId]
      if (flow?.phase !== 'awaiting_approval' || !flow.plan ||
          (state.since !== undefined && state.since !== flow.since)) return detail
      return { ...detail, pendingPlan: {
        since: flow.since, mode: flow.plan.mode, steps: flow.plan.steps,
        branch: flow.directBranch ?? flow.branch,
        workspace: flow.directBranch ? '当前分支' : flow.inPlace || !flow.branch ? '项目目录' : '工作树',
      } }
    }
    if (state?.phase !== 'awaiting_answer' || state.options !== undefined) return detail
    // 旧服务的 note 将问题和选项拼在一起。只使用与当前问题吻合的原始记录，保留多行问题。
    type Artifact = { kind: string; payload: { question?: string; options?: string[] } }
    const history = await request<{ artifacts: Artifact[] }>(path + '/artifacts').catch(() => null)
    const pending = history?.artifacts.find(item => item.kind === 'QUESTION')?.payload
    if (!pending?.question || !Array.isArray(pending.options) ||
      [pending.question, ...pending.options].join('\n') !== state.note) return detail
    return { ...detail, collaborationState: { ...state, question: pending.question, options: pending.options } }
  },

  async cardContext(cardId: string): Promise<ContextPreview> {
    return await request<ContextPreview>(`/api/v1/cards/${encodeURIComponent(cardId)}/context`)
  },

  async cardGitDiffSummary(
    cardId: string,
    options: { scope?: GitDiffScope; base?: string; groupId?: string } = {},
  ): Promise<{ cwd: string; hasRunScope?: boolean; summary: GitDiffSummary }> {
    const params = new URLSearchParams()
    if (options.scope) params.set('scope', options.scope)
    if (options.base) params.set('base', options.base)
    if (options.groupId) params.set('groupId', options.groupId)
    const qs = params.toString()
    return await request<{ cwd: string; hasRunScope?: boolean; summary: GitDiffSummary }>(`/api/v1/cards/${encodeURIComponent(cardId)}/git-diff${qs ? `?${qs}` : ''}`)
  },

  async cardGitDiffFile(cardId: string, file: string, options: { scope?: GitDiffScope; base?: string } = {}): Promise<GitDiffFilePatch> {
    const params = new URLSearchParams({ file })
    if (options.scope) params.set('scope', options.scope)
    if (options.base) params.set('base', options.base)
    return (await request<{ file: GitDiffFilePatch }>(`/api/v1/cards/${encodeURIComponent(cardId)}/git-diff?${params.toString()}`)).file
  },

  async projectGitDiffSummary(projectId: string, options: { scope?: GitDiffScope; base?: string; repoId?: string | undefined } = {}): Promise<{ cwd: string; summary: GitDiffSummary }> {
    const params = new URLSearchParams()
    if (options.repoId) params.set('repoId', options.repoId)
    if (options.scope) params.set('scope', options.scope)
    if (options.base) params.set('base', options.base)
    const qs = params.toString()
    return await request<{ cwd: string; summary: GitDiffSummary }>(`/api/v1/projects/${encodeURIComponent(projectId)}/git-diff${qs ? `?${qs}` : ''}`)
  },

  async projectGitDiffFile(projectId: string, file: string, options: { scope?: GitDiffScope; base?: string; repoId?: string | undefined } = {}): Promise<GitDiffFilePatch> {
    const params = new URLSearchParams({ file })
    if (options.repoId) params.set('repoId', options.repoId)
    if (options.scope) params.set('scope', options.scope)
    if (options.base) params.set('base', options.base)
    return (await request<{ file: GitDiffFilePatch }>(`/api/v1/projects/${encodeURIComponent(projectId)}/git-diff?${params.toString()}`)).file
  },

  async addComment(cardId: string, body: string): Promise<Comment> {
    return (await request<{ comment: Comment }>(`/api/v1/cards/${encodeURIComponent(cardId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    })).comment
  },

  async deliveryPlan(cardId: string, signal: AbortSignal): Promise<DeliveryPlan | null> {
    return (await request<{ plan: DeliveryPlan | null }>('/api/v1/cards/' + encodeURIComponent(cardId) + '/delivery', { signal })).plan
  },

  async recordTrial(cardId: string, input: TrialInput): Promise<TrialReceipt> {
    return (await request<{ receipt: TrialReceipt }>('/api/v1/cards/' + encodeURIComponent(cardId) + '/approve/trial', {
      method: 'POST', body: JSON.stringify(input),
    })).receipt
  },

  async reopenAcceptance(cardId: string, previousOid: string, sourceOid: string): Promise<void> {
    await request('/api/v1/cards/' + encodeURIComponent(cardId) + '/approve/reopen', {
      method: 'POST', body: JSON.stringify({ previousOid, sourceOid }),
    })
  },

  async confirmMerge(cardId: string, merge: MergeChoice): Promise<void> {
    await request('/api/v1/cards/' + encodeURIComponent(cardId) + '/approve/merge', {
      method: 'POST', body: JSON.stringify({ merge }),
    })
  },

  async approve(cardId: string, merge?: MergeChoice): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ requestId: uuid(), merge }),
    })
  },

  async convertRequirementToDocument(cardId: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/convert-document`, {
      method: 'POST', body: JSON.stringify({ requestId: uuid() }),
    })
  },

  async digestMemo(cardId: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/digest-memo`, {
      method: 'POST', body: JSON.stringify({ requestId: uuid() }),
    })
  },

  async reject(cardId: string, feedback: string, targetCardId?: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ requestId: uuid(), feedback, targetCardId }),
    })
  },

  async continueCard(cardId: string, options: AgentRunOptions = {}): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/continue`, {
      method: 'POST',
      body: JSON.stringify({ requestId: uuid(), ...options }),
    })
  },

  async stopCard(cardId: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/stop`, { method: 'POST' })
  },

  async decidePlans(expectedPlans: Record<string, number>, decision: PlanDecision): Promise<void> {
    const { action, ...payload } = decision
    await request('/api/v1/collaboration/' + action, {
      method: 'POST',
      body: JSON.stringify({ ids: Object.keys(expectedPlans), expectedPlans, ...payload }),
    })
  },

  async answerCard(cardId: string, text: string, expectedSince?: number): Promise<void> {
    await request('/api/v1/collaboration/answer', {
      method: 'POST',
      body: JSON.stringify({ ids: [cardId], text, expectedSince }),
    })
  },

  async retryBlockedCard(cardId: string, selection?: { adapterType: string; permissionMode: string; expectedSince: number }): Promise<void> {
    await request('/api/v1/collaboration/retry', {
      method: 'POST',
      body: JSON.stringify({ ids: [cardId], ...selection }),
    })
  },

  async cancelQueued(cardId: string): Promise<number> {
    return (await request<{ cancelled: number }>(`/api/v1/cards/${encodeURIComponent(cardId)}/cancel-queued`, { method: 'POST' })).cancelled
  },

  async knowledge(projectId: string): Promise<readonly KnowledgeEntry[]> {
    return (await request<{ entries: KnowledgeEntry[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/knowledge`)).entries
  },

  async knowledgeFile(projectId: string, file: KnowledgeFile): Promise<{ markdown: string; html: string }> {
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/knowledge/${encodeURIComponent(file)}`)
  },

  async updateKnowledgeFile(projectId: string, file: KnowledgeFile, content: string): Promise<{ archived: boolean; words: number; markdown: string; html: string }> {
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/knowledge/${encodeURIComponent(file)}`, {
      method: 'PATCH', body: JSON.stringify({ content }),
    })
  },

  async setKnowledgeInjected(projectId: string, file: KnowledgeFile, injected: boolean): Promise<void> {
    await request(`/api/v1/projects/${encodeURIComponent(projectId)}/knowledge/${encodeURIComponent(file)}/injected`, {
      method: 'PATCH', body: JSON.stringify({ injected }),
    })
  },

  async knowledgeArchives(projectId: string): Promise<readonly string[]> {
    return (await request<{ files: string[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/knowledge-archives`)).files
  },

  async knowledgeArchive(projectId: string, name: string): Promise<{ markdown: string; html: string }> {
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/knowledge-archive/${encodeURIComponent(name)}`)
  },

  async knowledgeContextPreview(projectId: string, cardId?: string | null): Promise<string> {
    const query = cardId ? `?cardId=${encodeURIComponent(cardId)}` : ''
    return (await request<{ prompt: string }>(`/api/v1/projects/${encodeURIComponent(projectId)}/knowledge-context${query}`)).prompt
  },

  async notifications(): Promise<readonly ApprovalNotification[]> {
    return (await request<{ notifications: ApprovalNotification[] }>('/api/v1/notifications')).notifications
  },

  async runtime(): Promise<RuntimeInfo> {
    return await request<RuntimeInfo>('/api/v1/runtime')
  },

  async checkAssistantMemory(adapterType: string): Promise<void> {
    await request('/api/v1/runtime/assistant-memory?adapterType=' + encodeURIComponent(adapterType))
  },

  async adapterModels(type: string, refresh = false): Promise<AdapterModelsResult> {
    const query = refresh ? '?refresh=1' : ''
    return await request<AdapterModelsResult>(`/api/v1/runtime/adapters/${encodeURIComponent(type)}/models${query}`)
  },

  async tokens(): Promise<readonly AccessTokenInfo[]> {
    return (await request<{ tokens: AccessTokenInfo[] }>('/api/v1/tokens')).tokens
  },

  async createToken(label: string, scopes: readonly string[]): Promise<IssuedToken> {
    return (await request<{ token: IssuedToken }>('/api/v1/tokens', {
      method: 'POST',
      body: JSON.stringify({ label, scopes }),
    })).token
  },

  async revokeToken(tokenId: string): Promise<void> {
    await request(`/api/v1/tokens/${encodeURIComponent(tokenId)}/revoke`, { method: 'POST' })
  },

  async settings(): Promise<GlobalSettings> {
    return (await request<{ settings: GlobalSettings }>('/api/v1/settings')).settings
  },

  async updateSettings(input: UpdateSettingsInput): Promise<GlobalSettings> {
    return (await request<{ settings: GlobalSettings }>('/api/v1/settings', {
      method: 'PUT',
      body: JSON.stringify(input),
    })).settings
  },

  async directories(path?: string): Promise<DirectoryListing> {
    return await request<DirectoryListing>(`/api/v1/admin/directories${path === undefined ? '' : `?path=${encodeURIComponent(path)}`}`)
  },

  async projectExecutions(projectId: string): Promise<readonly Execution[]> {
    return (await request<{ executions: Execution[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/executions`)).executions
  },

  async uploadAttachment(
    projectId: string,
    input: { readonly filename: string; readonly mimeType: string; readonly dataBase64: string },
  ): Promise<ProjectAttachment> {
    return (await request<{ attachment: ProjectAttachment }>(`/api/v1/projects/${encodeURIComponent(projectId)}/attachments`, {
      method: 'POST',
      body: JSON.stringify(input),
    })).attachment
  },

  /** 执行输出回放：后打开的 Agent 窗口用它拿到该执行已落盘的 stdout/stderr 历史。 */
  async executionOutput(executionId: string): Promise<string> {
    return (await request<{ output: string }>(`/api/v1/executions/${encodeURIComponent(executionId)}/output`)).output
  },

  async gitInfo(projectId: string, repoId?: string, cardId?: string): Promise<GitInfo & { systemPlan?: boolean }> {
    const query = new URLSearchParams()
    if (repoId) query.set('repoId', repoId)
    if (cardId) query.set('cardId', cardId)
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/git-info?${query}`)
  },

  async projectBranches(projectId: string): Promise<{ branches: readonly GitBranch[]; devBranch: string | null }> {
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/git-branches`)
  },

  async createBranch(projectId: string, name: string, base?: string): Promise<readonly GitBranch[]> {
    return (await request<{ branches: GitBranch[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/git-branches`, {
      method: 'POST',
      body: JSON.stringify({ name, ...(base === undefined ? {} : { base }) }),
    })).branches
  },

  async setDevBranch(projectId: string, devBranch: string | null): Promise<Project> {
    return (await request<{ project: Project }>(`/api/v1/projects/${encodeURIComponent(projectId)}/dev-branch`, {
      method: 'PUT',
      body: JSON.stringify({ devBranch }),
    })).project
  },

  async worktrees(): Promise<readonly ManagedWorktree[]> {
    return (await request<{ worktrees: ManagedWorktree[] }>('/api/v1/worktrees')).worktrees
  },

  async mergeWorktree(cardId: string): Promise<{ branch: string; target: string }> {
    return await request(`/api/v1/cards/${encodeURIComponent(cardId)}/git-merge`, { method: 'POST' })
  },

  async removeWorktree(cardId: string): Promise<void> {
    await request(`/api/v1/cards/${encodeURIComponent(cardId)}/git-worktree`, { method: 'DELETE' })
  },

  async projectWorktrees(projectId: string, cardId?: string): Promise<readonly ProjectWorktree[]> {
    return (await request<{ worktrees: ProjectWorktree[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/worktrees${cardId ? '?cardId=' + encodeURIComponent(cardId) : ''}`)).worktrees
  },

  async attachWorktree(cardId: string, branch: string): Promise<Card> {
    return (await request<{ card: Card }>(`/api/v1/cards/${encodeURIComponent(cardId)}/git-attach`, {
      method: 'POST',
      body: JSON.stringify({ branch }),
    })).card
  },

  async reviewProject(projectId: string, options: AgentRunOptions = {}, requestId: string = uuid()): Promise<void> {
    await request(`/api/v1/projects/${encodeURIComponent(projectId)}/review`, {
      method: 'POST',
      body: JSON.stringify({ requestId, ...options }),
    })
  },

  async setProjectStatus(projectId: string, status: ProjectStatus): Promise<Project> {
    return (await request<{ project: Project }>(`/api/v1/projects/${encodeURIComponent(projectId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    })).project
  },

  async releaseProject(projectId: string, version?: string): Promise<readonly Card[]> {
    return (await request<{ cards: Card[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/release`, {
      method: 'POST',
      body: JSON.stringify({ requestId: uuid(), ...(version?.trim() ? { version: version.trim() } : {}) }),
    })).cards
  },

  eventSocket(projectId: string): WebSocket {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    return new WebSocket(`${protocol}//${location.host}/ws/events?projectId=${encodeURIComponent(projectId)}`)
  },

  sessionEventSocket(sessionId: string): WebSocket {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    return new WebSocket(`${protocol}//${location.host}/ws/events?sessionId=${encodeURIComponent(sessionId)}`)
  },

  async listRequirementSessions(projectId?: string): Promise<readonly RequirementSession[]> {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
    return (await request<{ sessions: RequirementSession[] }>(`/api/v1/requirement-sessions${query}`)).sessions
  },

  async getRequirementSession(id: string): Promise<{ session: RequirementSession; messages: readonly RequirementSessionMessage[]; running?: boolean; turn?: SessionSnapshot | null }> {
    return await request(`/api/v1/requirement-sessions/${encodeURIComponent(id)}`)
  },

  async previewSessionFeatures(sessionId: string, messageId: string): Promise<SessionFeaturePreview> {
    return request(`/api/v1/requirement-sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/features`)
  },

  async createSessionFeatures(sessionId: string, messageId: string, input: SessionFeatureInput): Promise<{
    created: readonly Card[]; links: readonly SessionFeatureLink[]
  }> {
    return request(`/api/v1/requirement-sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/features`,
      { method: 'POST', body: JSON.stringify(input) })
  },

  async updateRequirementSessionMeta(id: string, patch: { title?: string; projectId?: string | null }): Promise<RequirementSession> {
    return (await request<{ session: RequirementSession }>(`/api/v1/requirement-sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })).session
  },

  async deleteRequirementSession(id: string): Promise<void> {
    await request(`/api/v1/requirement-sessions/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  async uploadSessionImage(
    id: string,
    input: { readonly filename: string; readonly mimeType: string; readonly dataBase64: string },
  ): Promise<Pick<ProjectAttachment, 'filename' | 'originalName'>> {
    return (await request<{ attachment: Pick<ProjectAttachment, 'filename' | 'originalName'> }>(
      `/api/v1/requirement-sessions/${encodeURIComponent(id)}/attachments`,
      { method: 'POST', body: JSON.stringify(input) },
    )).attachment
  },

  async runRequirementSession(
    id: string,
    input: {
      content: string
      reviewMessageId?: string
      boardMode?: 'development' | 'work'
      adapterType?: string
      permissionMode?: string
      projectId?: string | null
      attachedCardIds?: readonly string[]
      attachedDocumentPaths?: readonly string[]
      images?: readonly Pick<ProjectAttachment, 'filename' | 'originalName'>[]
    },
  ): Promise<{ session: RequirementSession; userMessage: RequirementSessionMessage; adapterType: string; permissionMode: string | null; running: true }> {
    return await request(`/api/v1/requirement-sessions/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },

  async stopRequirementSession(id: string): Promise<{ stopped: boolean }> {
    return await request(`/api/v1/requirement-sessions/${encodeURIComponent(id)}/stop`, { method: 'POST' })
  },

  async documentIndex(projectId: string): Promise<{ roots: readonly DocumentRoot[]; files: readonly DocumentFile[] }> {
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/document-roots`)
  },

  async addDocumentRoot(projectId: string, label: string, path: string, create = false): Promise<DocumentRoot> {
    return (await request<{ root: DocumentRoot }>(`/api/v1/projects/${encodeURIComponent(projectId)}/document-roots`, {
      method: 'POST',
      body: JSON.stringify({ label, path, create }),
    })).root
  },

  async removeDocumentRoot(projectId: string, rootId: string): Promise<void> {
    await request(`/api/v1/projects/${encodeURIComponent(projectId)}/document-roots/${encodeURIComponent(rootId)}`, { method: 'DELETE' })
  },

  async readDocument(projectId: string, filePath: string): Promise<{ readonly path: string; readonly markdown: string }> {
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/documents/content?path=${encodeURIComponent(filePath)}`)
  },

  async startDocumentReview(projectId: string, filePath: string): Promise<DocumentReviewDetail> {
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/document-reviews`, {
      method: 'POST',
      body: JSON.stringify({ filePath }),
    })
  },
  async startRemoteDocumentReview(projectId: string, url: string, title?: string): Promise<DocumentReviewDetail> {
    return await request(`/api/v1/projects/${encodeURIComponent(projectId)}/document-reviews/remote`, { method:'POST', body: JSON.stringify({ url, title }) })
  },

  async documentReview(reviewId: string): Promise<DocumentReviewDetail> {
    return await request(`/api/v1/document-reviews/${encodeURIComponent(reviewId)}`)
  },

  async refreshDocumentReview(reviewId: string): Promise<DocumentReviewDetail> {
    return await request(`/api/v1/document-reviews/${encodeURIComponent(reviewId)}/refresh`, { method: 'POST' })
  },

  async addDocumentAnnotation(reviewId: string, input: { startOffset: number; endOffset: number; quote: string; sourceText: string; comment: string }): Promise<DocumentAnnotation> {
    return (await request<{ annotation: DocumentAnnotation }>(`/api/v1/document-reviews/${encodeURIComponent(reviewId)}/annotations`, {
      method: 'POST',
      body: JSON.stringify(input),
    })).annotation
  },

  async resolveDocumentAnnotation(reviewId: string, annotationId: string, resolved: boolean): Promise<DocumentAnnotation> {
    return (await request<{ annotation: DocumentAnnotation }>(`/api/v1/document-reviews/${encodeURIComponent(reviewId)}/annotations/${encodeURIComponent(annotationId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ resolved }),
    })).annotation
  },

  async renderMarkdown(markdown: string): Promise<string> {
    return (await request<{ html: string }>('/api/v1/markdown/render', {
      method: 'POST',
      body: JSON.stringify({ markdown }),
    })).html
  },

  async routingDecisions(filters: {
    projectId?: string
    purpose?: string
    mode?: string
    adapter?: string
    limit?: number
    offset?: number
  } = {}): Promise<readonly RoutingDecision[]> {
    const params = new URLSearchParams()
    if (filters.projectId) params.set('projectId', filters.projectId)
    if (filters.purpose) params.set('purpose', filters.purpose)
    if (filters.mode) params.set('mode', filters.mode)
    if (filters.adapter) params.set('adapter', filters.adapter)
    if (filters.limit !== undefined) params.set('limit', String(filters.limit))
    if (filters.offset !== undefined) params.set('offset', String(filters.offset))
    const query = params.toString()
    return (await request<{ decisions: RoutingDecision[] }>(`/api/v1/routing-decisions${query ? `?${query}` : ''}`)).decisions
  },

  async routingPurposes(): Promise<readonly PurposeOption[]> {
    return (await request<{ purposes: PurposeOption[] }>('/api/v1/routing/purposes')).purposes
  },

  /** 启动一次编排；planOnly 只生成计划不执行。 */
  async orchestrate(cardId: string, input: { planOnly?: boolean; goal?: string; requestId?: string } = {}): Promise<OrchestrateResponse> {
    return await request<OrchestrateResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}/orchestrate`, {
      method: 'POST',
      body: JSON.stringify(input),
    })
  },

  async runGroup(groupId: string): Promise<RunGroupDetail> {
    return (await request<{ runGroup: RunGroupDetail }>(`/api/v1/run-groups/${encodeURIComponent(groupId)}`)).runGroup
  },

  async stopRunGroup(groupId: string): Promise<{ stopped: number }> {
    return await request<{ stopped: number }>(`/api/v1/run-groups/${encodeURIComponent(groupId)}/stop`, { method: 'POST' })
  },
}

/** worker 执行结果（与后端 OrchestrationService.WorkerOutcome 对齐）。 */
export interface RunWorkerOutcome {
  readonly key: string
  readonly status: 'succeeded' | 'failed' | 'skipped'
  readonly summary: string | null
  readonly executionId: string | null
}

export interface OrchestrateResponse {
  readonly groupId: string
}

export interface RunPlanPayload {
  readonly goal: string
  readonly workers: readonly {
    readonly key: string
    readonly title: string
    readonly instruction: string
    readonly adapter: string
    readonly model?: string
    readonly permissionMode?: string
    readonly gitIsolation?: 'none' | 'worktree'
    readonly writeClass?: 'read-only' | 'doc-write' | 'code-write'
    readonly scope?: readonly string[]
    readonly dependsOn: readonly string[]
    readonly acceptanceCriteria: string
  }[]
  readonly synthesis: string
}

/** 主 Agent 质检评判：只是给人工的建议，引擎不会据此自动重跑 worker。 */
export interface RunVerdict {
  readonly decision: 'pass' | 'rework'
  readonly summary: string
  readonly issues: readonly string[]
  readonly reworkWorkers: readonly { readonly key: string; readonly feedback: string }[]
}

export interface RunGroupDetail {
  readonly id: string
  readonly plan: RunPlanPayload | null
  readonly executions: readonly Execution[]
  readonly progress: { readonly completed: number; readonly total: number }
  readonly status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'mixed'
  /** 本组最后一次汇总的质检评判；未产出评判时为 null。 */
  readonly verdict: RunVerdict | null
}

export interface RoutingDecision {
  readonly id: string
  readonly projectId: string
  readonly cardId: string | null
  readonly triggerId: string | null
  readonly purpose: string
  readonly difficulty: string | null
  readonly mode: 'rule' | 'agent' | 'manual'
  readonly adapter: string
  readonly model: string | null
  readonly permissionMode: string | null
  readonly candidates: readonly RoutingCandidate[] | null
  readonly reason: string | null
  readonly confidence: number | null
  readonly latencyMs: number | null
  readonly overriddenBy: string | null
  readonly createdAt: number
}

export interface RoutingCandidate {
  readonly adapter: string
  readonly model?: string
  readonly reason: string
  readonly score?: number
}

export interface PurposeOption {
  readonly value: string
  readonly label: string
}

export interface DocumentReviewDetail {
  readonly review: DocumentReview
  readonly markdown: string
  readonly annotations: readonly DocumentAnnotation[]
}

export interface ProjectAttachment {
  readonly filename: string
  readonly originalName: string
  readonly mimeType: string
  readonly size: number
  readonly path: string
  readonly relativePath: string
  readonly url: string
}

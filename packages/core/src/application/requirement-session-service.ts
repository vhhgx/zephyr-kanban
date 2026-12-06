import { randomUUID } from 'node:crypto'
import type { RequirementMessageChannel, RequirementMessageRole, RequirementSession, RequirementSessionMessage, RequirementSessionStatus } from '../domain/requirement-session.js'
import type { KanbanRepository } from '../storage/repositories.js'
import { DomainError, invariant } from '../domain/errors.js'

const SESSION_STATUSES: readonly RequirementSessionStatus[] = ['active', 'formed', 'converted', 'archived']
const MESSAGE_ROLES: readonly RequirementMessageRole[] = ['user', 'assistant', 'system']

export class RequirementSessionService {
  private readonly now: () => number
  private readonly id: () => string
  constructor(private readonly repository: KanbanRepository, now: () => number = Date.now, id: () => string = () => randomUUID()) { this.now = now; this.id = id }
  create(projectId: string|null, title = ''): RequirementSession {
    // 客户端传入的 projectId 必须真实存在：让它落到外键约束上会以原始 DB 错误返回 500，
    // 而不是一条可读的 400。
    if (projectId !== null && this.repository.getProject(projectId) === null) {
      throw new DomainError('not_found', 'Project not found', { projectId })
    }
    const now = this.now(); return this.repository.createRequirementSession({ id:this.id(), projectId, title, status:'active', draftContent:'', adapterType:null, cliSessionId:null, createdAt:now, updatedAt:now })
  }
  get(id:string): { session:RequirementSession; messages:readonly RequirementSessionMessage[] } {
    const session = this.repository.getRequirementSession(id)
    if (!session) throw new DomainError('not_found', 'Requirement session not found', { sessionId: id })
    return { session, messages: this.repository.listRequirementSessionMessages(id) }
  }
  list(projectId?:string){ return this.repository.listRequirementSessions(projectId) }
  updateMeta(
    id: string,
    patch: {
      readonly title?: string
      readonly projectId?: string | null
      readonly adapterType?: string | null
      readonly cliSessionId?: string | null
    },
  ): RequirementSession {
    this.get(id)
    if (patch.projectId !== undefined && patch.projectId !== null && this.repository.getProject(patch.projectId) === null) {
      throw new DomainError('not_found', 'Project not found', { projectId: patch.projectId })
    }
    if (patch.title !== undefined) {
      invariant(patch.title.trim().length <= 200, 'validation', 'Session title must not exceed 200 characters')
    }
    return this.repository.updateRequirementSessionMeta(
      id,
      {
        ...(patch.title === undefined ? {} : { title: patch.title.trim() }),
        ...(patch.projectId === undefined ? {} : { projectId: patch.projectId }),
        ...(patch.adapterType === undefined ? {} : { adapterType: patch.adapterType }),
        ...(patch.cliSessionId === undefined ? {} : { cliSessionId: patch.cliSessionId }),
      },
      this.now(),
    )
  }
  delete(id: string): void {
    this.get(id)
    this.repository.deleteRequirementSession(id)
  }
  addMessage(sessionId:string, role:RequirementMessageRole, content:string, channel:RequirementMessageChannel|null = null){
    this.get(sessionId)
    invariant(MESSAGE_ROLES.includes(role), 'validation', 'Message role is invalid')
    invariant(content.trim().length > 0, 'validation', 'Message content is required')
    invariant(channel === null || channel === 'answer' || channel === 'reasoning', 'validation', 'Message channel is invalid')
    const message = { id:this.id(), sessionId, role, content, channel, createdAt:this.now() }
    return this.repository.addRequirementSessionMessage(message)
  }
  updateMessage(sessionId:string, messageId:string, content:string): RequirementSessionMessage {
    this.get(sessionId)
    invariant(content.trim().length > 0, 'validation', 'Message content is required')
    const updated = this.repository.updateRequirementSessionMessage(sessionId, messageId, content, this.now())
    if (!updated) throw new DomainError('not_found', 'Requirement session message not found', { sessionId, messageId })
    return updated
  }
  update(id:string, status:RequirementSessionStatus, draftContent:string): RequirementSession {
    // 状态必须落在领域枚举内：越界值会撞上 SQLite CHECK 并以 500 形式暴露给客户端。
    invariant(SESSION_STATUSES.includes(status), 'validation', 'Requirement session status is invalid', { status })
    this.get(id)
    return this.repository.updateRequirementSession(id, status, draftContent, this.now())
  }
}

import { randomUUID } from 'node:crypto'
import type { RequirementMessageChannel, RequirementMessageRole, RequirementSession, RequirementSessionMessage, RequirementSessionStatus } from '../domain/requirement-session.js'
import type { KanbanRepository } from '../storage/repositories.js'
import { invariant } from '../domain/errors.js'
export class RequirementSessionService {
  private readonly now: () => number
  private readonly id: () => string
  constructor(private readonly repository: KanbanRepository, now: () => number = Date.now, id: () => string = () => randomUUID()) { this.now = now; this.id = id }
  create(projectId: string|null, title = ''): RequirementSession { const now = this.now(); return this.repository.createRequirementSession({ id:this.id(), projectId, title, status:'active', draftContent:'', createdAt:now, updatedAt:now }) }
  get(id:string): { session:RequirementSession; messages:readonly RequirementSessionMessage[] } { const session=this.repository.getRequirementSession(id); if(!session) throw new Error('Requirement session not found'); return {session,messages:this.repository.listRequirementSessionMessages(id)} }
  list(projectId?:string){ return this.repository.listRequirementSessions(projectId) }
  addMessage(sessionId:string, role:RequirementMessageRole, content:string, channel:RequirementMessageChannel|null = null){ this.get(sessionId); invariant(['user','assistant','system'].includes(role), 'validation', 'Message role is invalid'); invariant(content.trim().length > 0, 'validation', 'Message content is required'); invariant(channel === null || channel === 'answer' || channel === 'reasoning', 'validation', 'Message channel is invalid'); const message={id:this.id(),sessionId,role,content,channel,createdAt:this.now()}; return this.repository.addRequirementSessionMessage(message) }
  updateMessage(sessionId:string, messageId:string, content:string): RequirementSessionMessage { this.get(sessionId); invariant(content.trim().length > 0, 'validation', 'Message content is required'); const updated=this.repository.updateRequirementSessionMessage(sessionId, messageId, content, this.now()); if(!updated) throw new Error('Requirement session message not found'); return updated }
  update(id:string,status:RequirementSessionStatus,draftContent:string){ return this.repository.updateRequirementSession(id,status,draftContent,this.now()) }
}

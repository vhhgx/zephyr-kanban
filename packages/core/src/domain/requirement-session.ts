export type RequirementSessionStatus = 'active' | 'formed' | 'converted' | 'archived'
export type RequirementMessageRole = 'user' | 'assistant' | 'system'
/** 内容频道：reasoning 是模型思考过程，前端折叠显示；answer（省略/NULL）是正文。 */
export type RequirementMessageChannel = 'answer' | 'reasoning'
export interface RequirementSession {
  readonly id: string
  readonly projectId: string | null
  readonly title: string
  readonly status: RequirementSessionStatus
  readonly draftContent: string
  readonly adapterType?: string | null
  readonly cliSessionId?: string | null
  readonly createdAt: number
  readonly updatedAt: number
}
export interface RequirementSessionMessage { readonly id:string; readonly sessionId:string; readonly role:RequirementMessageRole; readonly content:string; readonly channel:RequirementMessageChannel|null; readonly createdAt:number }

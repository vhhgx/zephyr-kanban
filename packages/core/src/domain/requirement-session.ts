export type RequirementSessionStatus = 'active' | 'formed' | 'converted' | 'archived'
export type RequirementMessageRole = 'user' | 'assistant' | 'system'
export interface RequirementSession { readonly id:string; readonly projectId:string|null; readonly title:string; readonly status:RequirementSessionStatus; readonly draftContent:string; readonly createdAt:number; readonly updatedAt:number }
export interface RequirementSessionMessage { readonly id:string; readonly sessionId:string; readonly role:RequirementMessageRole; readonly content:string; readonly createdAt:number }

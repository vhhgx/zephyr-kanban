import type { AgentActivity } from './agent.js'
import type { Card } from './card.js'

export interface SessionFeatureDraft extends Pick<Card, 'title' | 'body' | 'acceptanceCriteria' | 'priority'> {
  /** Identifies the original section even after its title has been edited. */
  readonly key: string
}

export interface SessionFeatureLink extends Pick<Card, 'id' | 'projectId' | 'cardNumber' | 'title' | 'archivedAt'> {
  readonly key: string
  readonly originalProjectId: string | null
}

export interface SessionFeaturePreview {
  readonly revision: string
  readonly features: readonly SessionFeatureDraft[]
  readonly links: readonly SessionFeatureLink[]
}

export interface SessionFeatureInput extends Pick<SessionFeaturePreview, 'revision' | 'features'> {
  readonly projectId: string | null
}

export type RequirementSessionStatus = 'active' | 'formed' | 'converted' | 'archived'
export type RequirementMessageRole = 'user' | 'assistant' | 'system'
/** 省略时视作正文。审查建卡回执由服务生成，不能再次作为审计原文。 */
export type RequirementMessageChannel = 'answer' | 'reasoning' | 'review_receipt'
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
/** Retain the scope of each image, even when a later turn changes projects. */
export interface RequirementSessionImage {
  readonly projectId: string | null
  readonly filename: string
  readonly originalName: string
}

export interface RequirementSessionMessage {
  readonly id: string
  readonly sessionId: string
  readonly role: RequirementMessageRole
  readonly content: string
  readonly images?: readonly RequirementSessionImage[]
  readonly channel: RequirementMessageChannel | null
  readonly createdAt: number
  /** Read-only display metadata supplied by the server, never stored in message content. */
  readonly progress?: SessionProgress
}

export interface SessionActivityItem extends AgentActivity {
  readonly at: number
  readonly endedAt?: number
  /** UTF-16 position in the visible reply at which this operation began. */
  readonly answerOffset?: number
}

/** In-memory turn details. Never persisted as a message or passed to the next prompt. */
export interface SessionProgress {
  readonly adapterType: string
  readonly reviewing?: boolean
  readonly startedAt: number
  readonly lastUpdateAt: number
  readonly activities: readonly SessionActivityItem[]
  readonly omitted?: number
}

export interface SessionSnapshot extends SessionProgress {
  readonly userMessage: RequirementSessionMessage
  readonly answer: string
  readonly reasoning: string
}

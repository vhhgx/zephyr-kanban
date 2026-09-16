export type DocumentReviewStatus = 'reviewing' | 'changes_requested' | 'approved'
export type DocumentAnnotationStatus = 'open' | 'resolved'

export interface DocumentRoot {
  readonly id: string
  readonly projectId: string
  readonly label: string
  readonly path: string
  readonly createdAt: number
}

export interface DocumentFile {
  readonly rootId: string
  readonly path: string
  readonly relativePath: string
  readonly title: string
  readonly size: number
  readonly updatedAt: number
  readonly reviewId: string | null
  readonly reviewStatus: DocumentReviewStatus | null
}

export interface DocumentReview {
  readonly id: string
  readonly projectId: string
  readonly cardId: string
  readonly filePath: string
  readonly contentHash: string
  readonly status: DocumentReviewStatus
  readonly createdAt: number
  readonly updatedAt: number
}

export interface DocumentAnnotation {
  readonly id: string
  readonly reviewId: string
  readonly startOffset: number
  readonly endOffset: number
  readonly quote: string
  readonly comment: string
  readonly status: DocumentAnnotationStatus
  readonly createdAt: number
  readonly updatedAt: number
}

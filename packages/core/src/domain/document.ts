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
  /** 远程/导入文档的来源 URL（有值时刷新会重新抓取）；本地文件与 card 型为 null。 */
  readonly sourceUrl: string | null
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
  /** 选区前后文（各 40 字符）：文档改动后据此重新定位，offset 漂移时仍可锚定。 */
  readonly contextBefore: string | null
  readonly contextAfter: string | null
  readonly comment: string
  readonly status: DocumentAnnotationStatus
  readonly createdAt: number
  readonly updatedAt: number
}

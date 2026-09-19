// 批注锚点：记录选区前后文，文档改动后可据此重新定位（offset 会漂移，上下文不会）。
export const ANNOTATION_CONTEXT_MIGRATION = `
ALTER TABLE document_annotations ADD COLUMN context_before TEXT;
ALTER TABLE document_annotations ADD COLUMN context_after TEXT;
`

// 远程文档审阅记住来源 URL：刷新时重新抓取，而不是从卡片正文自循环。
export const REVIEW_SOURCE_URL_MIGRATION = `
ALTER TABLE document_reviews ADD COLUMN source_url TEXT;
`

// 评论里的图片以 ![name](data:...) 形式存储；渲染时拆成文本段 + 图片，不走 markdown 渲染。
export type CommentPart = {
  readonly kind: 'text' | 'image'
  readonly text: string
  readonly alt: string
} | {
  readonly kind: 'diff'
  readonly path: string
  readonly line: string
  readonly text: string
}

/**
 * 历史选区批注首行可能存了绝对路径（如 `[文档选区批注] C:\...\foo.md:244-294`），
 * 展示时隐藏目录前缀，仅保留文档名与行/区间信息。
 */
function compactAnnotationHeader(body: string): string {
  if (!body.startsWith('[文档选区批注] ')) return body
  const newlineIdx = body.indexOf('\n')
  const firstLine = newlineIdx === -1 ? body : body.slice(0, newlineIdx)
  const rest = newlineIdx === -1 ? '' : body.slice(newlineIdx)
  const payload = firstLine.slice('[文档选区批注] '.length)
  const rangeMatch = /:([L]?\d+(?:-[L]?\d+)?)$/.exec(payload)
  const rangeSuffix = rangeMatch ? rangeMatch[0] : ''
  const rawPath = rangeMatch ? payload.slice(0, -rangeSuffix.length) : payload
  if (!rawPath.includes('/') && !rawPath.includes('\\')) return body
  const fileName = rawPath.split(/[\\/]/).filter(Boolean).pop() ?? rawPath
  return `[文档选区批注] ${fileName}${rangeSuffix}${rest}`
}

export function commentParts(body: string): readonly CommentPart[] {
  let normalized = compactAnnotationHeader(body)
  const parts: CommentPart[] = []
  // 旧选区只在首行加了 >，新选区逐行引用。只识别带文件头和行号的补丁。
  if (body.startsWith('> ')) {
    const end = normalized.search(/\r?\n\r?\n/)
    const quote = (end < 0 ? normalized : normalized.slice(0, end)).replace(/^> ?/gm, '').replaceAll('\r\n', '\n')
    const diff = /^(?:--- )?a\/([^\n]+)\n\+\+\+ (?:b\/([^\n]+)|\/dev\/null)\n@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@[^\n]*\n([\s\S]+)$/.exec(quote)
    if (diff) {
      parts.push({ kind: 'diff', path: diff[2] ?? diff[1]!, line: (diff[2] ? diff[4] : diff[3])!, text: diff[5]! })
      normalized = end < 0 ? '' : normalized.slice(end).replace(/^\r?\n\r?\n/, '')
    }
  }
  let cursor = 0
  for (const match of normalized.matchAll(/!\[([^\]]*)\]\((data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+)\)/gi)) {
    if (match.index > cursor) parts.push({ kind: 'text', text: normalized.slice(cursor, match.index), alt: '' })
    parts.push({ kind: 'image', text: match[2] ?? '', alt: match[1] ?? '' })
    cursor = match.index + match[0].length
  }
  if (cursor < normalized.length) parts.push({ kind: 'text', text: normalized.slice(cursor), alt: '' })
  return parts
}

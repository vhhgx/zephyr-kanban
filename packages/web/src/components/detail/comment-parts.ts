// 评论里的图片以 ![name](data:...) 形式存储；渲染时拆成文本段 + 图片，不走 markdown 渲染。
export interface CommentPart {
  readonly kind: 'text' | 'image'
  readonly text: string
  readonly alt: string
}

export function commentParts(body: string): readonly CommentPart[] {
  const parts: CommentPart[] = []
  let cursor = 0
  for (const match of body.matchAll(/!\[([^\]]*)\]\((data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+)\)/gi)) {
    if (match.index > cursor) parts.push({ kind: 'text', text: body.slice(cursor, match.index), alt: '' })
    parts.push({ kind: 'image', text: match[2] ?? '', alt: match[1] ?? '' })
    cursor = match.index + match[0].length
  }
  if (cursor < body.length) parts.push({ kind: 'text', text: body.slice(cursor), alt: '' })
  return parts
}

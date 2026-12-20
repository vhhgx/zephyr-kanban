import { describe, expect, it } from 'vitest'
import { commentParts } from '../src/components/detail/comment-parts.ts'

const IMAGE = '![截图.png](data:image/png;base64,iVBORw0KGgo=)'

// 评论图片是内联 data URL，不走 markdown；拆段逻辑必须原样保留文本与图片顺序。
describe('commentParts', () => {
  it('separates older partial diff selections and modern multi-line quotes from the comment', () => {
    const patch = 'a/.kanflow/CONVENTIONS.md\n+++ b/.kanflow/CONVENTIONS.md\n@@ -4,0 +5,3 @@\n+## 认'
    for (const quote of ['> ' + patch, ('--- ' + patch).replace(/^/gm, '> ')]) {
      expect(commentParts(quote + '\n\n评论测试')).toEqual([
        { kind: 'diff', path: '.kanflow/CONVENTIONS.md', line: '5', text: '+## 认' },
        { kind: 'text', text: '评论测试', alt: '' },
      ])
    }
    const normal = '> 普通引用\n> 第二行\n\n正文'
    expect(commentParts(normal)).toEqual([{ kind: 'text', text: normal, alt: '' }])
  })

  it('returns a single text segment for plain text', () => {
    expect(commentParts('只有文字')).toEqual([{ kind: 'text', text: '只有文字', alt: '' }])
  })

  it('returns nothing for an empty body', () => {
    expect(commentParts('')).toEqual([])
  })

  it('returns a single image segment for a lone image', () => {
    expect(commentParts(IMAGE)).toEqual([
      { kind: 'image', text: 'data:image/png;base64,iVBORw0KGgo=', alt: '截图.png' },
    ])
  })

  it('keeps text, image and text in order', () => {
    expect(commentParts(`前文\n${IMAGE}\n后文`)).toEqual([
      { kind: 'text', text: '前文\n', alt: '' },
      { kind: 'image', text: 'data:image/png;base64,iVBORw0KGgo=', alt: '截图.png' },
      { kind: 'text', text: '\n后文', alt: '' },
    ])
  })

  it('splits several images in one body', () => {
    const second = '![b](data:image/jpeg;base64,AAAA)'
    expect(commentParts(`${IMAGE}中${second}`).map(part => part.kind)).toEqual(['image', 'text', 'image'])
  })

  it('keeps an unterminated image marker as text', () => {
    expect(commentParts('![没写完](data:image/png;base64,AAAA')).toEqual([
      { kind: 'text', text: '![没写完](data:image/png;base64,AAAA', alt: '' },
    ])
  })

  it('keeps a non-image markdown image as text', () => {
    expect(commentParts('![远程](https://example.com/a.png)')).toEqual([
      { kind: 'text', text: '![远程](https://example.com/a.png)', alt: '' },
    ])
  })

  it('keeps a bracketed link without a bang as text', () => {
    expect(commentParts('[截图](data:image/png;base64,AAAA)')).toEqual([
      { kind: 'text', text: '[截图](data:image/png;base64,AAAA)', alt: '' },
    ])
  })

  it('allows an empty alt text', () => {
    expect(commentParts('![](data:image/png;base64,AAAA)')).toEqual([
      { kind: 'image', text: 'data:image/png;base64,AAAA', alt: '' },
    ])
  })

  it('hides directory prefix in document selection annotation headers', () => {
    const windowsBody = '[文档选区批注] C:\\Users\\vhhg\\docs\\webhook-retry-design.md:244-294\n> 引用\n\n测试'
    expect(commentParts(windowsBody)).toEqual([
      { kind: 'text', text: '[文档选区批注] webhook-retry-design.md:244-294\n> 引用\n\n测试', alt: '' },
    ])
    const posixLineBody = '[文档选区批注] /repo/docs/spec.md:L12-15\n> 引用'
    expect(commentParts(posixLineBody)).toEqual([
      { kind: 'text', text: '[文档选区批注] spec.md:L12-15\n> 引用', alt: '' },
    ])
  })
})

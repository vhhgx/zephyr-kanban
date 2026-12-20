import { strToU8, zipSync } from 'fflate'
import { expect, it, vi } from 'vitest'
import { importDocument } from '../src/components/board/importDocument.ts'

const xml = (body: string) =>
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
  body +
  '</w:body></w:document>'
const file = (name: string, bytes: Uint8Array) => ({
  name,
  size: bytes.length,
  arrayBuffer: vi.fn(async () => Uint8Array.from(bytes).buffer),
})

it('extracts only DOCX body text with paragraphs, runs, tabs and line breaks', async () => {
  const docx = file(
    '回访.DOCX',
    zipSync({
      'word/media/image.png': strToU8('do not include'),
      'word/document.xml': strToU8(
        xml(
          '<w:p><w:r><w:t>核对 &amp; 回访</w:t><w:tab/><w:t>准备</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t>- [ ] 确认</w:t></w:r><w:r><w:t>预算</w:t><w:br/><w:t>年底前</w:t></w:r></w:p>',
        ),
      ),
      'word/comments.xml': strToU8('ignore comments'),
    }),
  )
  expect(await importDocument(docx, '已有目标')).toEqual({
    title: '回访',
    body: '已有目标\n\n核对 & 回访\t准备\n- [ ] 确认预算\n年底前',
  })
})

it('rejects invalid or oversized Word documents and does not resolve XML entities', async () => {
  const word = (content: string) => file('test.docx', zipSync({ 'word/document.xml': strToU8(content) }))
  await expect(importDocument(file('old.doc', strToU8('data')), '')).rejects.toThrow('另存')
  await expect(importDocument(file('bad.docx', strToU8('bad')), '')).rejects.toThrow('Word 正文')
  await expect(importDocument(word('<!DOCTYPE doc>' + xml('')), '')).rejects.toThrow('Word 正文')
  await expect(importDocument(word('x'.repeat(2 * 1024 * 1024 + 1)), '')).rejects.toThrow('过大')
})

it('appends UTF-8 text without overwriting drafts and respects input limits', async () => {
  expect((await importDocument(file('任务.md', strToU8('- [ ] 准备数据')), '目标')).body).toBe('目标\n\n- [ ] 准备数据')
  await expect(importDocument(file('目标.txt', strToU8('追加')), 'x'.repeat(65535))).rejects.toThrow('65536')
  const huge = file('预算.csv', new Uint8Array(262145))
  await expect(importDocument(huge, '')).rejects.toThrow('256 KB')
  expect(huge.arrayBuffer).not.toHaveBeenCalled()
})

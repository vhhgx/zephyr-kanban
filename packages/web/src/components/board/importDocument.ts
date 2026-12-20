const MAX_TEXT = 65_536
const XML_LIMIT = 2 * 1024 * 1024
const DOCX_ERROR = '无法读取 Word 正文，请确认文件是未加密的 DOCX 文档'
const namespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
])

/** Read only the main XML part. Do not unpack media, follow links or render markup. */
async function wordText(buffer: ArrayBuffer): Promise<string> {
  const { Unzip, UnzipInflate } = await import('fflate')
  const bytes = new Uint8Array(buffer)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let xml = ''
  let size = 0
  let complete = false
  const tooLarge = new Error('Word 正文过大，请拆分文档或粘贴关键段落')
  const archive = new Unzip((file) => {
    if (file.name !== 'word/document.xml') return
    if ((file.originalSize ?? 0) > XML_LIMIT) throw tooLarge
    file.ondata = (err, chunk, final) => {
      if (err) throw err
      size += chunk.byteLength
      if (size > XML_LIMIT) throw tooLarge
      xml += decoder.decode(chunk, { stream: !final })
      complete = final
    }
    file.start()
  })
  archive.register(UnzipInflate)
  try {
    // Bound actual output even if an archive omits its uncompressed size.
    for (let i = 0; i < bytes.length && !complete; i += 1024) {
      archive.push(bytes.subarray(i, i + 1024), i + 1024 >= bytes.length)
    }
  } catch (cause) {
    throw cause === tooLarge ? tooLarge : new Error(DOCX_ERROR)
  }
  if (!complete || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error(DOCX_ERROR)
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  const root = document.documentElement
  const ns = root.namespaceURI
  if (!ns || !namespaces.has(ns) || root.localName !== 'document' || document.querySelector('parsererror')) {
    throw new Error(DOCX_ERROR)
  }
  const body = root.getElementsByTagNameNS(ns, 'body')[0]
  if (!body) throw new Error(DOCX_ERROR)
  let text = ''
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode() as Element | null; node; node = walker.nextNode() as Element | null) {
    if (node.namespaceURI !== ns) continue
    switch (node.localName) {
      case 't':
        text += node.textContent ?? ''
        break
      case 'tab':
        text += '\t'
        break
      case 'p':
      case 'br':
      case 'cr':
        text += '\n'
        break
    }
  }
  return text
}

export async function importDocument(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>, previous: string) {
  const word = /\.docx$/i.test(file.name)
  if (/\.doc$/i.test(file.name)) throw new Error('请将旧版 Word 文档另存为 DOCX 后导入')
  if (!word && !/\.(md|markdown|txt|csv)$/i.test(file.name)) {
    throw new Error('请选择 Markdown、TXT、CSV 或 DOCX 文档')
  }
  if (file.size > (word ? 5 * 1024 * 1024 : 256 * 1024)) {
    throw new Error(word ? '请选择 5 MB 以内的 DOCX 文档' : '请选择 256 KB 以内的文本文档')
  }
  const buffer = await file.arrayBuffer()
  const text = word ? await wordText(buffer) : new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  if (!text.trim() || text.includes('\0')) throw new Error('文档为空或不是文本文件')
  const body = [previous.trim(), text.trim()].filter(Boolean).join('\n\n')
  if (body.length > MAX_TEXT) throw new Error('文档内容超过 65536 字，请摘取关键段落')
  return { body, title: file.name.replace(/\.[^.]+$/, '').slice(0, 240) }
}

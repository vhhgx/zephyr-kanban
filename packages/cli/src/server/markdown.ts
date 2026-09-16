import MarkdownIt from 'markdown-it'

interface SourceMeta {
  readonly zephyrSourceStart: number
  readonly zephyrSourceEnd: number
}

type MarkdownRenderer = MarkdownIt

let cachedRenderer: MarkdownRenderer | undefined

// 列表项以 [ ] / [x] / [] 开头时渲染为只读 checkbox（Agent 产出的清单语法）。
// 必须在 source anchors 之前注册：它改写 text token 内容，anchors 按改写后的文本定位。
function installTaskLists(markdown: MarkdownRenderer): void {
  markdown.core.ruler.after('inline', 'zephyr-task-lists', state => {
    let listItem: (typeof state.tokens)[number] | null = null
    for (const token of state.tokens) {
      if (token.type === 'list_item_open' || token.type === 'bullet_list_item_open' || token.type === 'ordered_list_item_open') {
        listItem = token
        continue
      }
      if (token.type === 'list_item_close' || token.type === 'bullet_list_item_close' || token.type === 'ordered_list_item_close') {
        listItem = null
        continue
      }
      if (listItem === null || token.type !== 'inline' || token.children === null) continue
      const first = token.children[0]
      if (first === undefined || first.type !== 'text') continue
      const match = first.content.match(/^\[([ xX]?)\]\s*/)
      if (match === null) continue
      const checked = match[1] === 'x' || match[1] === 'X'
      const remainder = first.content.slice(match[0].length)
      const checkbox = new state.Token('html_inline', '', 0)
      checkbox.content = `<input type="checkbox" class="task-checkbox" disabled${checked ? ' checked' : ''}>`
      if (remainder === '') token.children.splice(0, 1, checkbox)
      else {
        first.content = remainder
        token.children.splice(0, 0, checkbox)
      }
      listItem.attrJoin('class', 'task-list-item')
      if (checked) listItem.attrJoin('class', 'is-checked')
    }
  })
}

function lineOffsets(source: string): readonly number[] {
  const offsets = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') offsets.push(index + 1)
  }
  offsets.push(source.length)
  return offsets
}

function installSourceAnchors(markdown: MarkdownRenderer): void {
  markdown.core.ruler.after('inline', 'zephyr-source-anchors', state => {
    const offsets = lineOffsets(state.src)
    for (const token of state.tokens) {
      if (token.map !== null && token.nesting === 1) {
        const start = offsets[token.map[0]] ?? 0
        const end = offsets[token.map[1]] ?? state.src.length
        token.attrSet('data-zk-source-start', String(start))
        token.attrSet('data-zk-source-end', String(end))
      }
      if (token.type !== 'inline' || token.map === null || token.children === null) continue
      const blockStart = offsets[token.map[0]] ?? 0
      const blockEnd = offsets[token.map[1]] ?? state.src.length
      let cursor = blockStart
      for (const child of token.children) {
        if (child.type !== 'text' && child.type !== 'code_inline') continue
        const start = state.src.indexOf(child.content, cursor)
        if (start < cursor || start + child.content.length > blockEnd) continue
        child.meta = {
          ...(child.meta ?? {}),
          zephyrSourceStart: start,
          zephyrSourceEnd: start + child.content.length,
        } satisfies SourceMeta
        cursor = start + child.content.length
      }
    }
  })

  for (const type of ['text', 'code_inline'] as const) {
    const original = markdown.renderer.rules[type]
      ?? (type === 'text'
        ? ((tokens, index) => markdown.utils.escapeHtml(tokens[index]?.content ?? ''))
        : ((tokens, index, options, _environment, renderer) => renderer.renderToken(tokens, index, options)))
    markdown.renderer.rules[type] = (tokens, index, options, environment, renderer) => {
      const rendered = original(tokens, index, options, environment, renderer)
      const meta = tokens[index]?.meta as Partial<SourceMeta> | null
      if (meta?.zephyrSourceStart === undefined || meta.zephyrSourceEnd === undefined) return rendered
      return `<span data-zk-inline-start="${meta.zephyrSourceStart}" data-zk-inline-end="${meta.zephyrSourceEnd}">${rendered}</span>`
    }
  }
}

function renderer(): MarkdownRenderer {
  if (cachedRenderer === undefined) {
    cachedRenderer = MarkdownIt({ html: false })
    installTaskLists(cachedRenderer)
    installSourceAnchors(cachedRenderer)
  }
  return cachedRenderer
}

export async function renderMarkdown(markdown: string): Promise<string> {
  return renderer().render(markdown)
}

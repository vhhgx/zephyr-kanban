// @vitest-environment node
//
// 样式契约守卫需要在 Node 环境下读源码文件：jsdom 环境里 Vite 会把 `node:fs` 当浏览器
// 外置模块处理（`No such built-in module: node:`），而 `?raw` 导入在 vitest 默认关闭 CSS
// 处理时返回空字符串。因此这组静态守卫单独放在 node 环境的用例文件里。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Agent 面板样式契约', () => {
  it('气泡与渲染容器的收敛契约（气泡在 tools.css，渲染器在 markstream.css）', () => {
    const read = (file: string): string => readFileSync(resolve(process.cwd(), `src/styles/${file}`), 'utf8')
    const ruleBody = (css: string, selector: string): string => {
      const start = css.indexOf(`${selector} {`)
      expect(start, `缺少规则 ${selector}`).toBeGreaterThan(-1)
      return css.slice(start, css.indexOf('}', start))
    }
    // 气泡本身：作为 flex 项必须能被压缩，否则宽内容顶破 max-width。
    const tools = read('tools.css')
    expect(ruleBody(tools, '.agent-message .chat-bubble')).toContain('min-width: 0')
    expect(ruleBody(tools, '.agent-message .chat-bubble')).toContain('max-width: 85%')
    // 渲染容器（markstream）：grid 项同样要能压缩，宽度跟气泡走。
    const markstream = read('markstream.css')
    const container = ruleBody(markstream, '.agent-panel .markstream-vue:not(.markstream-vue .markstream-vue)')
    expect(container).toContain('min-width: 0')
    expect(container).toContain('max-width: 100%')
    // 宽内容在气泡内部消化：代码块 / 表格横向滚动，图片缩到气泡宽度。
    expect(ruleBody(markstream, '.agent-panel .markstream-vue pre,\n.agent-panel .markstream-vue .table-node-wrapper')).toContain('overflow-x: auto')
    expect(ruleBody(markstream, '.agent-panel .markstream-vue .image-node__img')).toContain('max-width: 100%')
    expect(ruleBody(markstream, '.agent-panel .markstream-vue .image-node__img')).toContain('height: auto')
    // --doc-* → --ms-* 的映射不能只剩骨架：标题字号 / 正文 / 间距 / 链接色都要在。
    const mapping = markstream.slice(markstream.indexOf('.markstream-vue {'), markstream.indexOf('/* ── 2.'))
    for (const token of ['--ms-text-h1: var(--doc-h1-size', '--ms-font-sans: var(--doc-font', '--ms-flow-paragraph-y: var(--doc-block-gap', '--link-color: var(--doc-link-color', '--ms-flow-list-indent: var(--doc-list-indent']) {
      expect(mapping, `映射缺少 ${token}`).toContain(token)
    }
  })
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createKanbanCore } from '@zephyr-kanban/core'
import { createServer } from '../src/server/create-server.js'
import { featureDrafts } from '../src/server/feature-drafts.js'

it('keeps nested details and acceptance criteria under their feature and ignores examples and outline headings', () => {
  const content = [
    '# 第一版功能清单', '## 功能点', '### 1. 搜索书籍', '- 支持模糊搜索', '- 保留高亮',
    '#### 验收标准', '- 可清空查询', '- 输入后立即过滤', '', '### 2. 收藏夹（P0）', '保存收藏。', '## 下一步', '等待确认',
  ].join('\n')
  expect(featureDrafts(content)).toMatchObject([
    { title: '搜索书籍', body: '- 支持模糊搜索\n- 保留高亮', acceptanceCriteria: '- 可清空查询\n- 输入后立即过滤' },
    { title: '收藏夹', body: '保存收藏。', priority: 'high' },
  ])
  const ordered = [
    '拆分如下。', '', '1. **上传文件**：支持拖入', '   - **验收标准**：能看到进度',
    '2. **导出报表**', '   - 优先级：高', '   - 支持 CSV', '', '```text', '1. 模板', '2. 示例', '```',
  ].join('\n')
  expect(featureDrafts(ordered)).toMatchObject([
    { title: '上传文件', body: '支持拖入', acceptanceCriteria: '能看到进度' },
    { title: '导出报表', body: '- 支持 CSV', priority: 'high' },
  ])
  expect(featureDrafts('功能一：文件上传\n保留原名\n功能二：访问控制\n按角色授权').map(x => x.title)).toEqual(['文件上传', '访问控制'])
})

it('keeps an explicit feature outline separate from comparisons, acceptance lists and next steps', () => {
  const content = [
    '## 现状对比', '| 功能 | 网页 | 桌面 |', '|---|---|---|', '| 登录 | 有 | 有 |',
    '', '## 计划新增的功能', '| 功能 | 优先级 |', '|---|---|', '| 模板预览 | P1 |', '| 图层 | P0 |',
    '', '## 下一步', '1. 确认设计', '2. 开始开发',
  ]
  expect(featureDrafts(content.join('\n')).map(x => x.title)).toEqual(['模板预览', '图层'])
  expect(featureDrafts([
    '## 功能清单', '1. 模板预览', '2. 图层', '', '## 验收标准', '- 能预览模板', '- 能切换图层',
    '', '## 建议顺序', '1. 先看第一项', '2. 再看第二项',
  ].join('\n')).map(x => x.title)).toEqual(['模板预览', '图层'])
  expect(featureDrafts([
    '| 优先级 | 模块 | 改动 |', '|---|---|---|', '| 高 | 侧边栏 | 显示图层 |', '| 低 | 顶栏 | 收起按钮 |',
  ].join('\n'))).toMatchObject([{ title: '侧边栏', body: '显示图层', priority: 'high' }, { title: '顶栏', body: '收起按钮' }])
})

it('keeps a numbered or bold feature with its own details and preserves Markdown in fields', () => {
  const content = [
    '**（一）模板预览**', '- 功能描述：调用 `render()`', '- 验收标准：点击 [预览](./preview) 可打开',
    '', '**（二）图层**', '- 保留顺序', '', '## 下一步', '1. 确认设计', '2. 开始开发',
  ]
  expect(featureDrafts(content.join('\n'))).toMatchObject([
    { title: '模板预览', body: '调用 `render()`', acceptanceCriteria: '点击 [预览](./preview) 可打开' },
    { title: '图层', body: '- 保留顺序' },
  ])
  expect(featureDrafts('1.导入：支持图片\n2.导出：支持 PDF')).toMatchObject([
    { title: '导入', body: '支持图片' }, { title: '导出', body: '支持 PDF' },
  ])
  expect(featureDrafts('**导入**\n- 本地文件\n- 剪贴板\n\n**导出**\n- 位图\n- PDF')).toMatchObject([
    { title: '导入', body: '- 本地文件\n- 剪贴板' }, { title: '导出', body: '- 位图\n- PDF' },
  ])
})

it('maps Markdown table columns and keeps supplementary notes', () => {
  const content = [
    '| 编号 | 功能点 | 描述 | 优先级 | 验收标准 | 依赖 |', '|---|---|---|---|---|---|',
    '| F-01 | **快捷搜索** | 支持拼音 | P0 | 输入首字母即可找到 | 索引 |',
    '| F-02 | 草稿 | 保留文字 | 中 | 刷新后恢复 | 无 |',
  ].join('\n')
  expect(featureDrafts(content)).toMatchObject([
    { title: '快捷搜索', body: '支持拼音\n依赖：索引', priority: 'high', acceptanceCriteria: '输入首字母即可找到' },
    { title: '草稿', priority: 'medium', acceptanceCriteria: '刷新后恢复' },
  ])
})

it('previews a stored reply and creates only selected features, once per project and source, without launching an agent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zk-chat-features-'))
  const databaseFile = join(root, 'kanban.db')
  const core = createKanbanCore(databaseFile)
  const server = await createServer({ databaseFile })
  try {
    const projectId = core.projects.create({ name: '青石', path: root }).id
    const session = core.requirementSessions.create(null, '功能规划')
    const content = '## F-01 搜索书籍\n按标题查找。\n验收标准：能找到已有书籍\n\n## F-02 收藏夹\n保存收藏的书籍。'
    const message = core.requirementSessions.addMessage(session.id, 'assistant', content, 'answer')
    const url = '/api/v1/requirement-sessions/' + session.id + '/messages/' + message.id + '/features'
    const preview = () => server.inject({ method: 'GET', url })
    const result = await preview()
    expect(result.statusCode).toBe(200)
    const { features, revision, links } = result.json()
    expect(links).toEqual([])
    expect(features).toHaveLength(2)
    expect(features[0]).toMatchObject({ title: '搜索书籍', body: '按标题查找。', acceptanceCriteria: '能找到已有书籍' })
    const saved = { ...features[1], title: '我的收藏', priority: 'high', acceptanceCriteria: '重新进入后仍可查看' }
    const create = (rows: unknown[], target: string | null = projectId) => server.inject({
      method: 'POST', url, payload: { projectId: target, revision, features: rows },
    })
    expect((await create([saved, { ...features[0], title: ' ' }])).statusCode).toBe(400)
    expect((await create([saved, saved])).statusCode).toBe(400)
    expect((await create([saved], 'missing')).statusCode).toBe(400)
    expect(core.repository.listGlobalCards().filter(c => c.type !== 'project')).toHaveLength(0)
    const response = await create([saved])
    expect(response.statusCode).toBe(201)
    const [card] = response.json().created
    expect(card).toMatchObject({ projectId, type: 'feature', mode: 'development', columnKey: 'ready', parentCardId: null,
      sessionId: null, gitBranch: null, sourceCardId: null, title: saved.title, acceptanceCriteria: saved.acceptanceCriteria, priority: 'high' })
    expect((await create([features[1]])).json().created).toEqual([])
    expect((await create(features)).json().created).toHaveLength(1)
    expect((await preview()).json().links).toHaveLength(2)
    expect(core.repository.listUnsettledTriggers()).toHaveLength(0)
    const other = (await create([saved], null)).json().created[0]
    expect(other.projectId).toBeNull()
    expect(core.cards.canAssign(core.repository.getCard(other.id)!)).toBe(true)
    expect(core.requirementSessions.get(session.id)).toMatchObject({ session: { projectId: null }, messages: [message] })
    core.requirementSessions.updateMessage(session.id, message.id, '更新后的回复')
    expect((await create([features[0]], null)).statusCode).toBe(409)
    for (const invalid of [
      core.requirementSessions.addMessage(session.id, 'user', '用户指令'),
      core.requirementSessions.addMessage(session.id, 'assistant', '内部过程', 'reasoning'),
    ]) {
      expect((await server.inject({ method: 'GET', url: url.replace(message.id, invalid.id) })).statusCode).toBe(400)
    }
  } finally {
    await server.close()
    core.close()
    rmSync(root, { recursive: true, force: true })
  }
})

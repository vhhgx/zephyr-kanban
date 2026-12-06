#!/usr/bin/env node
// Seed an isolated zephyr-kanban dataset for visual regression captures.
//
//   node scripts/visual/seed.mjs
//
// Requires the isolated API (`--port 4278 --database /tmp/zephyr-visual/kanban.db`)
// to be running: wiping the database file out from under a live server is unsafe,
// so the harness clears rows through SQLite instead and re-creates everything via
// the public HTTP API. Nothing here ever touches the product instance on 4178.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { API_ORIGIN, DB_PATH, REPO_DIR, SEED_FILE, WORK_DIR } from './config.mjs'
import { createApi, waitForApi } from './lib/api.mjs'
import { EPOCH, insertFailedExecution, listTables, normalizeTimestamps, openDatabase } from './lib/sqlite.mjs'

const PROJECT_NAME = 'zephyr-visual-fixture'
const EXECUTION_ID = '00000000-4000-4000-8000-00000000c0de'
const FIXED_COMMIT_DATE = '2026-01-01T00:00:00+00:00'

const DOCUMENTS = {
  'README.md': `# ${PROJECT_NAME}\n\n视觉回归基线夹具仓库。仅用于截图与计算样式对比，不承载真实业务。\n`,
  'docs/00-需求说明.md': `# 需求说明\n\n看板需要在三档宽度下保持一致的信息密度。\n\n- 1440px：四列以上可见\n- 900px：隐藏路径标签，保留状态胶囊\n- 620px：单列 + 移动端列 Tab\n\n## 约束\n\n1. 不改动状态机\n2. 不新增依赖\n`,
  'docs/01-架构设计.md': `# 架构设计\n\n页面由顶栏、看板网格、底部执行坞三部分组成。\n\n| 区域 | 组件 | 备注 |\n| --- | --- | --- |\n| 顶栏 | topbar | 工具按钮与状态胶囊 |\n| 看板 | board-grid | 每列独立滚动 |\n| 执行坞 | tools-dock | 620px 由浮层接管 |\n`,
  'docs/02-验收清单.md': `# 验收清单\n\n- [x] 计算样式签名零差异\n- [ ] 截图人工复核\n- [ ] 移动端长按菜单可用\n`,
}

const REVIEW_BODY = `# 主题令牌与结构重构\n\n把颜色、间距与圆角收敛到语义令牌，页面结构保持不动。\n\n## 目标\n\n- 移除散落的十六进制颜色\n- 统一 \`--z-*\` 层级变量\n- 保持 DOM 结构与类名不变\n\n## 现状\n\n1. \`shell.css\` 中的顶栏仍使用硬编码色值\n2. 弹窗层叠顺序在两个文件中重复声明\n\n## 风险\n\n> 结构不变是实现前提：任何 DOM 变动都会让视觉基线失效。\n\n\`\`\`css\n.topbar {\n  background: var(--paper);\n}\n\`\`\`\n\n验收方式：三档宽度下比较计算样式签名。\n`

function fail(message) {
  process.stderr.write(`seed: ${message}\n`)
  process.exit(1)
}

function assertIsolated() {
  if (process.env.VISUAL_ALLOW_UNSAFE_DIR === '1') return
  const allowed = WORK_DIR.startsWith('/tmp/') || WORK_DIR.startsWith('/var/folders/') || WORK_DIR.startsWith(process.env.TMPDIR ?? '/tmp')
  if (!allowed || WORK_DIR === '/' || WORK_DIR.length < 6) {
    fail(`refusing to wipe "${WORK_DIR}": set VISUAL_WORK_DIR to a scratch directory under /tmp`)
  }
  if (!API_ORIGIN.endsWith(':4278')) fail(`unexpected API origin ${API_ORIGIN}`)
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options })
}

function createRepo() {
  rmSync(REPO_DIR, { recursive: true, force: true })
  mkdirSync(join(REPO_DIR, 'docs'), { recursive: true })
  for (const [relative, content] of Object.entries(DOCUMENTS)) {
    writeFileSync(join(REPO_DIR, relative), content)
  }
  const git = ['-c', 'user.name=zephyr visual', '-c', 'user.email=visual@zephyr.local', '-c', 'commit.gpgsign=false']
  run('git', ['init', '-q', '-b', 'main', REPO_DIR])
  run('git', ['-C', REPO_DIR, ...git, 'add', '-A'])
  run('git', ['-C', REPO_DIR, ...git, 'commit', '-q', '-m', 'chore: visual baseline fixture'], {
    env: { ...process.env, GIT_AUTHOR_DATE: FIXED_COMMIT_DATE, GIT_COMMITTER_DATE: FIXED_COMMIT_DATE },
  })
  return REPO_DIR
}

/**
 * Clear every row (schema_migrations keeps the schema) so re-seeding is
 * idempotent without deleting the database file the server has open.
 */
function resetRows(db) {
  db.pragma('foreign_keys = OFF')
  const tables = listTables(db).filter(name => name !== 'schema_migrations')
  const wipe = db.transaction(() => {
    for (const table of tables) db.prepare(`DELETE FROM ${table}`).run()
  })
  wipe()
  db.pragma('foreign_keys = ON')
  try { db.pragma('wal_checkpoint(TRUNCATE)') } catch { /* not in WAL mode */ }
  return tables.length
}

async function main() {
  assertIsolated()
  if (!existsSync(DB_PATH)) {
    fail(`database ${DB_PATH} does not exist. Start the isolated API first:\n` +
      `  cd packages/cli && pnpm exec tsx src/bin.ts web --host 127.0.0.1 --port 4278 --database ${DB_PATH}`)
  }
  await waitForApi(API_ORIGIN)
  const api = createApi(API_ORIGIN)

  const db = openDatabase(DB_PATH)
  const wiped = resetRows(db)
  const repoPath = createRepo()

  const project = (await api.post('/api/v1/projects', { name: PROJECT_NAME, path: repoPath })).project
  const projectId = project.id

  const ids = {}
  const card = async (key, input) => {
    const created = (await api.post('/api/v1/cards', { projectId, ...input })).card
    ids[key] = created.id
    return created
  }
  const comment = (cardId, body) => api.post(`/api/v1/cards/${cardId}/comments`, { body })
  const checklist = async (cardId, title, completed = false) => {
    const item = (await api.post(`/api/v1/cards/${cardId}/checklist`, { title })).item
    if (completed) await api.patch(`/api/v1/cards/${cardId}/checklist/${item.id}`, { completed: true })
    return item
  }

  // --- requirement pool / review -------------------------------------------------
  const requirement = await card('requirementBacklog', {
    type: 'requirement',
    columnKey: 'backlog',
    priority: 'medium',
    tags: ['看板', '结构'],
    title: '需求：看板拖拽排序与批次发布',
    body: '拖动卡片时需要保持列内顺序，并在批次发布后回写版本号。',
    acceptanceCriteria: '1440 / 900 / 620 三档宽度下拖拽手柄与占位样式一致。',
  })
  await comment(requirement.id, '先确认列头计数与排序索引的对应关系。')
  await comment(requirement.id, '排序索引改完请重新截图对比。')
  await checklist(requirement.id, '列头计数与卡片数量一致', true)
  await checklist(requirement.id, '发布批次回写版本号')

  const review = await card('requirementReview', {
    type: 'requirement',
    columnKey: 'review',
    priority: 'high',
    tags: ['主题', '重构'],
    title: '待审阅：主题令牌与结构重构说明',
    body: REVIEW_BODY,
    acceptanceCriteria: '只读渲染的 Markdown 层级、列表与代码块样式保持稳定。',
  })
  await comment(review.id, '审阅结论：结构不变前提下可以合并。')
  await checklist(review.id, '确认令牌命名', true)
  await checklist(review.id, '确认层级变量')

  // --- ready column --------------------------------------------------------------
  const bug = await card('bugReady', {
    type: 'bug',
    columnKey: 'ready',
    priority: 'high',
    tags: ['ui', 'mobile', 'regression'],
    title: '缺陷：移动端顶栏图标换行错位',
    body: '620px 下顶栏工具按钮与状态胶囊挤在一行，图标被压扁。',
    acceptanceCriteria: '620px 顶栏两行内完成换行，图标保持 16px。',
    dueAt: EPOCH + 7 * 86_400_000,
  })
  await comment(bug.id, '复现路径：620x900 → 顶栏工具按钮区域。')
  await comment(bug.id, '疑似 gap 与 min-width 冲突。')
  await checklist(bug.id, '复现并记录截图', true)
  await checklist(bug.id, '修复后回归三档宽度')

  const feature = await card('featureReady', {
    type: 'feature',
    columnKey: 'ready',
    priority: 'medium',
    tags: ['ui'],
    title: '功能：卡片详情面板结构重构',
    body: '把详情面板的头部、正文与页脚拆成独立区块，视觉保持不变。',
    acceptanceCriteria: '详情面板浮窗 / 放大 / 子任务浮层三种形态样式不变。',
  })
  await card('featureSubtaskDone', {
    type: 'task', columnKey: 'done', title: '任务：抽离详情面板头部', parentCardId: feature.id,
  })
  await card('featureSubtaskDone2', {
    type: 'task', columnKey: 'done', title: '任务：统一日期选择器样式', parentCardId: feature.id,
  })
  await card('featureSubtaskTest', {
    type: 'task', columnKey: 'test', title: '任务：回归 620px 单列布局', parentCardId: feature.id,
  })
  await comment(feature.id, '子任务进度用于验证 feature 卡片的进度条。')

  // --- dev / test ---------------------------------------------------------------
  const devTask = await card('taskDev', {
    type: 'task',
    columnKey: 'dev',
    priority: 'low',
    tags: ['agent'],
    title: '任务：执行中卡片的进度提示',
    body: '执行中的卡片需要展示进度提示与失败重试入口。',
    acceptanceCriteria: '失败态卡片展示失败标记与重试按钮。',
  })
  await comment(devTask.id, '执行失败原因已记录，可换 CLI 重试。')
  await checklist(devTask.id, '补充失败态文案', true)

  const acceptance = await card('acceptanceTest', {
    type: 'acceptance',
    columnKey: 'test',
    priority: 'high',
    tags: ['验收'],
    title: '验收：视觉基线三档宽度对比',
    body: '对照基线签名的差异报告逐项人工确认。',
    acceptanceCriteria: 'diff 输出为空且人工复核截图无异常。',
  })
  const acceptanceItemA = await checklist(acceptance.id, '计算样式签名零差异', true)
  await api.patch(`/api/v1/cards/${acceptance.id}/checklist/${acceptanceItemA.id}`, { status: 'passed' })
  await checklist(acceptance.id, '截图人工复核')

  // --- release / done ------------------------------------------------------------
  await card('cardRelease', {
    type: 'task',
    columnKey: 'release',
    priority: 'medium',
    title: '任务：发布 v0.9.0 主题批次',
    acceptanceCriteria: '批次内卡片版本号一致。',
  })
  await card('cardDone', {
    type: 'task',
    columnKey: 'done',
    title: '任务：统一间距与圆角令牌',
    acceptanceCriteria: '间距令牌不再出现裸数值。',
  })

  // --- memo ---------------------------------------------------------------------
  const memo = await card('memoBacklog', {
    type: 'memo',
    columnKey: 'backlog',
    title: '备忘：配色对比度待确认',
    body: '正文与背景的对比度需要补一次真实设备验证。',
  })
  await comment(memo.id, '备忘已同步给设计。')

  // --- archived -----------------------------------------------------------------
  const archived = await card('archivedCard', {
    type: 'task',
    columnKey: 'ready',
    title: '任务：旧版边框规范清理',
    body: '归档样例：用于覆盖归档卡片列表的时间与状态渲染。',
  })
  await api.post(`/api/v1/cards/${archived.id}/archive`)

  // --- fixture execution row (never dispatch a real agent) ------------------------
  insertFailedExecution(db, { id: EXECUTION_ID, cardId: devTask.id, adapterType: 'codex' })

  // --- deterministic timestamps --------------------------------------------------
  const memoCreatedAt = Date.now() - 5 * 60_000
  const report = normalizeTimestamps(db, { memoCreatedAt })
  db.close()

  // --- verify through the public API --------------------------------------------
  const board = await api.get('/api/v1/board')
  const archivedList = await api.get('/api/v1/cards/archived')
  const byId = new Map(board.cards.map(item => [item.id, item]))
  const expectedColumns = {
    requirementBacklog: 'backlog',
    requirementReview: 'review',
    bugReady: 'ready',
    featureReady: 'ready',
    taskDev: 'dev',
    acceptanceTest: 'test',
    cardRelease: 'release',
    cardDone: 'done',
    memoBacklog: 'backlog',
  }
  const problems = []
  for (const [key, columnKey] of Object.entries(expectedColumns)) {
    const found = byId.get(ids[key])
    if (found === undefined) problems.push(`${key} (${ids[key]}) missing from /board`)
    else if (found.columnKey !== columnKey) problems.push(`${key} is in ${found.columnKey}, expected ${columnKey}`)
  }
  if (!archivedList.cards.some(item => item.id === ids.archivedCard)) {
    problems.push('archivedCard is not present in /cards/archived')
  }
  if (byId.has(ids.archivedCard)) problems.push('archivedCard must not appear in /board')
  const featureCard = byId.get(ids.featureReady)
  if (featureCard?.taskProgress === undefined) problems.push('featureReady has no taskProgress')
  else if (featureCard.taskProgress.total !== 3) {
    problems.push(`featureReady taskProgress.total=${featureCard.taskProgress.total}, expected 3`)
  }
  const devActivity = board.cardActivity[ids.taskDev]
  if (devActivity?.failed !== true) problems.push('taskDev has no failed execution in cardActivity')
  if (board.projects.length !== 1) problems.push(`expected exactly 1 project, found ${board.projects.length}`)
  if (problems.length > 0) fail(`seeded dataset failed verification:\n  - ${problems.join('\n  - ')}`)

  const manifest = {
    generatedAt: new Date().toISOString(),
    epoch: EPOCH,
    memoCreatedAt,
    workDir: WORK_DIR,
    dbPath: DB_PATH,
    repoPath,
    apiOrigin: API_ORIGIN,
    projectId,
    projectName: PROJECT_NAME,
    cards: ids,
    columns: expectedColumns,
    archivedCardId: ids.archivedCard,
    executionCardId: devTask.id,
    revision: board.revision,
  }
  writeFileSync(SEED_FILE, `${JSON.stringify(manifest, null, 2)}\n`)

  const lines = [
    `seed: wiped ${wiped} tables, re-created project ${projectId}`,
    `seed: ${board.cards.length} board cards, ${archivedList.cards.length} archived card(s), revision ${board.revision}`,
    `seed: memo created_at = ${new Date(memoCreatedAt).toISOString()} (must stay inside the 24h badge window)`,
    `seed: normalized timestamps -> ${Object.entries(report).map(([table, count]) => `${table}:${count}`).join(' ')}`,
    `seed: manifest written to ${SEED_FILE}`,
  ]
  process.stdout.write(`${lines.join('\n')}\n`)
}

main().catch(error => {
  process.stderr.write(`seed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exit(1)
})

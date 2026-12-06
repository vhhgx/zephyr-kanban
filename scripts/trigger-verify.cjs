// 触发一次自动编排用于 UI 验证。
const BASE = 'http://127.0.0.1:4178'

async function main() {
  const board = await (await fetch(`${BASE}/api/v1/board`)).json()
  const projectId = board.projects[0].id
  const created = await (await fetch(`${BASE}/api/v1/cards`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      projectId,
      type: 'task',
      title: 'UI 复验：进度与实时输出',
      body: '只读任务：统计当前目录顶层目录与文件的数量，用两行总结。不要修改任何文件。',
      columnKey: 'ready',
    }),
  })).json()
  const cardId = created.card.id
  await fetch(`${BASE}/api/v1/cards/${cardId}/transitions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ toColumnKey: 'dev', requestId: crypto.randomUUID(), triggeredBy: 'drag' }),
  })
  console.log('cardId =', cardId)
  console.log('title  =', created.card.title)
}

main().catch(error => { console.error(error); process.exit(1) })

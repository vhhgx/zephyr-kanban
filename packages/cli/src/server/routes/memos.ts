import type { FastifyInstance } from 'fastify'
import type { BoardMode, KanbanCore, MemoDraft } from '@zephyr-kanban/core'

type Params = { id: string }
type Version = { version: number }

export function registerMemoRoutes(server: FastifyInstance, core: KanbanCore) {
  const memos = core.memos
  server.get('/api/v1/memos', async () => ({ memos: memos.list() }))
  server.get<{ Params: Params }>('/api/v1/memos/:id', async req => ({ memo: memos.get(req.params.id) }))
  server.post<{ Body: { draft: MemoDraft; requestId: string } }>('/api/v1/memos', async (req, reply) => {
    const memo = memos.create(req.body?.draft, req.body?.requestId)
    return reply.status(201).send({ memo })
  })
  server.put<{ Params: Params; Body: Version & { draft: MemoDraft } }>('/api/v1/memos/:id', async req => ({
    memo: memos.update(req.params.id, req.body?.version, req.body?.draft),
  }))
  server.post<{ Params: Params; Body: Version & { archived: boolean } }>('/api/v1/memos/:id/archive', async req => ({
    memo: memos.archive(req.params.id, req.body?.version, req.body?.archived),
  }))
  server.post<{ Params: Params; Body: Version & { mode: BoardMode } }>('/api/v1/memos/:id/convert', async req => ({
    memo: memos.convert(req.params.id, req.body?.version, req.body?.mode),
  }))
  server.post<{ Params: Params; Body: Version }>('/api/v1/memos/:id/analyze', async req => ({
    memo: await memos.analyze(req.params.id, req.body?.version, memo => core.workflow.analyzeMemo(memo)),
  }))
}

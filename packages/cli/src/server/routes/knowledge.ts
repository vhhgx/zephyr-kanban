import {
  KNOWLEDGE_FILES,
  DomainError,
  type KanbanCore,
  type KnowledgeFile,
  type MemoryEntryType,
} from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { createMarkdownRenderer } from 'vitepress'

interface ProjectParams { id: string }
interface FileParams extends ProjectParams { file: string }

let rendererPromise: ReturnType<typeof createMarkdownRenderer> | undefined

function renderer() {
  rendererPromise ??= createMarkdownRenderer(process.cwd())
  return rendererPromise
}

function knowledgeFile(value: string): KnowledgeFile {
  if (!(KNOWLEDGE_FILES as readonly string[]).includes(value)) {
    throw new DomainError('validation', 'Knowledge file is invalid', { file: value })
  }
  return value as KnowledgeFile
}

export function registerKnowledgeRoutes(server: FastifyInstance, core: KanbanCore): void {
  server.get<{ Params: ProjectParams }>('/api/v1/projects/:id/knowledge', async request => ({
    entries: core.knowledge.entries(request.params.id),
  }))

  server.get<{ Params: FileParams }>('/api/v1/projects/:id/knowledge/:file', async request => {
    const file = knowledgeFile(request.params.file)
    const markdown = core.knowledge.read(request.params.id, file)
    return { file, markdown, html: await (await renderer()).render(markdown) }
  })

  server.post<{
    Params: ProjectParams
    Body: { type?: unknown; title?: unknown; content?: unknown; targetFile?: unknown }
  }>('/api/v1/projects/:id/memory-write', async (request, reply) => {
    const body = request.body ?? {}
    if (!['decision', 'convention', 'finding'].includes(String(body.type))
      || typeof body.title !== 'string'
      || typeof body.content !== 'string'
      || typeof body.targetFile !== 'string') {
      return reply.status(400).send({ error: { code: 'validation', message: 'Memory write payload is invalid' } })
    }
    return {
      result: core.knowledge.memoryWrite(request.params.id, {
        type: body.type as MemoryEntryType,
        title: body.title,
        content: body.content,
        targetFile: knowledgeFile(body.targetFile),
      }),
    }
  })

  server.post<{ Params: ProjectParams }>('/api/v1/projects/:id/knowledge/compact', async request => {
    core.knowledge.compact(request.params.id)
    return { ok: true }
  })

  server.post<{ Body: { markdown?: unknown } }>('/api/v1/markdown/render', async (request, reply) => {
    if (typeof request.body?.markdown !== 'string' || request.body.markdown.length > 131_072) {
      return reply.status(400).send({ error: { code: 'validation', message: 'Markdown payload is invalid' } })
    }
    return { html: await (await renderer()).render(request.body.markdown) }
  })
}

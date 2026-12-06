import {
  KNOWLEDGE_FILES,
  DomainError,
  type KanbanCore,
  type KnowledgeFile,
  type MemoryEntryType,
} from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { renderMarkdown } from '../markdown.js'

interface ProjectParams { id: string }
interface FileParams extends ProjectParams { file: string }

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
    return { file, markdown, html: await renderMarkdown(markdown) }
  })

  server.patch<{ Params: FileParams; Body: { content?: unknown } }>('/api/v1/projects/:id/knowledge/:file', async (request, reply) => {
    if (typeof request.body?.content !== 'string') {
      return reply.status(400).send({ error: { code: 'validation', message: 'Knowledge content is required' } })
    }
    const file = knowledgeFile(request.params.file)
    const result = core.knowledge.write(request.params.id, file, request.body.content)
    const markdown = core.knowledge.read(request.params.id, file)
    return { file, archived: result.archived, words: result.words, markdown, html: await renderMarkdown(markdown) }
  })

  server.patch<{ Params: FileParams; Body: { injected?: unknown } }>('/api/v1/projects/:id/knowledge/:file/injected', async (request, reply) => {
    if (typeof request.body?.injected !== 'boolean') {
      return reply.status(400).send({ error: { code: 'validation', message: 'injected must be a boolean' } })
    }
    return { entry: core.knowledge.setInjected(request.params.id, knowledgeFile(request.params.file), request.body.injected) }
  })

  server.get<{ Params: ProjectParams }>('/api/v1/projects/:id/knowledge-archives', async request => ({
    files: core.knowledge.listArchives(request.params.id),
  }))

  server.get<{ Params: ProjectParams & { name: string } }>('/api/v1/projects/:id/knowledge-archive/:name', async request => {
    const markdown = core.knowledge.readArchive(request.params.id, request.params.name)
    return { name: request.params.name, markdown, html: await renderMarkdown(markdown) }
  })

  server.get<{ Params: ProjectParams; Querystring: { cardId?: string } }>('/api/v1/projects/:id/knowledge-context', async request => {
    const projectId = request.params.id
    const cardId = request.query.cardId
    if (typeof cardId === 'string' && cardId !== '') {
      if (!core.repository.getProject(projectId)) {
        throw new DomainError('not_found', 'Project not found', { projectId })
      }
      const card = core.repository.getCard(cardId)
      if (!card || card.projectId !== projectId) {
        throw new DomainError('not_found', 'Card not found in project', { projectId, cardId })
      }
      return { prompt: core.knowledge.context(cardId).prompt }
    }
    return { prompt: core.knowledge.injectionPreview(projectId).prompt }
  })

  server.post<{
    Params: ProjectParams
    Body: { type?: unknown; title?: unknown; content?: unknown; targetFile?: unknown; target_file?: unknown }
  }>('/api/v1/projects/:id/memory-write', async (request, reply) => {
    const body = request.body ?? {}
    if (!['decision', 'convention', 'finding'].includes(String(body.type))
      || typeof body.title !== 'string'
      || typeof body.content !== 'string'
      || typeof (body.target_file ?? body.targetFile) !== 'string') {
      return reply.status(400).send({ error: { code: 'validation', message: 'Memory write payload is invalid' } })
    }
    return {
      result: core.knowledge.memoryWrite(request.params.id, {
        type: body.type as MemoryEntryType,
        title: body.title,
        content: body.content,
        targetFile: knowledgeFile(String(body.target_file ?? body.targetFile)),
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
    return { html: await renderMarkdown(request.body.markdown) }
  })
}

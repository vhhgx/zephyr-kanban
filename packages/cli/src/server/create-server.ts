import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import { createKanbanCore } from '@zephyr-kanban/core'
import Fastify, { type FastifyInstance } from 'fastify'
import { installErrorHandler } from './http-errors.js'
import { registerCardRoutes } from './routes/cards.js'
import { registerProjectRoutes } from './routes/projects.js'

export interface CreateServerOptions {
  readonly databaseFile: string
  readonly webRoot?: string
  readonly logger?: boolean
}

function defaultWebRoot(): string | undefined {
  const bundled = fileURLToPath(new URL('./web', import.meta.url))
  if (existsSync(bundled)) return bundled
  const workspace = fileURLToPath(new URL('../../../web/dist', import.meta.url))
  return existsSync(workspace) ? workspace : undefined
}

export async function createServer(options: CreateServerOptions): Promise<FastifyInstance> {
  const server = Fastify({ logger: options.logger ?? false })
  const core = createKanbanCore(options.databaseFile)
  installErrorHandler(server)

  server.get('/api/v1/health', async () => ({ status: 'ok', service: 'zephyr-kanban' }))
  registerProjectRoutes(server, core)
  registerCardRoutes(server, core)

  const webRoot = options.webRoot ?? defaultWebRoot()
  if (webRoot !== undefined && existsSync(webRoot)) {
    await server.register(fastifyStatic, {
      root: webRoot,
      wildcard: false,
    })
    server.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.status(404).send({ error: { code: 'not_found', message: 'API route not found' } })
      }
      return reply.sendFile('index.html')
    })
  }

  server.addHook('onClose', async () => {
    core.close()
  })
  return server
}

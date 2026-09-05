import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import fastifyCookie from '@fastify/cookie'
import fastifyCors from '@fastify/cors'
import fastifyStatic from '@fastify/static'
import { createKanbanCore, type AgentAdapter } from '@zephyr-kanban/core'
import Fastify, { type FastifyInstance } from 'fastify'
import { installAuth } from './auth.js'
import { installErrorHandler } from './http-errors.js'
import { registerRealtime } from './realtime.js'
import { registerCardRoutes } from './routes/cards.js'
import { registerKnowledgeRoutes } from './routes/knowledge.js'
import { registerNotificationRoutes } from './routes/notifications.js'
import { registerProjectRoutes } from './routes/projects.js'
import { registerTokenRoutes } from './routes/tokens.js'

export interface CreateServerOptions {
  readonly databaseFile: string
  readonly webRoot?: string
  readonly logger?: boolean
  readonly adapters?: readonly unknown[]
  readonly defaultAdapter?: string
}

function defaultWebRoot(): string | undefined {
  const bundled = fileURLToPath(new URL('./web', import.meta.url))
  if (existsSync(bundled)) return bundled
  const workspace = fileURLToPath(new URL('../../../web/dist', import.meta.url))
  return existsSync(workspace) ? workspace : undefined
}

export async function createServer(options: CreateServerOptions): Promise<FastifyInstance> {
  const server = Fastify({ logger: options.logger ?? false })
  const core = createKanbanCore(options.databaseFile, {
    ...(options.defaultAdapter === undefined ? {} : { defaultAdapter: options.defaultAdapter }),
  })
  for (const adapter of options.adapters ?? []) core.workflow.registerAdapter(adapter as AgentAdapter)
  installErrorHandler(server)

  await server.register(fastifyCookie)
  await server.register(fastifyCors, {
    credentials: true,
    allowedHeaders: ['authorization', 'content-type', 'x-csrf-token'],
    origin(origin, callback) {
      if (origin === undefined
        || /^(capacitor|https?):\/\/localhost(?::\d+)?$/.test(origin)
        || /^https?:\/\/127\.0\.0\.1(?::\d+)?$/.test(origin)) {
        callback(null, true)
        return
      }
      callback(null, false)
    },
  })
  installAuth(server, core)

  server.get('/api/v1/health', async () => ({ status: 'ok', service: 'zephyr-kanban' }))
  registerProjectRoutes(server, core)
  registerCardRoutes(server, core)
  registerKnowledgeRoutes(server, core)
  registerNotificationRoutes(server, core)
  registerTokenRoutes(server, core)
  await registerRealtime(server, core)
  core.workflow.recover()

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
    for (const adapter of options.adapters ?? []) await (adapter as AgentAdapter).stop()
    await core.workflow.waitForIdle()
    core.close()
  })
  return server
}

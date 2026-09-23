import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import fastifyCookie from '@fastify/cookie'
import fastifyCors from '@fastify/cors'
import fastifyStatic from '@fastify/static'
import { createKanbanCore } from '@zephyr-kanban/core'
import Fastify, { type FastifyInstance } from 'fastify'
import { installAuth } from './auth.js'
import { installErrorHandler } from './http-errors.js'
import { registerRealtime } from './realtime.js'
import { registerCardRoutes } from './routes/cards.js'
import { registerKnowledgeRoutes } from './routes/knowledge.js'
import { registerNotificationRoutes } from './routes/notifications.js'
import { registerProjectRoutes } from './routes/projects.js'
import { registerTokenRoutes } from './routes/tokens.js'
import { registerRuntimeRoutes } from './routes/runtime.js'
import { registerDocumentRoutes } from './routes/documents.js'
import { registerFilesystemRoutes } from './routes/filesystem.js'
import { registerAdapterRoutes } from './routes/adapters.js'
import { registerSettingsRoutes } from './routes/settings.js'
import { registerWorktreeRoutes } from './routes/worktrees.js'
import { registerRequirementSessionRoutes } from './routes/requirement-sessions.js'

export interface CreateServerOptions {
  readonly databaseFile: string
  readonly webRoot?: string
  readonly logger?: boolean
  readonly adapters?: readonly Parameters<ReturnType<typeof createKanbanCore>['workflow']['registerAdapter']>[0][]
  readonly defaultAdapter?: string
  readonly adapterLeaseMs?: number
  /** 服务监听端口：可信来源（CORS）进一步限定为本机同端口，避免任意本机页面携带 Cookie 调 API。 */
  readonly port?: number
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
    // 看板 API 基地址注入卡片上下文：agent 据此回写 checklist 勾选状态（loopback 自带写权限）。
    apiBaseUrl: `http://127.0.0.1:${options.port ?? 4178}`,
  })
  for (const adapter of options.adapters ?? []) core.workflow.registerAdapter(adapter)
  installErrorHandler(server)

  await server.register(fastifyCookie)
  await server.register(fastifyCors, {
    credentials: true,
    allowedHeaders: ['authorization', 'content-type', 'x-csrf-token'],
    origin(origin, callback) {
      // 只信任 Capacitor 外壳与本机同端口的页面；本机其它服务的页面不再被当作可信来源。
      const localPort = options.port === undefined ? null : String(options.port)
      const localPattern = localPort === null
        ? /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/
        : new RegExp(`^https?://(localhost|127(?:\\.\\d{1,3}){3}|\\[::1\\]):${localPort}$`)
      if (origin === undefined
        || /^capacitor:\/\//.test(origin)
        || localPattern.test(origin)) {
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
  registerRuntimeRoutes(server, core)
  registerDocumentRoutes(server, core)
  registerFilesystemRoutes(server)
  registerSettingsRoutes(server, core)
  registerWorktreeRoutes(server, core)
  registerRequirementSessionRoutes(server, core)
  registerAdapterRoutes(server, core, {
    ...(options.adapterLeaseMs === undefined ? {} : { leaseMs: options.adapterLeaseMs }),
  })
  await registerRealtime(server, core)
  core.workflow.recover()

  const webRoot = options.webRoot ?? defaultWebRoot()
  if (webRoot !== undefined && existsSync(webRoot)) {
    await server.register(fastifyStatic, {
      root: webRoot,
    })
    server.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.status(404).send({ error: { code: 'not_found', message: 'API route not found' } })
      }
      return reply.sendFile('index.html')
    })
  }

  server.addHook('onClose', async () => {
    for (const adapter of options.adapters ?? []) await adapter.stop()
    await core.workflow.waitForIdle()
    core.close()
  })
  return server
}

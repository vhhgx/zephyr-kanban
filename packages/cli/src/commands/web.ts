import { databasePath } from '../config/paths.js'
import { createServer } from '../server/create-server.js'
import { ClaudeCodeAdapter } from '../agents/claude-adapter.js'
import { CodexAdapter } from '../agents/codex-adapter.js'

export interface WebOptions {
  readonly host: string
  readonly port: string
  readonly database?: string
  readonly adapter: string
  readonly claudePermissionMode?: string
  readonly codexSandbox?: string
}

export async function startWeb(options: WebOptions): Promise<void> {
  const port = Number.parseInt(options.port, 10)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Port must be between 1 and 65535')
  const server = await createServer({
    databaseFile: options.database ?? databasePath(),
    logger: true,
    defaultAdapter: options.adapter,
    adapters: [
      new CodexAdapter({ ...(options.codexSandbox === undefined ? {} : { sandbox: options.codexSandbox }) }),
      new ClaudeCodeAdapter({
        ...(options.claudePermissionMode === undefined ? {} : { permissionMode: options.claudePermissionMode }),
      }),
    ],
  })
  const address = await server.listen({ host: options.host, port })
  server.log.info(`zephyr-kanban ready at ${address}`)
}

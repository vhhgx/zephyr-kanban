import { createKanbanCore } from '@zephyr-kanban/core'
import { databasePath } from '../config/paths.js'
import { createServer } from '../server/create-server.js'
import { AgyAdapter } from '../agents/agy-adapter.js'
import { ClaudeCodeAdapter } from '../agents/claude-adapter.js'
import { CodeBuddyAdapter } from '../agents/codebuddy-adapter.js'
import { CodexAdapter, detectCodexSandbox } from '../agents/codex-adapter.js'
import { CommandCodeAdapter } from '../agents/command-code-adapter.js'
import { KimiAdapter } from '../agents/kimi-adapter.js'
import { OpencodeAdapter } from '../agents/opencode-adapter.js'
import { PiAdapter } from '../agents/pi-adapter.js'
import { QoderAdapter } from '../agents/qoder-adapter.js'

export interface WebOptions {
  readonly host: string
  readonly port: string
  readonly database?: string
  readonly adapter: string
  readonly claudePermissionMode?: string
  readonly codexSandbox?: string
  readonly codexIgnoreUserConfig?: boolean
}

/**
 * Codex 沙箱模式解析顺序：--codex-sandbox 启动参数 > 全局设置（codexSandbox）> 启动探测。
 * 探测失败（bwrap 不可用的内核）自动回退 danger-full-access 并给出启动警告。
 */
function resolveCodexSandbox(databaseFile: string, explicit: string | undefined): { sandbox: string; note: string | null } {
  if (explicit !== undefined) return { sandbox: explicit, note: null }
  const core = createKanbanCore(databaseFile)
  let configured: string | null = null
  try {
    configured = core.settings.get().codexSandbox
  } finally {
    core.close()
  }
  if (configured !== null) return { sandbox: configured, note: null }
  const detected = detectCodexSandbox()
  return {
    sandbox: detected,
    note: detected === 'danger-full-access'
      ? 'codex bwrap sandbox is unavailable on this host; falling back to danger-full-access (set one explicitly in 设置 → Codex 执行沙箱 to silence this)'
      : null,
  }
}

export async function startWeb(options: WebOptions): Promise<void> {
  if (!/^\d+$/.test(options.port)) throw new Error('Port must be between 1 and 65535')
  const port = Number.parseInt(options.port, 10)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Port must be between 1 and 65535')
  const databaseFile = options.database ?? databasePath()
  const codex = resolveCodexSandbox(databaseFile, options.codexSandbox)
  const server = await createServer({
    databaseFile,
    logger: true,
    defaultAdapter: options.adapter,
    port,
    adapters: [
      new CodexAdapter({
        sandbox: codex.sandbox,
        ...(options.codexIgnoreUserConfig === undefined ? {} : { ignoreUserConfig: options.codexIgnoreUserConfig }),
      }),
      new ClaudeCodeAdapter({
        ...(options.claudePermissionMode === undefined ? {} : { permissionMode: options.claudePermissionMode }),
      }),
      new PiAdapter(),
      new OpencodeAdapter(),
      new CommandCodeAdapter(),
      new KimiAdapter(),
      new AgyAdapter(),
      new CodeBuddyAdapter(),
      new CodeBuddyAdapter({ type: 'codebuddy-cn', internetEnvironment: 'china' }),
      new QoderAdapter(),
      new QoderAdapter({ type: 'qoder-cn', executable: 'qoderclicn' }),
    ],
  })
  if (codex.note !== null) server.log.warn(codex.note)
  const address = await server.listen({ host: options.host, port })
  // Detached development servers have a separate process group. Give onClose
  // a chance to stop them when the CLI itself receives a shutdown signal.
  const shutdown = () => { void server.close().catch(() => { process.exitCode = 1 }) }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  server.log.info(`zephyr-kanban ready at ${address}`)
}

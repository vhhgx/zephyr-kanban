import type { KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { spawnSync } from 'node:child_process'
import { assistantMemoryIsolation } from '../../agents/assistant-memory.js'
import { listAdapterModels, type AdapterModelsResult } from '../../agents/model-catalog.js'

const PROBE_COMMANDS: Readonly<Record<string, string>> = {
  // adapter type 与可执行文件名不一致的在这里映射；command-code 在
  // Windows 上叫 cmdc（cmd 被系统占用）。
  'command-code': process.platform === 'win32' ? 'cmdc' : 'cmd',
  'codebuddy-cn': 'codebuddy',
  qoder: 'qodercli',
  'qoder-cn': 'qoderclicn',
}

const AVAILABILITY_TTL_MS = 60_000

/**
 * CLI 可用性探测。Windows 上 npm 全局 CLI 的可执行体是 .cmd 批处理，
 * shell:false 直接 ENOENT；先跑 `where`（System32 内的真二进制，稳）
 * 判断存在性，再跑 `--version` 取版本号（版本取不到不影响 available）。
 */
function probeCommand(command: string): { available: boolean; version: string | null } {
  if (process.platform === 'win32') {
    const located = spawnSync('where', [command], { encoding: 'utf8', timeout: 3_000, windowsHide: true })
    if (located.status !== 0) return { available: false, version: null }
    const version = spawnSync(command, ['--version'], {
      encoding: 'utf8', timeout: 5_000, windowsHide: true, shell: true,
    })
    return {
      available: true,
      version: version.status === 0 ? (version.stdout || version.stderr).trim().split(/\r?\n/)[0] || null : null,
    }
  }
  const result = spawnSync(command, ['--version'], { encoding: 'utf8', timeout: 2_000, windowsHide: true })
  return {
    available: result.status === 0,
    version: result.status === 0 ? (result.stdout || result.stderr).trim().split(/\r?\n/)[0] || null : null,
  }
}

export function registerRuntimeRoutes(server: FastifyInstance, core: KanbanCore): void {
  // 探测会 spawnSync 阻塞事件循环：结果带 TTL 缓存，避免每次请求都探测。
  const availability = new Map<string, { at: number; available: boolean; version: string | null }>()
  const probeOnce = (type: string): { at: number; available: boolean; version: string | null } => {
    const cached = availability.get(type)
    if (cached !== undefined && Date.now() - cached.at < AVAILABILITY_TTL_MS) return cached
    const status = type === 'harness'
      ? { at: Date.now(), available: true, version: null }
      : (() => {
          const probed = probeCommand(PROBE_COMMANDS[type] ?? type)
          return { at: Date.now(), available: probed.available, version: probed.version }
        })()
    availability.set(type, status)
    return status
  }

  /**
   * 启动后预热一次：首个 `/api/v1/runtime` 请求就不必等 6 次 spawnSync。
   * 用 setImmediate 让出当前 tick，避免拖慢服务监听。
   */
  setImmediate(() => {
    for (const adapter of core.workflow.adapterConfigurations()) {
      try { probeOnce(adapter.type) } catch { /* 探测失败留给真实请求重试 */ }
    }
  })

  const modelCache = new Map<string, { at: number; result: AdapterModelsResult }>()

  server.get<{ Querystring: { adapterType?: string } }>('/api/v1/runtime/assistant-memory', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    core.workflow.checkAssistantMemory(request.query.adapterType)
    return { ok: true }
  })

  server.get('/api/v1/runtime', async () => {
    const adapters = core.workflow.adapterConfigurations()
    return {
      defaultAdapter: core.workflow.defaultAdapterType(),
      assistantMemoryIsolation: adapters.some(adapter => adapter.supportsAssistantMemory) && assistantMemoryIsolation(),
      adapters: adapters.map(adapter => ({
        ...adapter,
        ...probeOnce(adapter.type),
      })),
    }
  })

  server.get<{ Params: { type: string }; Querystring: { refresh?: string } }>('/api/v1/runtime/adapters/:type/models', async request => {
    const adapterType = request.params.type
    const refresh = request.query.refresh === '1' || request.query.refresh === 'true'
    const now = Date.now()
    const cached = modelCache.get(adapterType)
    if (!refresh && cached !== undefined && now - cached.at < AVAILABILITY_TTL_MS) {
      return cached.result
    }
    const result = await listAdapterModels(adapterType)
    modelCache.set(adapterType, { at: now, result })
    return result
  })

  server.get<{ Params: { id: string } }>('/api/v1/projects/:id/executions', async request => ({
    executions: core.workflow.projectExecutions(request.params.id),
  }))

  // 执行输出回放：Agent 窗口后打开时拉取该执行已落盘的 stdout/stderr，与 WS 增量
  // 拼接成完整流（WS 只推实时事件，snapshot 不带输出历史）。
  server.get<{ Params: { id: string } }>('/api/v1/executions/:id/output', async request => ({
    executionId: request.params.id,
    output: core.executionOutput.read(request.params.id),
  }))
}

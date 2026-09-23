import type { KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { spawnSync } from 'node:child_process'

const PROBE_COMMANDS: Readonly<Record<string, string>> = {
  // adapter type 与可执行文件名不一致的在这里映射；command-code 在
  // Windows 上叫 cmdc（cmd 被系统占用）。
  'command-code': process.platform === 'win32' ? 'cmdc' : 'cmd',
}

const AVAILABILITY_TTL_MS = 60_000

export function registerRuntimeRoutes(server: FastifyInstance, core: KanbanCore): void {
  // 探测会 spawnSync 阻塞事件循环：结果带 60s TTL 缓存，避免每次请求都探测。
  const availability = new Map<string, { at: number; available: boolean; version: string | null }>()
  server.get('/api/v1/runtime', async () => ({
    defaultAdapter: core.workflow.defaultAdapterType(),
    adapters: core.workflow.adapterConfigurations().map(adapter => {
      const type = adapter.type
      const cached = availability.get(type)
      let status = cached !== undefined && Date.now() - cached.at < AVAILABILITY_TTL_MS ? cached : undefined
      if (status === undefined) {
        if (type === 'harness') status = { at: Date.now(), available: true, version: null }
        else {
          const result = spawnSync(PROBE_COMMANDS[type] ?? type, ['--version'], {
            encoding: 'utf8', timeout: 2_000, windowsHide: true,
            // Windows 上 npm 全局 CLI 的可执行体是 .cmd 批处理：shell:false 无法执行
            // （ENOENT），会被误判为「未安装」。开 shell 让系统解析，POSIX 不受影响。
            shell: process.platform === 'win32',
          })
          status = {
            at: Date.now(),
            available: result.status === 0,
            version: result.status === 0 ? (result.stdout || result.stderr).trim().split(/\r?\n/)[0] || null : null,
          }
        }
        availability.set(type, status)
      }
      return { ...adapter, ...status }
    }),
  }))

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

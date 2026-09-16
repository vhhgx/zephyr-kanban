import type { KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import { spawnSync } from 'node:child_process'

const PROBE_COMMANDS: Readonly<Record<string, string>> = {
  // adapter type 与可执行文件名不一致的在这里映射；command-code 在
  // Windows 上叫 cmdc（cmd 被系统占用）。
  'command-code': process.platform === 'win32' ? 'cmdc' : 'cmd',
}

export function registerRuntimeRoutes(server: FastifyInstance, core: KanbanCore): void {
  const availability = new Map<string, { available: boolean; version: string | null }>()
  server.get('/api/v1/runtime', async () => ({
    defaultAdapter: core.workflow.defaultAdapterType(),
    adapters: core.workflow.adapterConfigurations().map(adapter => {
      const type = adapter.type
      let status = availability.get(type)
      if (status === undefined) {
        if (type === 'harness') status = { available: true, version: null }
        else {
          const result = spawnSync(PROBE_COMMANDS[type] ?? type, ['--version'], {
            encoding: 'utf8', timeout: 2_000, windowsHide: true, shell: false,
          })
          status = {
            available: result.status === 0,
            version: result.status === 0 ? (result.stdout || result.stderr).trim().split(/\r?\n/)[0] ?? null : null,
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
}

import type { FastifyRequest } from 'fastify'
import { DomainError } from '@zephyr-kanban/core'

/**
 * 无沙箱/全放行的权限档：只有回环请求或 admin scope 令牌可以申请。
 * 防止 read/write 级令牌绕过沙箱执行任意代码（审计 AUD-04）。
 */
const DANGEROUS_PERMISSION_MODES: ReadonlySet<string> = new Set(['bypassPermissions', 'danger-full-access', 'yolo'])

export function assertPermissionModeAllowed(request: FastifyRequest, mode: unknown): void {
  if (typeof mode !== 'string' || !DANGEROUS_PERMISSION_MODES.has(mode)) return
  const privileged = request.zephyrAuthKind === 'loopback'
    || request.zephyrPrincipal?.scopes.includes('admin') === true
  if (!privileged) {
    throw new DomainError('forbidden', '该权限模式仅限本机或管理员令牌使用', { permissionMode: mode })
  }
}

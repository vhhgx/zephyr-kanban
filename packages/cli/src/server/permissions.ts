import type { FastifyRequest } from 'fastify'
import { DomainError, isDangerousPermissionMode } from '@zephyr-kanban/core'

/**
 * 是否为「特权调用方」：回环请求，或持有 admin scope 的令牌。
 *
 * 危险权限档（无沙箱 / 全放行）只能由它写入或请求。这个判据必须覆盖**两条**入口：
 * 单次请求里的 `permissionMode`（`assertPermissionModeAllowed`），以及把危险档
 * 写成全局默认值的设置更新（`PUT /api/v1/settings` → `SettingsService.update`）。
 * 只守前者会被后者绕过（AUD-04）。
 */
export function isPrivilegedRequest(request: FastifyRequest): boolean {
  return request.zephyrAuthKind === 'loopback'
    || request.zephyrPrincipal?.scopes.includes('admin') === true
}

export function assertPermissionModeAllowed(
  request: FastifyRequest,
  mode: unknown,
  adapterType?: unknown,
): void {
  const permissionMode = typeof mode === 'string' ? mode : undefined
  const adapter = typeof adapterType === 'string' ? adapterType : undefined
  if (!isDangerousPermissionMode(permissionMode, adapter)) return
  if (!isPrivilegedRequest(request)) {
    throw new DomainError('forbidden', '该权限模式仅限本机或管理员令牌使用', {
      ...(permissionMode === undefined ? {} : { permissionMode }),
      ...(adapter === undefined ? {} : { adapterType: adapter }),
    })
  }
}

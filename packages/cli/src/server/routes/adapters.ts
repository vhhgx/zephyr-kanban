import { DomainError, isLoopbackAddress, type KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { HarnessBridgeAdapter } from '../../agents/harness-bridge-adapter.js'

interface RegistrationBody {
  readonly registrationId?: unknown
  readonly bridgeUrl?: unknown
  readonly token?: unknown
}

interface DynamicRegistration {
  readonly adapter: HarnessBridgeAdapter
  readonly dispose: () => void
  lease: ReturnType<typeof setTimeout>
}

export interface AdapterRouteOptions {
  readonly leaseMs?: number
}

function requireLoopback(request: FastifyRequest): void {
  if (!isLoopbackAddress(request.ip)) throw new DomainError('forbidden', 'Harness adapter registration is restricted to loopback')
}

function required(value: unknown, name: string, maximum: number): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maximum) {
    throw new DomainError('validation', `${name} is invalid`)
  }
  return value
}

function bridgeUrl(value: unknown): string {
  const raw = required(value, 'bridgeUrl', 2_048)
  let parsed: URL
  try { parsed = new URL(raw) }
  catch { throw new DomainError('validation', 'bridgeUrl is invalid') }
  if (parsed.protocol !== 'http:' || !isLoopbackAddress(parsed.hostname)
    || parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    throw new DomainError('validation', 'Harness bridge URL must be an unauthenticated loopback HTTP URL')
  }
  return parsed.toString().replace(/\/$/, '')
}

export function registerAdapterRoutes(server: FastifyInstance, core: KanbanCore, options: AdapterRouteOptions = {}): void {
  const leaseMs = options.leaseMs ?? 20_000
  const registrations = new Map<string, DynamicRegistration>()

  const remove = async (type: string, registrationId?: string): Promise<boolean> => {
    const existing = registrations.get(type)
    if (existing === undefined || (registrationId !== undefined && existing.adapter.registrationId !== registrationId)) return false
    registrations.delete(type)
    clearTimeout(existing.lease)
    existing.dispose()
    await existing.adapter.stop().catch(() => undefined)
    return true
  }

  const renew = (type: string, registration: DynamicRegistration): void => {
    clearTimeout(registration.lease)
    registration.lease = setTimeout(() => { void remove(type, registration.adapter.registrationId) }, leaseMs)
    registration.lease.unref()
  }

  server.post<{ Body: RegistrationBody }>('/api/v1/internal/adapters/harness/register', async (request, reply) => {
    requireLoopback(request)
    const registrationId = required(request.body?.registrationId, 'registrationId', 240)
    const token = required(request.body?.token, 'token', 1_024)
    const url = bridgeUrl(request.body?.bridgeUrl)
    const existing = registrations.get('harness')
    if (existing?.adapter.registrationId === registrationId) {
      if (!existing.adapter.matchesRegistration(url, token)) {
        throw new DomainError('conflict', 'Harness registration ID was reused for another bridge')
      }
      renew('harness', existing)
      return { registered: true, adapterType: 'harness', registrationId }
    }
    const adapter = new HarnessBridgeAdapter({ bridgeUrl: url, token, registrationId })
    try { await adapter.health() }
    catch (error) {
      return reply.status(502).send({
        error: { code: 'unavailable', message: error instanceof Error ? error.message : 'Harness bridge is unavailable' },
      })
    }
    if (existing !== undefined) await remove('harness')
    const registration: DynamicRegistration = {
      adapter,
      dispose: core.workflow.registerAdapter(adapter),
      lease: setTimeout(() => undefined, leaseMs),
    }
    registrations.set('harness', registration)
    renew('harness', registration)
    core.workflow.recover()
    return { registered: true, adapterType: 'harness', registrationId }
  })

  server.post<{ Body: { registrationId?: unknown } }>('/api/v1/internal/adapters/harness/unregister', async request => {
    requireLoopback(request)
    const registrationId = required(request.body?.registrationId, 'registrationId', 240)
    return { unregistered: await remove('harness', registrationId) }
  })

  server.addHook('onClose', async () => {
    await Promise.all([...registrations.keys()].map(type => remove(type)))
  })
}

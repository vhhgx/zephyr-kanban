import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type {
  AgentContext,
  AgentEvent,
  AgentResult,
  AgentTask,
  HarnessAgentAdapter,
} from './index.js'

export const HARNESS_BRIDGE_PREFIX = '/api/zephyr-kanban/agent-bridge'

interface BridgeConfig {
  readonly maxTitleBytes: number
  readonly maxPromptBytes: number
  readonly maxCommentBytes: number
}

interface ExecuteRequest {
  readonly operation: 'run' | 'resume'
  readonly sessionId?: string
  readonly task: AgentTask
  readonly cwd: string
  readonly context: AgentContext
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  response.end(JSON.stringify(body))
}

function sameSecret(candidate: string | undefined, expected: string): boolean {
  if (candidate === undefined || candidate.length !== expected.length) return false
  let mismatch = 0
  for (let index = 0; index < candidate.length; index += 1) mismatch |= candidate.charCodeAt(index) ^ expected.charCodeAt(index)
  return mismatch === 0
}

function isLoopback(address: string | undefined): boolean {
  if (address === undefined) return false
  const normalized = address.toLowerCase()
  return normalized === '::1' || normalized.startsWith('127.') || normalized.startsWith('::ffff:127.')
}

function loopbackHost(request: IncomingMessage): boolean {
  if (!isLoopback(request.socket.remoteAddress)) return false
  const host = request.headers.host
  if (typeof host !== 'string') return false
  try {
    const hostname = new URL(`http://${host}`).hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return hostname === 'localhost' || hostname === '::1' || hostname.startsWith('127.')
  } catch {
    return false
  }
}

function authorized(request: IncomingMessage, secret: string): boolean {
  if (!loopbackHost(request)) return false
  const authorization = request.headers.authorization
  return typeof authorization === 'string' && sameSecret(/^Bearer\s+(.+)$/i.exec(authorization)?.[1], secret)
}

async function readJson(request: IncomingMessage, maximumBytes: number): Promise<unknown> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const value of request) {
    const chunk = value as Uint8Array
    size += chunk.byteLength
    if (size > maximumBytes) throw new Error('body-too-large')
    chunks.push(chunk)
  }
  const joined = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return JSON.parse(new TextDecoder().decode(joined))
}

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\')
}

const VALID_CARD_TYPES = new Set(['project', 'requirement', 'bug', 'task', 'acceptance', 'memo', 'feature', 'document', 'version'])

function executeRequest(value: unknown, config: BridgeConfig): ExecuteRequest | null {
  const input = object(value)
  const task = object(input?.task)
  const context = object(input?.context)
  if ((input?.operation !== 'run' && input?.operation !== 'resume')
    || typeof input.cwd !== 'string' || input.cwd === '' || !isAbsolutePath(input.cwd)
    || typeof task?.cardId !== 'string' || task.cardId === ''
    || !VALID_CARD_TYPES.has(String(task.type))
    || typeof task.title !== 'string' || byteLength(task.title) > config.maxTitleBytes
    || typeof task.instruction !== 'string' || byteLength(task.instruction) > config.maxCommentBytes
    || typeof task.acceptanceCriteria !== 'string'
    || (task.permissionMode !== undefined && task.permissionMode !== 'default')
    || typeof context?.prompt !== 'string' || byteLength(context.prompt) > config.maxPromptBytes
    || typeof context.frozenContext !== 'string' || byteLength(context.frozenContext) > config.maxPromptBytes
    || (input.operation === 'resume' && (typeof input.sessionId !== 'string' || input.sessionId === ''))) return null
  return {
    operation: input.operation,
    ...(typeof input.sessionId === 'string' ? { sessionId: input.sessionId } : {}),
    cwd: input.cwd,
    task: task as unknown as AgentTask,
    context: context as unknown as AgentContext,
  }
}

function writeLine(response: ServerResponse, value: unknown): void {
  if (!response.destroyed && !response.writableEnded) response.write(`${JSON.stringify(value)}\n`)
}

export function makeHarnessBridgeRoutes(
  adapter: HarnessAgentAdapter,
  config: BridgeConfig,
  secret: string,
): readonly WebRoute[] {
  const guard = (request: IncomingMessage, response: ServerResponse): boolean => {
    if (authorized(request, secret)) return true
    writeJson(response, 403, { error: 'forbidden' })
    return false
  }
  const health: WebRoute = {
    kind: 'exact',
    path: `${HARNESS_BRIDGE_PREFIX}/health`,
    handler(request, response) {
      if (request.method !== 'GET') return writeJson(response, 405, { error: 'method-not-allowed' })
      if (!guard(request, response)) return
      writeJson(response, 200, { service: 'zephyr-kanban-harness-bridge', adapterType: adapter.type })
    },
  }
  const execute: WebRoute = {
    kind: 'exact',
    path: `${HARNESS_BRIDGE_PREFIX}/execute`,
    async handler(request, response) {
      if (request.method !== 'POST') return writeJson(response, 405, { error: 'method-not-allowed' })
      if (!guard(request, response)) return
      if (!(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
        return writeJson(response, 415, { error: 'json-required' })
      }
      let input: ExecuteRequest | null
      try {
        const value = await readJson(request, config.maxPromptBytes * 2 + config.maxCommentBytes + config.maxTitleBytes + 32_768)
        input = executeRequest(value, config)
      } catch (error) {
        return writeJson(response, error instanceof Error && error.message === 'body-too-large' ? 413 : 400, { error: 'invalid-request' })
      }
      if (input === null) return writeJson(response, 400, { error: 'invalid-request' })
      response.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      let settled = false
      let clientClosed = false
      let activeSessionId = input.sessionId
      const cancelActiveSession = (): void => {
        if (!settled && activeSessionId !== undefined) void adapter.stop(activeSessionId).catch(() => undefined)
      }
      response.once('close', () => {
        clientClosed = true
        cancelActiveSession()
      })
      const onEvent = (event: AgentEvent): void => {
        if (event.type === 'session') {
          activeSessionId = event.sessionId
          if (clientClosed) cancelActiveSession()
        }
        writeLine(response, { kind: 'event', event })
      }
      try {
        const handle = input.operation === 'resume'
          ? await adapter.resume(input.sessionId!, input.task, input.cwd, input.context, onEvent)
          : await adapter.run(input.task, input.cwd, input.context, onEvent)
        activeSessionId = handle.sessionId
        if (clientClosed) cancelActiveSession()
        const result: AgentResult = await handle.completed
        writeLine(response, { kind: 'result', result })
      } catch (error) {
        writeLine(response, { kind: 'error', message: error instanceof Error ? error.message : String(error) })
      } finally {
        settled = true
        response.end()
      }
    },
  }
  const stop: WebRoute = {
    kind: 'exact',
    path: `${HARNESS_BRIDGE_PREFIX}/stop`,
    async handler(request, response) {
      if (request.method !== 'POST') return writeJson(response, 405, { error: 'method-not-allowed' })
      if (!guard(request, response)) return
      let sessionId: string | undefined
      try {
        const value = object(await readJson(request, 4_096))
        if (value === null || (value.sessionId !== undefined && typeof value.sessionId !== 'string')) {
          return writeJson(response, 400, { error: 'invalid-request' })
        }
        if (value.all === true && value.sessionId === undefined) {
          await adapter.stopAll()
          return writeJson(response, 200, { stopped: true })
        }
        if (typeof value.sessionId !== 'string' || !value.sessionId.trim() || value.all !== undefined) {
          return writeJson(response, 400, { error: 'stop-target-required' })
        }
        sessionId = value.sessionId
      } catch {
        return writeJson(response, 400, { error: 'invalid-request' })
      }
      await adapter.stop(sessionId)
      writeJson(response, 200, { stopped: true })
    },
  }
  return [health, execute, stop]
}

export interface StandaloneBridgeRegistration {
  readonly registrationId: string
  readonly bridgeUrl: string
  readonly token: string
}

function loopbackServerUrl(value: string): URL | null {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if ((url.protocol !== 'http:' && url.protocol !== 'https:')
      || (hostname !== 'localhost' && hostname !== '::1' && !hostname.startsWith('127.'))
      || url.username !== '' || url.password !== '') return null
    return url
  } catch {
    return null
  }
}

export async function registerWithStandalone(
  serverUrl: string,
  registration: StandaloneBridgeRegistration,
  signal: AbortSignal,
): Promise<boolean> {
  const url = loopbackServerUrl(serverUrl)
  if (url === null) return false
  url.pathname = '/api/v1/internal/adapters/harness/register'
  url.search = ''
  url.hash = ''
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(registration),
    signal,
  })
  return response.ok
}

export async function unregisterFromStandalone(
  serverUrl: string,
  registrationId: string,
  signal: AbortSignal,
): Promise<void> {
  const url = loopbackServerUrl(serverUrl)
  if (url === null) return
  url.pathname = '/api/v1/internal/adapters/harness/unregister'
  url.search = ''
  url.hash = ''
  await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ registrationId }),
    signal,
  })
}

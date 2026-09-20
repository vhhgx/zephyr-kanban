// Tiny HTTP client for the isolated zephyr-kanban API (port 4278 only).
import { API_ORIGIN } from '../config.mjs'

export class ApiError extends Error {}

export function createApi(origin = API_ORIGIN) {
  if (!origin.endsWith(':4278')) {
    throw new Error(`visual harness refuses to talk to ${origin}; only the isolated API on port 4278 is allowed`)
  }
  async function request(method, path, body) {
    const headers = {}
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await fetch(origin + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    let payload = null
    if (text !== '') {
      try { payload = JSON.parse(text) } catch { payload = text }
    }
    if (!response.ok) {
      const detail = typeof payload === 'object' && payload !== null && payload.error !== undefined
        ? `${payload.error.code}: ${payload.error.message}`
        : String(text).slice(0, 400)
      throw new ApiError(`${method} ${path} -> HTTP ${response.status} (${detail})`)
    }
    return payload
  }
  return {
    origin,
    request,
    get: path => request('GET', path),
    post: (path, body) => request('POST', path, body),
    patch: (path, body) => request('PATCH', path, body),
    put: (path, body) => request('PUT', path, body),
    delete: path => request('DELETE', path),
  }
}

export async function waitForApi(origin = API_ORIGIN, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/api/v1/health`)
      if (response.ok) {
        const payload = await response.json()
        if (payload.status === 'ok') return payload
      }
    } catch (cause) { lastError = cause }
    await new Promise(resolve => { setTimeout(resolve, 200) })
  }
  throw new Error(`Isolated API on ${origin} is not reachable: ${lastError?.message ?? 'timed out'}`)
}

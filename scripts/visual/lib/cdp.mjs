// Minimal Chrome DevTools Protocol client: no npm dependencies, uses the
// global WebSocket + fetch available in Node >= 22.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CHROME } from '../config.mjs'

export const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })

export class CdpError extends Error {}

export class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    ws.addEventListener('message', event => {
      let message
      try {
        message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
      } catch {
        return
      }
      if (message.id === undefined) return
      const entry = this.pending.get(message.id)
      if (entry === undefined) return
      this.pending.delete(message.id)
      if (message.error !== undefined) entry.reject(new CdpError(`${entry.method}: ${message.error.message}`))
      else entry.resolve(message.result)
    })
  }

  static async connect(wsUrl, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs
    let lastError
    while (Date.now() < deadline) {
      try {
        const ws = new WebSocket(wsUrl)
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('WebSocket open timed out')), 5_000)
          ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
          ws.addEventListener('error', event => {
            clearTimeout(timer)
            reject(new Error(`WebSocket error: ${String(event?.message ?? 'unknown')}`))
          }, { once: true })
        })
        return new CdpClient(ws)
      } catch (cause) {
        lastError = cause
        await sleep(150)
      }
    }
    throw lastError ?? new Error('Unable to open CDP WebSocket')
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method })
      const payload = sessionId === undefined ? { id, method, params } : { id, method, params, sessionId }
      try {
        this.ws.send(JSON.stringify(payload))
      } catch (cause) {
        this.pending.delete(id)
        reject(cause)
      }
    })
  }

  close() {
    try { this.ws.close() } catch { /* already closed */ }
  }
}

/**
 * Launch headless Chrome with a deterministic rendering configuration and wait
 * until its DevTools endpoint answers.
 */
export async function startChrome({ port, headless = true, extraArgs = [] }) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'zephyr-visual-chrome-'))
  const args = [
    headless ? '--headless=new' : '--headless=old',
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${userDataDir}`,
    '--force-device-scale-factor=1',
    '--force-color-profile=srgb',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,OptimizationHints',
    '--disable-sync',
    '--disable-extensions',
    '--disable-component-update',
    '--no-service-autorun',
    '--password-store=basic',
    '--use-mock-keychain',
    '--hide-scrollbars',
    '--lang=zh-CN',
    '--window-size=1440,900',
    'about:blank',
    ...extraArgs,
  ]
  const child = spawn(CHROME, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, TZ: 'UTC' },
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  let exited = null
  child.on('exit', code => { exited = code })

  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`Chrome exited early (code ${exited}):\n${stderr.slice(-2000)}`)
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) {
        const info = await response.json()
        if (typeof info.webSocketDebuggerUrl === 'string') {
          return {
            browserWsUrl: info.webSocketDebuggerUrl,
            userDataDir,
            pid: child.pid,
            async close() {
              try { child.kill('SIGKILL') } catch { /* already gone */ }
              try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* best effort */ }
            },
          }
        }
      }
    } catch { /* not up yet */ }
    await sleep(150)
  }
  try { child.kill('SIGKILL') } catch { /* already gone */ }
  throw new Error(`Chrome DevTools endpoint did not come up on port ${port}:\n${stderr.slice(-2000)}`)
}

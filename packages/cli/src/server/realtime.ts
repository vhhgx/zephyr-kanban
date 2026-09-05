import type { KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import { spawn as spawnPty } from 'node-pty'
import { pendingApprovals } from './routes/notifications.js'

interface TerminalQuery {
  projectId?: string
  cols?: string
  rows?: string
}

function positiveInteger(value: string | undefined, fallback: number, maximum: number): number {
  const parsed = Number.parseInt(value ?? '', 10)
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback
}

export async function registerRealtime(server: FastifyInstance, core: KanbanCore): Promise<void> {
  await server.register(websocket, {
    options: { maxPayload: 64 * 1024 },
  })

  server.get<{ Querystring: TerminalQuery }>('/ws/terminal', { websocket: true }, (socket, request) => {
    const project = request.query.projectId === undefined ? null : core.repository.getProject(request.query.projectId)
    if (project === null) {
      socket.close(1008, 'Project not found')
      return
    }
    const shell = process.platform === 'win32' ? process.env.ComSpec ?? 'powershell.exe' : process.env.SHELL ?? '/bin/sh'
    const terminal = spawnPty(shell, [], {
      name: 'xterm-256color',
      cols: positiveInteger(request.query.cols, 100, 400),
      rows: positiveInteger(request.query.rows, 30, 200),
      cwd: project.path,
      env: { ...process.env, TERM: 'xterm-256color' },
    })
    const output = terminal.onData(data => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: 'output', data }))
    })
    const exit = terminal.onExit(event => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: 'exit', ...event }))
      socket.close(1000, 'Terminal exited')
    })
    socket.on('message', (raw: Buffer) => {
      try {
        const message = JSON.parse(raw.toString()) as { type?: string; data?: unknown; cols?: unknown; rows?: unknown }
        if (message.type === 'input' && typeof message.data === 'string') terminal.write(message.data)
        if (message.type === 'resize' && typeof message.cols === 'number' && typeof message.rows === 'number') {
          terminal.resize(Math.max(2, Math.min(400, Math.floor(message.cols))), Math.max(1, Math.min(200, Math.floor(message.rows))))
        }
      } catch {
        socket.send(JSON.stringify({ type: 'error', message: 'Invalid terminal frame' }))
      }
    })
    socket.on('close', () => {
      output.dispose()
      exit.dispose()
      try { terminal.kill() } catch { /* process already exited */ }
    })
  })

  server.get('/ws/notifications', { websocket: true }, socket => {
    const send = (): void => {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ type: 'notifications', notifications: pendingApprovals(core) }))
      }
    }
    send()
    const unsubscribe = core.workflow.subscribe(send)
    socket.on('close', unsubscribe)
  })
}

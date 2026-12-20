import type { KanbanCore } from '@zephyr-kanban/core'
import type { FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import { spawn as spawnPty } from 'node-pty'
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { statSync } from 'node:fs'
import { pendingApprovals } from './routes/notifications.js'
import { sessionVisibility } from './session-visibility.js'

interface TerminalQuery {
  projectId?: string
  sessionId?: string
  cols?: string
  rows?: string
  /** 用户自选的终端启动目录；缺省或非法时回落到项目路径。 */
  cwd?: string
}

interface EventQuery {
  projectId?: string
  sessionId?: string
}

const MAX_TERMINAL_SESSIONS = 20

function positiveInteger(value: string | undefined, fallback: number, maximum: number): number {
  const parsed = Number.parseInt(value ?? '', 10)
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback
}

export async function registerRealtime(server: FastifyInstance, core: KanbanCore): Promise<void> {
  interface TerminalSession {
    readonly id: string
    readonly projectId: string
    readonly terminal: ReturnType<typeof spawnPty>
    readonly clients: Set<any>
    readonly output: string[]
    outputBytes: number
    cleanupTimer?: ReturnType<typeof setTimeout>
    exited: boolean
    exitCode: number | null
  }
  const terminalSessions = new Map<string, TerminalSession>()

  await server.register(websocket, {
    options: { maxPayload: 64 * 1024 },
  })

  server.get<{ Querystring: TerminalQuery }>('/ws/terminal', { websocket: true }, (socket, request) => {
    if (request.zephyrAuthKind === null) {
      socket.close(4401, 'Unauthorized')
      return
    }
    const project = request.query.projectId === undefined ? null : core.repository.getProject(request.query.projectId)
    if (project === null) {
      socket.close(1008, 'Project not found')
      return
    }
    let session = request.query.sessionId === undefined ? undefined : terminalSessions.get(request.query.sessionId)
    if (session !== undefined && session.projectId !== project.id) {
      socket.close(1008, 'Terminal session belongs to another project')
      return
    }
    if (session === undefined) {
      if (terminalSessions.size >= MAX_TERMINAL_SESSIONS) {
        socket.close(1013, 'Too many active terminal sessions')
        return
      }
      // Windows 默认优先 PowerShell（系统自带 Windows PowerShell），其次 pwsh，最后回落到 cmd。
      const shell = process.platform === 'win32'
        ? process.env.ZEPHYR_KANBAN_SHELL ?? 'powershell.exe'
        : process.env.SHELL ?? '/bin/sh'
      // 启动目录：用户自选 cwd 优先（必须是已存在的绝对目录），否则项目路径。
      const requestedCwd = request.query.cwd?.trim()
      let cwd = project.path
      if (requestedCwd !== undefined && requestedCwd !== '') {
        try {
          if (isAbsolute(requestedCwd) && statSync(requestedCwd).isDirectory()) cwd = resolve(requestedCwd)
        } catch { /* 目录不可达：静默回落到项目路径 */ }
      }
      let terminal: ReturnType<typeof spawnPty>
      try {
        terminal = spawnPty(shell, [], {
          name: 'xterm-256color',
          cols: positiveInteger(request.query.cols, 100, 400),
          rows: positiveInteger(request.query.rows, 30, 200),
          cwd,
          env: { ...process.env, TERM: 'xterm-256color' },
        })
      } catch {
        socket.send(JSON.stringify({ type: 'error', message: 'Failed to start terminal' }))
        socket.close(1011, 'Failed to start terminal')
        return
      }
      session = { id: randomUUID(), projectId: project.id, terminal, clients: new Set(), output: [], outputBytes: 0, exited: false, exitCode: null }
      terminalSessions.set(session.id, session)
      terminal.onData(data => {
        session!.output.push(data)
        // 增量累计长度，避免每次全量拼接（O(n²)）；回收时同步扣减。
        session!.outputBytes += data.length
        while (session!.outputBytes > 262_144 && session!.output.length > 1) {
          const dropped = session!.output.shift()!
          session!.outputBytes -= dropped.length
        }
        const frame = JSON.stringify({ type: 'output', data })
        for (const client of session!.clients) if (client.readyState === client.OPEN) client.send(frame)
      })
      terminal.onExit(event => {
        session!.exited = true
        session!.exitCode = event.exitCode
        const frame = JSON.stringify({ type: 'exit', ...event })
        for (const client of session!.clients) if (client.readyState === client.OPEN) {
          client.send(frame)
          client.close(1000, 'Terminal exited')
        }
        session!.clients.clear()
        // 会话保留一段时间供重连回放退出状态，到期再清理（原先立即删除导致回放分支不可达）。
        session!.cleanupTimer = setTimeout(() => {
          terminalSessions.delete(session!.id)
        }, 60_000)
        session!.cleanupTimer.unref?.()
      })
    }
    if (session.cleanupTimer !== undefined) clearTimeout(session.cleanupTimer)
    session.clients.add(socket)
    socket.send(JSON.stringify({ type: 'session', sessionId: session.id, projectId: session.projectId }))
    if (session.output.length > 0) socket.send(JSON.stringify({ type: 'output', data: session.output.join('') }))
    if (session.exited) socket.send(JSON.stringify({ type: 'exit', exitCode: session.exitCode ?? 0 }))
    const terminalSession = session
    socket.on('message', (raw: Buffer) => {
      try {
        const message = JSON.parse(raw.toString()) as { type?: string; data?: unknown; cols?: unknown; rows?: unknown }
        if (message.type === 'input' && typeof message.data === 'string') terminalSession.terminal.write(message.data)
        if (message.type === 'resize' && typeof message.cols === 'number' && typeof message.rows === 'number') {
          terminalSession.terminal.resize(Math.max(2, Math.min(400, Math.floor(message.cols))), Math.max(1, Math.min(200, Math.floor(message.rows))))
        }
        if (message.type === 'close') {
          if (terminalSession.cleanupTimer !== undefined) clearTimeout(terminalSession.cleanupTimer)
          try { terminalSession.terminal.kill() } catch { /* process already exited */ }
          terminalSessions.delete(terminalSession.id)
        }
      } catch {
        socket.send(JSON.stringify({ type: 'error', message: 'Invalid terminal frame' }))
      }
    })
    socket.on('close', () => {
      terminalSession.clients.delete(socket)
      if (terminalSession.clients.size === 0) {
        if (terminalSession.cleanupTimer !== undefined) clearTimeout(terminalSession.cleanupTimer)
        if (terminalSession.exited) {
          terminalSession.cleanupTimer = setTimeout(() => {
            terminalSessions.delete(terminalSession.id)
          }, 60_000)
          terminalSession.cleanupTimer.unref?.()
        } else {
          terminalSession.cleanupTimer = setTimeout(() => {
            try { terminalSession.terminal.kill() } catch { /* process already exited */ }
            terminalSessions.delete(terminalSession.id)
          }, 15 * 60_000)
          terminalSession.cleanupTimer.unref?.()
        }
      }
    })
  })

  server.get('/ws/notifications', { websocket: true }, socket => {
    const send = (): void => {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ type: 'notifications', notifications: pendingApprovals(core) }))
      }
    }
    send()
    const unsubscribe = core.workflow.subscribe(event => {
      if (event.type !== 'session') send()
    })
    socket.on('close', unsubscribe)
  })

  server.get<{ Querystring: EventQuery }>('/ws/events', { websocket: true }, (socket, request) => {
    const sessionId = request.query.sessionId
    if (sessionId !== undefined && sessionId !== '') {
      if (core.repository.getRequirementSession(sessionId) === null) {
        socket.close(1008, 'Session not found')
        return
      }
      const view = sessionVisibility(request)
      const turn = view.snapshot(core.workflow.sessionSnapshot(sessionId))
      socket.send(JSON.stringify({
        type: 'session_snapshot',
        sessionId,
        running: turn !== null,
        turn,
        lastMessageId: turn?.userMessage.id ?? core.repository.lastRequirementSessionMessageId(sessionId),
      }))
      const unsubscribe = core.workflow.subscribe(event => {
        if (event.type === 'session' && event.sessionId === sessionId && socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify({ ...event, payload: view.payload(event.payload) }))
        }
      })
      socket.on('close', unsubscribe)
      return
    }
    const projectId = request.query.projectId
    if (projectId === undefined || core.repository.getProject(projectId) === null) {
      socket.close(1008, 'Project not found')
      return
    }
    socket.send(JSON.stringify({
      type: 'snapshot',
      projectId,
      executions: core.workflow.projectExecutions(projectId),
    }))
    const unsubscribe = core.workflow.subscribe(event => {
      if (event.type !== 'session' && event.projectId === projectId && socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify(event))
      }
    })
    socket.on('close', unsubscribe)
  })

  // 关服时回收所有 PTY，避免留下孤儿 shell（审计 AUD-07）。
  server.addHook('onClose', async () => {
    for (const session of terminalSessions.values()) {
      if (session.cleanupTimer !== undefined) clearTimeout(session.cleanupTimer)
      try { session.terminal.kill() } catch { /* 已退出 */ }
    }
    terminalSessions.clear()
  })
}

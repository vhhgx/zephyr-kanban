import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentEvent } from '../domain/agent.js'

/**
 * 执行输出落盘：把 Agent 执行过程中的 stdout / stderr 实时写进数据目录的
 * outputs/<executionId>.log，让「后打开的 Agent 窗口」也能回放正在跑的执行
 * 已产出的内容（WS 只推增量，snapshot 不带输出历史）。
 *
 * 单文件按执行 id 命名、追加写；读取有体积上限，超限只返回尾部。
 */
const MAX_READ_BYTES = 256 * 1024

/**
 * 执行 id 必须是单一安全路径段。落盘文件名直接由它拼出，而它来自路由参数
 * （`GET /api/v1/executions/:id/output`）—— 不做限制时 `..%2f..%2f` 之类可以
 * 让 join 逃出 outputs 目录读到任意 `*.log`。
 */
const SAFE_EXECUTION_ID = /^[A-Za-z0-9_-]{1,128}$/

export class ExecutionOutputService {
  constructor(private readonly directory: string) {
    mkdirSync(this.directory, { recursive: true })
  }

  private pathFor(executionId: string): string | null {
    if (!SAFE_EXECUTION_ID.test(executionId)) return null
    return join(this.directory, `${executionId}.log`)
  }

  /** 追加一条执行事件：session / status 不落盘（无输出内容），stdout / stderr 原样写。 */
  append(executionId: string, event: AgentEvent): void {
    if (event.type !== 'stdout' && event.type !== 'stderr') return
    const path = this.pathFor(executionId)
    if (path === null) return
    try {
      appendFileSync(path, event.text)
    } catch {
      // 落盘失败不影响执行本身：流式推送仍是主通道，这里只是历史回放兜底。
    }
  }

  /** 读取某个执行的输出（尾部优先）；没有记录或 id 不合法时返回空串。 */
  read(executionId: string): string {
    try {
      const path = this.pathFor(executionId)
      if (path === null || !existsSync(path)) return ''
      const content = readFileSync(path)
      if (content.byteLength <= MAX_READ_BYTES) return content.toString('utf8')
      return content.subarray(content.byteLength - MAX_READ_BYTES).toString('utf8')
    } catch {
      return ''
    }
  }

  exists(executionId: string): boolean {
    const path = this.pathFor(executionId)
    return path !== null && existsSync(path)
  }
}

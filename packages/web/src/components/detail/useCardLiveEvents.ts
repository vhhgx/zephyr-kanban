import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type { AgentEvent, Execution } from '@zephyr-kanban/core'
import { api } from '../../api/client.ts'

export interface UseCardLiveEventsOptions {
  readonly projectId: () => string | null
  readonly cardId: () => string
  /** 执行状态落盘（开始/成功/失败/取消）时静默刷新详情。 */
  readonly reload: () => void | Promise<void>
  /** 本卡片有新 stdout 时回调，参数为累计的实时输出。 */
  readonly onStdout?: (liveOutput: string) => void
  /** 当前活跃执行的 id：用于打开面板时回放已落盘的输出。 */
  readonly activeExecutionId?: () => string | null
}

export interface CardLiveEvents {
  readonly liveOutput: Ref<string>
  connect: () => void
  disconnect: () => void
}

/** 卡片浮窗内订阅该项目的执行事件：正在执行的卡片实时追加 Agent 输出。 */
export function useCardLiveEvents(options: UseCardLiveEventsOptions): CardLiveEvents {
  const liveOutput = ref('')
  let eventSocket: WebSocket | null = null
  let replayTimer: ReturnType<typeof setInterval> | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let socketGeneration = 0

  if (options.activeExecutionId !== undefined) {
    watch(options.activeExecutionId, (next, prev) => {
      if (next !== prev) liveOutput.value = ''
    })
  }

  /**
   * 回放已落盘的输出。
   *
   * 打开面板时立刻拉一次，之后按 2s 轮询补齐 —— WS 只推增量，而卡片详情
   * 往往是执行跑起来之后才打开的，不轮询的话在下次吐字前一直是空白
   * （用户看到的就是「等待结果」）。
   */
  function replayOnce(): void {
    if (disposed) return
    const activeId = options.activeExecutionId?.() ?? null
    if (activeId === null) return
    void api.executionOutput(activeId).then(output => {
      if (disposed || (options.activeExecutionId?.() ?? null) !== activeId) return
      // 只在回放比本地更完整时覆盖，避免把 WS 刚到的新增内容冲掉。
      if (output.length > liveOutput.value.length) {
        liveOutput.value = output
        options.onStdout?.(liveOutput.value)
      }
    }).catch(() => { /* 回放失败不影响实时流 */ })
  }

  function connect(): void {
    disconnect()
    if (disposed) return
    const generation = ++socketGeneration
    replayOnce()
    const project = options.projectId()
    if (!project) {
      // Unassigned work has no project event socket. A reopened panel still needs
      // to observe completion or cancellation of an existing analysis.
      replayTimer = setInterval(() => {
        if (!disposed && options.activeExecutionId?.()) void options.reload()
      }, 2_000)
      return
    }
    const socket = api.eventSocket(project)
    eventSocket = socket
    socket.addEventListener('message', event => {
      if (disposed || generation !== socketGeneration) return
      let message: {
        type?: string
        cardId?: string
        payload?: AgentEvent | Execution
      }
      try {
        message = JSON.parse(String(event.data)) as {
          type?: string
          cardId?: string
          payload?: AgentEvent | Execution
        }
      } catch {
        return
      }
      if (message.type === 'agent' && message.cardId === options.cardId()) {
        const payload = message.payload as AgentEvent
        if (payload.type === 'stdout') {
          liveOutput.value += payload.text
          options.onStdout?.(liveOutput.value)
        }
        return
      }
      if (message.type === 'execution' && (!message.cardId || message.cardId === options.cardId())) void options.reload()
    })
    socket.addEventListener('close', () => {
      if (disposed || generation !== socketGeneration) return
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        if (!disposed && generation === socketGeneration) connect()
      }, 2_000)
    })
    replayTimer = setInterval(replayOnce, 2_000)
  }

  function disconnect(): void {
    socketGeneration += 1
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (replayTimer !== null) {
      clearInterval(replayTimer)
      replayTimer = null
    }
    eventSocket?.close()
    eventSocket = null
  }

  watch(options.projectId, connect)
  onMounted(connect)
  onBeforeUnmount(() => {
    disposed = true
    disconnect()
  })

  return { liveOutput, connect, disconnect }
}

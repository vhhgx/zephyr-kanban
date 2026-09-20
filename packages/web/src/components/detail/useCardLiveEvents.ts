import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import type { AgentEvent, Execution } from '@zephyr-kanban/core'
import { api } from '../../api/client.ts'

export interface UseCardLiveEventsOptions {
  readonly projectId: () => string
  readonly cardId: () => string
  /** 执行状态落盘（开始/成功/失败/取消）时静默刷新详情。 */
  readonly reload: () => void | Promise<void>
  /** 本卡片有新 stdout 时回调，参数为累计的实时输出。 */
  readonly onStdout?: (liveOutput: string) => void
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

  function connect(): void {
    eventSocket = api.eventSocket(options.projectId())
    eventSocket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data)) as {
        type?: string
        cardId?: string
        payload?: AgentEvent | Execution
      }
      if (message.type === 'agent' && message.cardId === options.cardId()) {
        const payload = message.payload as AgentEvent
        if (payload.type === 'stdout') {
          liveOutput.value += payload.text
          options.onStdout?.(liveOutput.value)
        }
        return
      }
      if (message.type === 'execution') void options.reload()
    })
  }

  function disconnect(): void {
    eventSocket?.close()
    eventSocket = null
  }

  onMounted(connect)
  onBeforeUnmount(disconnect)

  return { liveOutput, connect, disconnect }
}

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { TERMINAL_WINDOWS_KEY, useWindowsStore } from '../src/stores/windows.ts'

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

describe('useWindowsStore', () => {
  it('窗口别名独立于会话标题，最小化后保留，清空后恢复自动名称', () => {
    const windows = useWindowsStore()
    windows.openAgent('p1', 'card')
    windows.openAgent('p1')
    const id = windows.agentWindows[0]!.id
    windows.rename('agent', id, '  核对接口  ')
    windows.toggle('agent', id)
    windows.setAgentTitle(id, '切换任务')
    windows.toggle('agent', id)
    expect(windows.agentWindows[0]?.customName).toBeUndefined()
    expect(windows.agentWindows[1]).toMatchObject({ customName: '核对接口', sessionTitle: '切换任务', initialCardId: 'card' })
    windows.rename('agent', id, '')
    expect(windows.agentWindows[1]?.customName).toBe('')
  })

  it('终端窗口名称随可恢复会话持久化', async () => {
    const windows = useWindowsStore()
    windows.openTerminal('p1')
    const id = windows.terminalWindows[0]!.id
    windows.setTerminalSession(id, 'session')
    windows.rename('terminal', id, '前端服务')
    await nextTick()
    setActivePinia(createPinia())
    const restored = useWindowsStore()
    restored.restoreSavedTerminalWindows(['p1'])
    expect(restored.terminalWindows[0]).toMatchObject({ customName: '前端服务', sessionId: 'session' })
  })

  it('层级从 TOOL_LAYER_START + 1 起，终端与 Agent 共用一个计数器', () => {
    const windows = useWindowsStore()

    windows.openTerminal('p1')
    windows.openAgent('p1')

    expect(windows.terminalWindows.map(item => item.layer)).toEqual([301])
    expect(windows.agentWindows.map(item => item.layer)).toEqual([302])
  })

  it('focus 抬到最新一层，最小化 / 恢复不改层号，恢复时移到队尾', () => {
    const windows = useWindowsStore()
    windows.openTerminal('p1')
    windows.openTerminal('p1')
    const [first, second] = windows.terminalWindows
    expect([first?.layer, second?.layer]).toEqual([301, 302])

    windows.focus('terminal', first!.id)
    expect(windows.terminalWindows.map(item => item.layer)).toEqual([303, 302])

    windows.toggle('terminal', first!.id)
    expect(windows.terminalWindows.find(item => item.id === first!.id)?.minimized).toBe(true)

    windows.toggle('terminal', first!.id)
    expect(windows.terminalWindows.map(item => item.id)).toEqual([second!.id, first!.id])
    expect(windows.terminalWindows[1]?.layer).toBe(303)
  })

  it('按原键持久化带会话的终端窗口', async () => {
    const windows = useWindowsStore()

    windows.openTerminal('p1')
    const id = windows.terminalWindows[0]!.id
    await nextTick()
    expect(JSON.parse(localStorage.getItem(TERMINAL_WINDOWS_KEY) ?? 'null')).toEqual([])

    windows.setTerminalSession(id, 'session-1')
    await nextTick()
    expect(JSON.parse(localStorage.getItem(TERMINAL_WINDOWS_KEY) ?? 'null'))
      .toEqual([{ id, projectId: 'p1', sessionId: 'session-1' }])
  })

  it('恢复上次终端：只续接现有项目的会话窗口，并以最小化状态回来', () => {
    localStorage.setItem(TERMINAL_WINDOWS_KEY, JSON.stringify([
      { id: 'w1', projectId: 'p1', sessionId: 's1' },
      { id: 'w2', projectId: 'gone', sessionId: 's2' },
      { id: 'w3', projectId: 'p1' },
      { id: 'w4', projectId: 'p1', sessionId: 's3', minimized: false },
    ]))
    const windows = useWindowsStore()

    windows.restoreSavedTerminalWindows(['p1', 'p2'])

    expect(windows.terminalWindows).toEqual([
      { id: 'w1', projectId: 'p1', sessionId: 's1', minimized: true, layer: 301 },
      { id: 'w4', projectId: 'p1', sessionId: 's3', minimized: true, layer: 302 },
    ])
  })

  it('存档损坏时清掉键而不是抛错', () => {
    localStorage.setItem(TERMINAL_WINDOWS_KEY, '{ 不是数组')
    const windows = useWindowsStore()

    windows.restoreSavedTerminalWindows(['p1'])

    expect(windows.terminalWindows).toEqual([])
    expect(localStorage.getItem(TERMINAL_WINDOWS_KEY)).toBeNull()
  })
})

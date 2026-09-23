import { describe, expect, it } from 'vitest'
import { renderCommitMessage } from '../src/domain/commit-message.js'

describe('renderCommitMessage', () => {
  it('maps card types to conventional-commit types and fills all placeholders', () => {
    expect(renderCommitMessage('{type}({scope}): {title}', { type: 'bug', title: '修复 SSRF 绕过', cardNumber: 7 }))
      .toBe('fix(ZK-7): 修复 SSRF 绕过\n\nCard: ZK-7')
    expect(renderCommitMessage('{type}({scope}): {title}', { type: 'feature', title: '导出审计', cardNumber: 12 }))
      .toContain('feat(ZK-12): 导出审计')
    expect(renderCommitMessage('{type}({scope}): {title}', { type: 'memo', title: '杂项', cardNumber: 3 }))
      .toContain('chore(ZK-3): 杂项')
  })

  it('respects custom templates and records the executor in the body', () => {
    const message = renderCommitMessage('[{scope}] {title}', { type: 'task', title: '接口实现', cardNumber: 9 }, { adapterType: 'codex', permissionMode: 'workspace-write' })
    expect(message).toBe('[ZK-9] 接口实现\n\nCard: ZK-9\nExecuted-By: codex (workspace-write)')
  })

  it('omits the executor line when no adapter ran the card', () => {
    const message = renderCommitMessage('{type}: {title}', { type: 'task', title: '手工提交', cardNumber: 4 })
    expect(message).toBe('feat: 手工提交\n\nCard: ZK-4')
  })
})

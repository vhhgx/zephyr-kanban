import { expect, it } from 'vitest'
import { agentOutput, formatRunReports, splitRunOutput } from '../src/run-output.ts'

it('separates Codex startup messages and diagnostics joined to the answer without swallowing prose', () => {
  const raw = [
    'WARNING: This thread is configured to ask a human for approval. Non-interactive.',
    '- To review requests yourself, run this turn from the TUI.',
    "- To change the thread's saved reviewer, pass an option.",
    '- To disable approval prompts, pass an option.',
    '2026-12-25T13:46:21.44Z  WARN codex_mcp_startup: MCP server unavailable',
    '2026-12-25T13:46:22.74Z ERROR rmcp::transport::worker: AuthRequired invalid_token https://mcp.vercel.com/',
    '检查已完成',
    '<<<HANDOFF>>>{"summary":"已修复","remaining":["浏览器验证"]}<<<END_HANDOFF>>>2026-12-25T13:46:22Z ERROR codex_mcp::connection_manager: MCP tool call failed',
  ].join('\n')
  const { body, notices } = splitRunOutput(raw)
  expect(notices).toContain('Vercel MCP 鉴权失败')
  expect(formatRunReports(body)).toBe('检查已完成\n已修复\n\n**剩余事项**\n- 浏览器验证')
  expect(splitRunOutput(raw.split('检查已完成')[0]!).body).toBe('')
})

it('preserves actual task errors and quoted CLI samples', () => {
  const sample = 'ERROR: build failed\nWARNING: low coverage\n```\n2026-12-25T13:46:22Z ERROR rmcp::transport::worker: test\n```'
  expect(splitRunOutput(sample)).toEqual({ body: sample, notices: [] })
  const incomplete = '<<<HANDOFF>>>not json<<<END_HANDOFF>>>'
  expect(formatRunReports(incomplete)).toBe(incomplete)
})

it('shows questions and available choices without protocol JSON', () => {
  const raw = '<<<QUESTION>>>{"question":"选择格式","options":["JSON","XML"]}<<<END_QUESTION>>>'
  expect(formatRunReports(raw)).toBe('**提问**\n\n选择格式\n\n**选项**\n- JSON\n- XML')
})

it('turns project reports into readable issues and keeps memory targets out of the response', () => {
  const review = '<<<PROJECT_REVIEW>>>{"overview":"项目概览","bugs":[{"title":"未校验输入","priority":"high","body":"证据"}]}<<<END_PROJECT_REVIEW>>>'
  const memory = '<<<MEMORY_WRITE>>>{"target_file":"DECISIONS.md"}<<<END_MEMORY_WRITE>>>'
  const output = agentOutput('已完成。' + review + memory + memory + '下一步')
  expect(output.targets).toEqual(['DECISIONS.md'])
  expect(output.body).toBe('已完成。\n\n项目概览\n\n**审查发现 · 1 项**\n\n- **高** · 未校验输入\n\n下一步')
  expect(agentOutput(review.slice(0, 48)).body).not.toMatch(/<<<|overview/)
  expect(agentOutput('<<<MEMORY_WRITE>>>{"target').body).toBe('')
})

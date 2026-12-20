// Keep the original stream available in the log tab. Only move recognizable CLI
// diagnostics out of the rendered answer, including logs joined to a protocol block.
const diagnostic = /^\d{4}-\d\d-\d\dT[\d:.]+Z\s+(?:WARN|ERROR|INFO|DEBUG|TRACE)\s+(?:codex_|rmcp::|codex::)/
const approval = /^WARNING: This thread is configured to ask a human for approval\./
const advice = /^- To (?:review requests yourself|change the thread's saved reviewer|disable approval prompts)\b/
const reports = /<<<(HANDOFF|STEP_REPORT|QUESTION)>>>([\s\S]*?)<<<END_\1>>>/g

function reportText(raw: string, kind: string, body: string) {
  try {
    const data = JSON.parse(body)
    const summary = kind === 'QUESTION' ? data.question : data.summary
    if (typeof summary !== 'string' || !summary.trim()) return raw
    const lines = [kind === 'QUESTION' ? '**提问**\n\n' + summary : summary]
    for (const [label, values] of [
      ['选项', data.options], ['剩余事项', data.remaining ?? data.unfinished],
      ['变更说明', data.deviations], ['假设', data.assumptions],
    ]) {
      if (Array.isArray(values) && values.length && values.every(v => typeof v === 'string')) {
        lines.push('**' + label + '**\n' + values.map(v => '- ' + v).join('\n'))
      }
    }
    return lines.join('\n\n')
  } catch {
    return raw
  }
}

export function splitRunOutput(raw: string) {
  const output: string[] = []
  const notices = new Set<string>()
  let approvalBlock = false
  let fenced = false
  const lines = raw.replace(/(<<<END_[A-Z_]+>>>)(?=\d{4}-\d\d-\d\dT)/g, '$1\n').split(/\r?\n/)
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced
    if (!fenced && approval.test(line)) {
      approvalBlock = true
      notices.add('非交互模式会拒绝审批请求')
      continue
    }
    if (approvalBlock && advice.test(line)) continue
    if (line.trim()) approvalBlock = false
    if (!fenced && diagnostic.test(line)) {
      if (/\b(?:WARN|ERROR)\b/.test(line)) {
        if (/invalid_token|AuthRequired/.test(line)) {
          notices.add(/mcp\.vercel\.com/.test(line) ? 'Vercel MCP 鉴权失败' : 'MCP 鉴权失败')
        } else if (/MCP server unavailable|MCP tool call failed/.test(line)) {
          notices.add('部分 MCP 工具不可用')
        } else notices.add('运行时出现告警')
      }
      continue
    }
    output.push(line)
  }
  return { body: output.join('\n').trim(), notices: [...notices] }
}

export function formatRunReports(body: string) {
  return body.replace(reviewBlock, reviewText)
    .replace(/^[\s\S]*?<<<END_PROJECT_REVIEW>>>/i, '审查报告只保留了部分内容，请查看项目卡。\n\n')
    .replace(reports, reportText)
    .replace(/\n{3,}/g, '\n\n').trim()
}

// 结构化内容只在展示时转换。CLI 原文仍用于会话恢复和运行日志。
const reviewBlock = /(?:```(?:json)?[ \t]*\r?\n)?<<<PROJECT_REVIEW>>>([\s\S]*?)(?:<<<END_PROJECT_REVIEW>>>(?:[ \t]*\r?\n```)?|$)/gi
const memoryBlock = /(?:```(?:json)?[ \t]*\r?\n)?<<<MEMORY_WRITE>>>([\s\S]*?)(?:<<<END_MEMORY_WRITE>>>(?:[ \t]*\r?\n```)?|$)/gi

function reviewText(raw: string, body: string) {
  if (!raw.includes('<<<END_PROJECT_REVIEW>>>')) return '\n\n审查报告尚未完整接收。'
  try {
    const report = JSON.parse(body)
    if (!Array.isArray(report.bugs)) throw new Error()
    const issues = report.bugs.flatMap((issue: { title?: unknown; priority?: string }) => {
      if (typeof issue?.title !== 'string') return []
      const level = issue.priority === 'high' ? '高' : issue.priority === 'medium' ? '中' : issue.priority === 'low' ? '低' : ''
      return ['- ' + (level ? '**' + level + '** · ' : '') + issue.title]
    })
    const overview = typeof report.overview === 'string' ? report.overview.trim() : ''
    return '\n\n' + [overview, '**审查发现 · ' + issues.length + ' 项**', issues.join('\n')].filter(Boolean).join('\n\n') + '\n\n'
  } catch {
    return '\n\n审查报告格式异常，无法解析。\n\n'
  }
}

export function extractMemoryWrites(text: string) {
  const targets = new Set<string>()
  const body = text.replace(memoryBlock, (raw, payload: string) => {
    if (!raw.includes('<<<END_MEMORY_WRITE>>>')) return ''
    try {
      const data = JSON.parse(payload)
      const name = data.target_file ?? data.targetFile
      if (typeof name === 'string' && name.trim()) targets.add(name.trim())
    } catch { /* 无效指令不显示成功状态 */ }
    return '\n\n'
  })
  return { body: body.replace(/\n{3,}/g, '\n\n').trim(), targets: [...targets] }
}

export function agentOutput(text: string) {
  const { body, targets } = extractMemoryWrites(text)
  return { body: formatRunReports(body), targets }
}

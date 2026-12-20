import { stripVTControlCharacters } from 'node:util'

const hidden = '（已隐藏敏感内容）'
const secret = /(?:authorization|proxy-authorization|(?:set-)?cookie|(?:access|refresh|auth|session)?[_-]?token|pass(?:word|wd|phrase)|secret|credentials?|api[_-]?key|private[_-]?key|client[_-]?secret|database_url|_auth|_key)["']?\s*(?::|=|\s+\S)|\b(?:bearer|basic)\s+\S+|(?:\w+:\/\/)[^\s/]+@|-----BEGIN [^-]*PRIVATE KEY-----|\b(?:sk-[\w-]{12,}|gh[pousr]_\w{12,}|github_pat_\w+|AKIA[0-9A-Z]{16}|xox[baprs]-[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)/i
const privateSource = /(?:^|[\s/'"])(?:\.env(?:\.[\w.-]+)?|\.npmrc|\.netrc|\.pgpass|\.ssh|\.aws|\.kube|id_(?:rsa|ed25519)|credentials\.json|auth\.json)(?:$|[\s/'"])|(?:^|[\s;&|/])(?:printenv\b|(?:env|set|export -p)(?:$|\s*[;&|]))|\$\{?[\w]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|DATABASE_URL)\b|(?:process\.env|os\.environ)\b/i
const clean = (text: string) => stripVTControlCharacters(text).replaceAll('\r\n','\n')
  .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim()

/** Only preview explicit shell fields. Do not expose scripts, env dumps or raw CLI event JSON. */
export function commandPreview(raw: string, result: unknown) {
  const shell = clean(raw)
  const text = shell.match(/^(?:\/[\w./-]+\/)?(?:bash|zsh|sh|fish)\s+-(?:l?c|cl)\s+(['"])([\s\S]*)\1$/)?.[2] ?? shell
  if (!text) return {}
  const first = text.split('\n', 1)[0]!
  const sensitive = text.includes(hidden) || secret.test(text) || privateSource.test(text) ||
    /(?:^|\s)(?:curl|wget|mysql|mysqldump|sshpass|docker login|sudo -S)\b.*\s(?:-u|-p|-H|--user|--header)\S*\s*/i.test(text)
  const executable = first.match(/^((?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|typecheck|lint|dev)|[\w./-]+)(?=\s|$)/)?.[1]
  const command = sensitive ? (executable && !secret.test(executable) ? executable + ' ' : '') + hidden
    : first.slice(0, 512) + (text.length > 512 || text.includes('\n') ? ' …' : '')
  if (typeof result !== 'string' || !result.trim()) return { command }
  if (sensitive || /-----BEGIN [^-]*PRIVATE KEY-----/.test(result)) return { command, output: hidden }
  const output = clean(result)
  if (secret.test(output)) return { command, output: hidden }
  if (output.length <= 2400) return { command, output }
  return { command, output: output.slice(0, 800) + '\n… 已省略部分输出 …\n' + output.slice(-1500), truncated: true }
}

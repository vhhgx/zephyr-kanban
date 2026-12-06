import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { PromptProfile } from './settings-service.js'

export interface EnvironmentProfile {
  readonly platform: NodeJS.Platform
  readonly nodeVersion: string
  readonly eol: 'LF' | 'CRLF' | 'mixed'
  readonly packageManager: 'pnpm' | 'npm' | 'yarn' | 'bun' | null
  readonly scripts: readonly string[]
  readonly missingStandardScripts: readonly string[]
  readonly dependencies: ReadonlySet<string>
  readonly rootEntries: ReadonlySet<string>
}

const MAX_REPO_RULE_BYTES = 8 * 1024
const REPO_RULE_CANDIDATES = ['AGENTS.md', 'CLAUDE.md'] as const
const STANDARD_CHECK_SCRIPTS = ['typecheck', 'test', 'lint', 'build'] as const

/** 零 LLM 耗时本地环境探测：识别 OS、换行符、包管理器、真实 package.json 脚本、依赖与根特征文件。 */
export function probeProjectEnvironment(projectPath: string): EnvironmentProfile {
  const rootEntries = new Set<string>()
  if (existsSync(projectPath)) {
    try {
      for (const entry of readdirSync(projectPath)) rootEntries.add(entry)
    } catch { /* ignore unreadable dir */ }
  }

  let packageManager: EnvironmentProfile['packageManager'] = null
  if (rootEntries.has('pnpm-lock.yaml')) packageManager = 'pnpm'
  else if (rootEntries.has('bun.lockb') || rootEntries.has('bun.lock')) packageManager = 'bun'
  else if (rootEntries.has('yarn.lock')) packageManager = 'yarn'
  else if (rootEntries.has('package-lock.json')) packageManager = 'npm'

  const scripts: string[] = []
  const dependencies = new Set<string>()
  const pkgPath = join(projectPath, 'package.json')
  let eolSamplePath: string | null = existsSync(pkgPath) ? pkgPath : null

  if (existsSync(pkgPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, unknown>
        dependencies?: Record<string, unknown>
        devDependencies?: Record<string, unknown>
      }
      if (parsed.scripts && typeof parsed.scripts === 'object') {
        for (const key of Object.keys(parsed.scripts)) scripts.push(key)
      }
      for (const bag of [parsed.dependencies, parsed.devDependencies]) {
        if (!bag || typeof bag !== 'object') continue
        for (const dep of Object.keys(bag)) dependencies.add(dep.toLowerCase())
      }
    } catch { /* ignore invalid package.json */ }
  }

  if (eolSamplePath === null) {
    for (const candidate of ['README.md', 'tsconfig.json', 'pyproject.toml', 'go.mod', 'Cargo.toml']) {
      if (rootEntries.has(candidate)) {
        eolSamplePath = join(projectPath, candidate)
        break
      }
    }
  }

  const eol = detectEol(projectPath, eolSamplePath)
  const scriptSet = new Set(scripts)
  const missingStandardScripts = scripts.length > 0
    ? STANDARD_CHECK_SCRIPTS.filter(name => !scriptSet.has(name))
    : []

  return {
    platform: process.platform,
    nodeVersion: process.version,
    eol,
    packageManager,
    scripts,
    missingStandardScripts,
    dependencies,
    rootEntries,
  }
}

function detectEol(projectPath: string, samplePath: string | null): 'LF' | 'CRLF' | 'mixed' {
  const gitattributes = join(projectPath, '.gitattributes')
  if (existsSync(gitattributes)) {
    try {
      const text = readFileSync(gitattributes, 'utf8')
      if (/eol=lf/i.test(text)) return 'LF'
      if (/eol=crlf/i.test(text)) return 'CRLF'
    } catch { /* ignore */ }
  }
  if (samplePath !== null && existsSync(samplePath)) {
    try {
      const text = readFileSync(samplePath, 'utf8').slice(0, 4096)
      const crlf = (text.match(/\r\n/g) ?? []).length
      const lfOnly = (text.match(/(?<!\r)\n/g) ?? []).length
      if (crlf > 0 && lfOnly === 0) return 'CRLF'
      if (lfOnly > 0 && crlf === 0) return 'LF'
      if (crlf > 0 && lfOnly > 0) return 'mixed'
    } catch { /* ignore */ }
  }
  return 'LF'
}

/** 格式化为紧凑高密度的环境画像区块，注入每次 Agent 上下文，避免前几轮盲目试错。 */
export function formatEnvironmentPrompt(profile: EnvironmentProfile): string {
  const osLabel = profile.platform === 'win32'
    ? 'Windows (win32) · 默认 Shell 为 PowerShell（PowerShell 5.1 不支持 `&&`，请用 `;` 分隔命令；路径含 `[id]` 等方括号时使用字面路径或 `-LiteralPath`，避免被当作 glob 解析；后台起服务直接使用 PowerShell）'
    : profile.platform === 'darwin'
      ? 'macOS (darwin) · 默认 Shell 为 zsh/bash'
      : `Linux (${profile.platform}) · 默认 Shell 为 bash/sh`

  const lines = [
    '# 运行环境与默认约定（自动探测）',
    `- 操作系统与终端：${osLabel}`,
    `- Node.js：${profile.nodeVersion} · 仓库换行符（EOL）：**${profile.eol}**（编辑或替换文本时严格保持 ${profile.eol}，勿用错换行符导致匹配失败）`,
  ]
  if (profile.packageManager !== null) {
    lines.push(`- 包管理器：**${profile.packageManager}**`)
  }
  if (profile.scripts.length > 0) {
    lines.push(`- package.json 实际可用脚本：\`${profile.scripts.join('`, `')}\``)
  }
  if (profile.missingStandardScripts.length > 0) {
    lines.push(`- 未配置的常规脚本：\`${profile.missingStandardScripts.join('`, `')}\`（严禁为跑这些未配置脚本擅自安装新依赖或修改 package.json）`)
  }
  return lines.join('\n')
}

/** 自动读取项目根目录的 AGENTS.md / CLAUDE.md（大小写去重，总计 8KB 上限）。 */
export function readProjectRuleFiles(projectPath: string): readonly { readonly name: string; readonly content: string }[] {
  if (!existsSync(projectPath)) return []
  const seen = new Set<string>()
  const results: { readonly name: string; readonly content: string }[] = []
  let usedBytes = 0
  for (const name of REPO_RULE_CANDIDATES) {
    const filePath = join(projectPath, name)
    if (!existsSync(filePath)) continue
    try {
      const info = statSync(filePath)
      if (!info.isFile() || info.size === 0) continue
      const key = name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const raw = readFileSync(filePath, 'utf8').trim()
      if (raw === '') continue
      const remaining = MAX_REPO_RULE_BYTES - usedBytes
      if (remaining <= 0) break
      const content = Buffer.byteLength(raw, 'utf8') > remaining ? `${raw.slice(0, remaining)}\n\n…（已截断）` : raw
      usedBytes += Buffer.byteLength(content, 'utf8')
      results.push({ name, content })
    } catch { /* ignore unreadable rule file */ }
  }
  return results
}

/** 根据项目依赖与特征文件，自动匹配启用的技术栈习惯模板。 */
export function matchPromptProfiles(
  profiles: readonly PromptProfile[],
  projectPath: string,
  env: EnvironmentProfile,
): readonly PromptProfile[] {
  return profiles.filter(profile => {
    if (!profile.enabled || profile.content.trim() === '') return false
    const hasDeps = profile.matchDeps.length > 0
    const hasFiles = profile.matchFiles.length > 0
    // 未填任何匹配条件时视为通用生效
    if (!hasDeps && !hasFiles) return true
    const depHit = profile.matchDeps.some(dep => env.dependencies.has(dep.trim().toLowerCase()))
    const fileHit = profile.matchFiles.some(rel => {
      const cleaned = rel.trim().replace(/\\/g, '/').replace(/^\/+/, '')
      if (cleaned === '') return false
      return env.rootEntries.has(cleaned) || existsSync(join(projectPath, cleaned))
    })
    return depHit || fileHit
  })
}

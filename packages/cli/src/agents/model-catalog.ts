import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface AdapterModelOption {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly isDefault?: boolean
}

export interface AdapterModelsResult {
  readonly adapterType: string
  readonly source: 'cli' | 'config' | 'preset'
  readonly models: readonly AdapterModelOption[]
  readonly supportedEfforts: readonly string[]
  readonly error?: string
}

const SUPPORTED_EFFORTS: Readonly<Record<string, readonly string[]>> = {
  'command-code': ['low', 'medium', 'high'],
  claude: ['low', 'medium', 'high', 'max'],
  codex: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  agy: ['low', 'medium', 'high', 'xhigh', 'max'],
  codebuddy: [],
  'codebuddy-cn': [],
  qoder: [],
  'qoder-cn': [],
  kimi: [],
  opencode: [],
  harness: [],
}

const CLAUDE_PRESETS: readonly AdapterModelOption[] = [
  { id: 'sonnet', label: 'sonnet', description: 'Claude 最新 Sonnet 别名（速度与质量均衡）', isDefault: true },
  { id: 'opus', label: 'opus', description: 'Claude 最新 Opus 别名（深度推理与复杂架构）' },
  { id: 'haiku', label: 'haiku', description: 'Claude 最新 Haiku 别名（极速轻量）' },
  { id: 'claude-sonnet-4-6', label: 'claude-sonnet-4-6', description: 'Claude Sonnet 4.6' },
  { id: 'claude-opus-4-6', label: 'claude-opus-4-6', description: 'Claude Opus 4.6' },
  { id: 'claude-haiku-4-5', label: 'claude-haiku-4-5', description: 'Claude Haiku 4.5' },
]

const CODEX_PRESETS: readonly AdapterModelOption[] = [
  { id: 'gpt-5.4', label: 'gpt-5.4', description: 'OpenAI GPT-5.4 旗舰编码模型' },
  { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex', description: 'Codex 专精编码模型' },
  { id: 'gpt-5.1-codex', label: 'gpt-5.1-codex', description: 'Codex 5.1 编码模型' },
  { id: 'o3', label: 'o3', description: 'OpenAI o3 深度推理' },
  { id: 'o4-mini', label: 'o4-mini', description: 'OpenAI o4-mini 轻量推理' },
]

const KIMI_PRESETS: readonly AdapterModelOption[] = [
  { id: 'kimi-for-coding', label: 'kimi-for-coding', description: 'Kimi 编程专用模型' },
  { id: 'kimi-k2.5', label: 'kimi-k2.5', description: 'Kimi K2.5 多模态编码' },
  { id: 'kimi-k2-thinking', label: 'kimi-k2-thinking', description: 'Kimi K2 深度思考' },
]

function runCommand(command: string, args: readonly string[], timeoutMs = 8_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    execFile(
      command,
      [...args],
      {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        shell: process.platform === 'win32',
        env: { ...process.env, NO_COLOR: '1', PI_SKIP_VERSION_CHECK: '1' },
      },
      (error, stdout, stderr) => {
        resolve({
          ok: error === null,
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
        })
      },
    )
  })
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
}

function parseCommandCodeModels(output: string): AdapterModelOption[] {
  const models: AdapterModelOption[] = []
  const seen = new Set<string>()
  for (const rawLine of stripAnsi(output).split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('Available models')) continue
    // 形如：deepseek/deepseek-v4.1-flash   V4.1 hybrid-attention reasoning (default)
    const match = /^([a-z0-9._-]+\/[a-z0-9._:-]+)(?:\s{2,}(.+))?$/i.exec(line)
    if (match === null) continue
    const id = match[1]!
    if (seen.has(id)) continue
    seen.add(id)
    const description = match[2]?.trim()
    const isDefault = description !== undefined && /\(default\)/i.test(description)
    models.push({
      id,
      label: id,
      ...(description ? { description } : {}),
      ...(isDefault ? { isDefault: true } : {}),
    })
  }
  return models
}

function parsePiModels(output: string): AdapterModelOption[] {
  const models: AdapterModelOption[] = []
  const seen = new Set<string>()
  for (const rawLine of stripAnsi(output).split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || /^provider\s+model\b/i.test(line) || /^[-=]+$/.test(line)) continue
    const parts = line.split(/\s+/)
    if (parts.length < 2) continue
    const [provider, model, context, maxOut, thinking] = parts
    if (!provider || !model) continue
    const id = `${provider}/${model}`
    if (seen.has(id)) continue
    seen.add(id)
    const descParts = [
      context ? `上下文 ${context}` : '',
      maxOut ? `输出 ${maxOut}` : '',
      thinking === 'yes' ? '支持思考' : '',
    ].filter(Boolean)
    models.push({
      id,
      label: id,
      ...(descParts.length > 0 ? { description: descParts.join(' · ') } : {}),
    })
  }
  return models
}

function parseOpenCodeModels(output: string): AdapterModelOption[] {
  const models: AdapterModelOption[] = []
  const seen = new Set<string>()
  for (const rawLine of stripAnsi(output).split(/\r?\n/)) {
    const line = rawLine.trim()
    const match = /^([a-z0-9._-]+\/[a-z0-9._:-]+)(?:\s+(.+))?$/i.exec(line)
    if (match === null) continue
    const id = match[1]!
    if (seen.has(id)) continue
    seen.add(id)
    models.push({
      id,
      label: id,
      ...(match[2]?.trim() ? { description: match[2].trim() } : {}),
    })
  }
  return models
}

export function parseAgyModels(output: string): AdapterModelOption[] {
  const models: AdapterModelOption[] = []
  const seen = new Set<string>()
  for (const rawLine of stripAnsi(output).split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('Fetching ')) continue
    const tabIdx = line.indexOf('\t')
    if (tabIdx <= 0) continue
    const id = line.slice(0, tabIdx).trim()
    const label = line.slice(tabIdx + 1).trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    models.push({
      id,
      label: label || id,
      ...(label && label !== id ? { description: id } : {}),
    })
  }
  return models
}

function readTomlModels(filePath: string): AdapterModelOption[] {
  if (!existsSync(filePath)) return []
  try {
    const content = readFileSync(filePath, 'utf8')
    const found: AdapterModelOption[] = []
    const seen = new Set<string>()
    for (const pattern of [
      /^\s*default_model\s*=\s*["']([^"']+)["']/gm,
      /^\s*model\s*=\s*["']([^"']+)["']/gm,
      /^\[models\.([^\]]+)\]/gm,
    ]) {
      for (const match of content.matchAll(pattern)) {
        const id = match[1]?.trim().replace(/^["']|["']$/g, '') ?? ''
        if (id === '' || seen.has(id)) continue
        seen.add(id)
        found.push({ id, label: id, description: '来自本机配置文件', isDefault: found.length === 0 })
      }
    }
    return found
  } catch {
    return []
  }
}

function mergeUnique(primary: readonly AdapterModelOption[], fallback: readonly AdapterModelOption[]): AdapterModelOption[] {
  const seen = new Set<string>()
  const merged: AdapterModelOption[] = []
  for (const item of [...primary, ...fallback]) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    merged.push(item)
  }
  return merged
}

/**
 * 获取指定 CLI 适配器的可用模型清单与支持的思考强度档位。
 * 优先调用 CLI 原生列举命令（command-code / pi / opencode），其余读取本机配置 + 官方常用预设。
 */
export async function listAdapterModels(adapterType: string): Promise<AdapterModelsResult> {
  const supportedEfforts = SUPPORTED_EFFORTS[adapterType] ?? []

  if (adapterType === 'command-code') {
    const res = await runCommand('command-code', ['--list-models'])
    const models = parseCommandCodeModels(res.stdout)
    return {
      adapterType,
      source: 'cli',
      models,
      supportedEfforts,
      ...(!res.ok && models.length === 0 ? { error: res.stderr.trim() || '无法执行 command-code --list-models' } : {}),
    }
  }

  if (adapterType === 'pi') {
    const res = await runCommand('pi', ['--list-models'])
    const models = parsePiModels(res.stdout)
    return {
      adapterType,
      source: 'cli',
      models,
      supportedEfforts,
      ...(!res.ok && models.length === 0 ? { error: res.stderr.trim() || '无法执行 pi --list-models' } : {}),
    }
  }

  if (adapterType === 'opencode') {
    const res = await runCommand('opencode', ['models'])
    const models = parseOpenCodeModels(res.stdout)
    return {
      adapterType,
      source: 'cli',
      models,
      supportedEfforts,
      ...(!res.ok && models.length === 0 ? { error: res.stderr.trim() || '无法执行 opencode models' } : {}),
    }
  }

  if (adapterType === 'agy') {
    // agy models 需联网拉取账号可用模型清单，实测耗时可达 15~20s，放宽超时避免误判失败。
    const res = await runCommand('agy', ['models'], 25_000)
    const models = parseAgyModels(res.stdout)
    return {
      adapterType,
      source: 'cli',
      models,
      supportedEfforts,
      ...(!res.ok && models.length === 0 ? { error: res.stderr.trim() || '无法执行 agy models' } : {}),
    }
  }

  if (adapterType === 'claude') {
    return { adapterType, source: 'preset', models: CLAUDE_PRESETS, supportedEfforts }
  }

  if (adapterType === 'codex') {
    const fromConfig = readTomlModels(join(homedir(), '.codex', 'config.toml'))
    return {
      adapterType,
      source: fromConfig.length > 0 ? 'config' : 'preset',
      models: mergeUnique(fromConfig, CODEX_PRESETS),
      supportedEfforts,
    }
  }

  if (adapterType === 'kimi') {
    const fromConfig = readTomlModels(join(homedir(), '.kimi', 'config.toml'))
    return {
      adapterType,
      source: fromConfig.length > 0 ? 'config' : 'preset',
      models: mergeUnique(fromConfig, KIMI_PRESETS),
      supportedEfforts,
    }
  }

  return { adapterType, source: 'preset', models: [], supportedEfforts }
}

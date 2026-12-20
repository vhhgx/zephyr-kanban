import type { AgentContext, AgentTask } from '@zephyr-kanban/core'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { jsonSessionId, ProcessAgentAdapter } from './process-adapter.js'

// Codex exec refuses plain folders by default. Check the actual launch directory
// and its parents, including worktree .git files. Never treat an access error,
// malformed repository or failed Git command as evidence that it is a plain folder.
function plainDirectory(cwd: string): boolean {
  try {
    let dir = realpathSync(cwd)
    if (!statSync(dir).isDirectory()) return false
    while (true) {
      if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) return false
      const parent = dirname(dir)
      if (parent === dir) return true
      dir = parent
    }
  } catch { return false }
}

const ATTACHMENT_IMAGE_RE = /(?:[A-Za-z]:\\|\/)[^\r\n"'<>|*?]+?\.zephyr[\\/]+attachments[\\/]+[A-Za-z0-9._-]+\.(?:png|jpe?g|webp|gif)/gi

/** 从 prompt 中提取真实存在的项目图片附件路径，供 codex `-i` 原生多模态输入。 */
export function extractAttachmentImagePaths(prompt: string): readonly string[] {
  const found: string[] = []
  const seen = new Set<string>()
  for (const match of prompt.matchAll(ATTACHMENT_IMAGE_RE)) {
    const file = match[0]
    if (seen.has(file)) continue
    if (!existsSync(file)) continue
    seen.add(file)
    found.push(file)
    if (found.length >= 4) break
  }
  return found
}

/**
 * 探测当前环境能否运行 codex 的 bubblewrap 沙箱（用户命名空间 + uid map）。
 * 仅 Linux 使用 bwrap：部分 NAS/容器/加固内核会拒绝（Operation not permitted /
 * Permission denied），此时回退到 danger-full-access（不经 bwrap）。
 * 非 Linux 平台（Windows / macOS）不依赖 bwrap，直接保持 workspace-write。
 */
export function detectCodexSandbox(
  probe: typeof spawnSync = spawnSync,
  platform: NodeJS.Platform = process.platform,
): 'workspace-write' | 'danger-full-access' {
  if (platform !== 'linux') return 'workspace-write'
  try {
    const result = probe('bwrap', ['--unshare-user', '--uid', '0', '--ro-bind', '/', '/', 'true'], {
      timeout: 3_000,
      stdio: 'ignore',
      windowsHide: true,
    })
    return result.error === undefined && result.status === 0 ? 'workspace-write' : 'danger-full-access'
  } catch {
    return 'danger-full-access'
  }
}

export interface CodexAdapterOptions {
  readonly executable?: string
  readonly sandbox?: string
  readonly extraArgs?: readonly string[]
  /**
   * Ignore the host user's ~/.codex/config.toml (custom model providers,
   * MCP servers etc.). Off by default: background executions must honor the
   * user's configured provider/base_url. Enable only when config leakage
   * into workflow executions is a concern.
   */
  readonly ignoreUserConfig?: boolean
}

export class CodexAdapter extends ProcessAgentAdapter {
  readonly type = 'codex'
  readonly permissionModes = ['read-only', 'workspace-write', 'danger-full-access'] as const
  readonly silentModes = { review: 'read-only', write: 'workspace-write' } as const
  readonly defaultPermissionMode: string
  private readonly executable: string
  private readonly sandbox: string | undefined
  private readonly extraArgs: readonly string[]
  private readonly ignoreUserConfig: boolean

  constructor(options: CodexAdapterOptions = {}) {
    super()
    this.executable = options.executable ?? 'codex'
    this.sandbox = options.sandbox
    this.defaultPermissionMode = options.sandbox ?? 'workspace-write'
    this.extraArgs = options.extraArgs ?? []
    this.ignoreUserConfig = options.ignoreUserConfig ?? false
  }

  private repoArgs(task: AgentTask, cwd: string): string[] {
    if (this.extraArgs.includes('--skip-git-repo-check')) return []
    return task.boardAnalysis || plainDirectory(cwd) ? ['--skip-git-repo-check'] : []
  }

  protected runInvocation(task: AgentTask, context: AgentContext, cwd: string) {
    const stdinPrompt = this.usesStdinPrompt()
    const imageArgs = this.imageArgs(task, context)
    return {
      command: this.executable,
      args: [
        'exec', '--json', ...(this.ignoreUserConfig ? ['--ignore-user-config'] : []),
        ...this.permissionArgs(task),
        ...(task.boardAnalysis ? ['--ephemeral'] : []), ...this.repoArgs(task, cwd),
        ...(task.selfCheck === 'none' ? ['--disable', 'shell_tool'] : []),
        ...this.modelArgs(task), ...imageArgs, ...this.extraArgs, ...(stdinPrompt ? ['-'] : [context.prompt]),
      ],
      ...(stdinPrompt ? { stdin: context.prompt } : {}),
    }
  }

  protected resumeInvocation(sessionId: string, task: AgentTask, context: AgentContext, cwd: string) {
    const stdinPrompt = this.usesStdinPrompt()
    const imageArgs = this.imageArgs(task, context)
    return {
      command: this.executable,
      args: [
        'exec', ...(this.ignoreUserConfig ? ['--ignore-user-config'] : []), ...this.permissionArgs(task),
        ...this.repoArgs(task, cwd), ...(task.selfCheck === 'none' ? ['--disable', 'shell_tool'] : []),
        ...this.modelArgs(task), ...this.extraArgs, 'resume', '--json', ...imageArgs, sessionId, ...(stdinPrompt ? ['-'] : [context.prompt]),
      ],
      ...(stdinPrompt ? { stdin: context.prompt } : {}),
    }
  }

  private imageArgs(task: AgentTask, context: AgentContext): string[] {
    if (task.boardAnalysis) return []
    return (task.imagePaths ?? extractAttachmentImagePaths(context.prompt)).flatMap(file => ['-i', file])
  }

  protected parseSessionId(line: string): string | null {
    return jsonSessionId(line)
  }

  /**
   * prompt 是否走 stdin（`-` 占位）：只有真实 codex 可执行体才这么传。
   * 判据取路径末段而不是硬编码 `/`——Windows 的可执行体是 `C:\...\codex.cmd`（npm shim）
   * 或 `codex.exe`（原生），`endsWith('/codex')` 永远判不中，prompt 会退回 argv。
   */
  private usesStdinPrompt(): boolean {
    if (this.executable === 'codex') return true
    return basename(this.executable).replace(/\.(?:cmd|bat|exe|com)$/i, '') === 'codex'
  }

  private permissionArgs(task: AgentTask): readonly string[] {
    const sandbox = task.permissionMode ?? this.sandbox
    return sandbox === undefined ? [] : ['--sandbox', sandbox]
  }

  private modelArgs(task: AgentTask): readonly string[] {
    return [
      ...(task.model ? ['--model', task.model] : []),
      ...(task.thinkingEffort ? ['-c', `model_reasoning_effort="${task.thinkingEffort}"`] : []),
    ]
  }
}

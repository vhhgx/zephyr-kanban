import { existsSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { runGit } from './runner.js'
import { parseStatus, statusArgs } from './snapshot.js'

const quietPeriod = 12_000

/** Only file metadata for a quiet, writable project turn. Another process can also edit these files. */
export async function latestWorkspaceFile(root: string, since: number, signal: AbortSignal): Promise<string | undefined> {
  const status = await runGit(root, statusArgs, { limit: 256 * 1024, signal })
  if (status.truncated || signal.aborted) return
  const { files } = parseStatus(status.out)
  if (files.length > 512) return
  let latest: string | undefined
  let modifiedAt = since
  for (let i = 0; i < files.length && !signal.aborted; i += 16) {
    await Promise.all(files.slice(i, i + 16).map(async ({ path }) => {
      if (isAbsolute(path) || path.length > 240 || /(^|[\\/])(\.|node_modules[\\/]|dist[\\/]|coverage[\\/])|[\x00-\x1f]/.test(path)) return
      const stat = await lstat(join(root, path)).catch(() => null)
      if (!stat?.isFile() || stat.mtimeMs <= modifiedAt || stat.mtimeMs > Date.now()) return
      latest = path
      modifiedAt = stat.mtimeMs
    }))
  }
  return latest
}

export function observeSessionChanges(root: string, lastUpdate: () => number, notify: (file: string) => void, signal: AbortSignal): void {
  if (!existsSync(join(root, '.git'))) return
  // Never overlap probes or keep them alive beyond the turn. A slow or unavailable
  // repository must not delay the agent or surface a failure in the conversation.
  const check = async () => {
    if (signal.aborted) return
    const since = lastUpdate()
    if (Date.now() - since >= quietPeriod) {
      const probe = AbortSignal.any([signal, AbortSignal.timeout(3000)])
      const path = await latestWorkspaceFile(root, since, probe).catch(() => undefined)
      if (!probe.aborted && path && lastUpdate() === since) notify(path)
    }
    if (!signal.aborted) timer = setTimeout(check, quietPeriod).unref()
  }
  let timer = setTimeout(check, quietPeriod).unref()
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
}

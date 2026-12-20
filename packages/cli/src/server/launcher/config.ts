import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { DomainError, installArgs, invariant, type LaunchService, type LaunchConfig } from '@zephyr-kanban/core'

function inside(root: string, target: string) {
  const rel = relative(root, target)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

export function launchDirectory(root: string, directory: string) {
  invariant(typeof directory === 'string' && directory.length <= 500 && !/[\0\r\n]/.test(directory) &&
    !isAbsolute(directory) && !directory.split(/[\\/]/).some(segment => ['..', '.git'].includes(segment)),
    'validation', '工作目录必须在已登记仓库内')
  try {
    const base = realpathSync(root)
    const cwd = realpathSync(join(base, directory))
    invariant(inside(base, cwd) && statSync(cwd).isDirectory() && !relative(base, cwd).split(sep).includes('.git'),
      'validation', '工作目录超出项目范围')
    // A linked checkout inside another repository must have its own launcher
    // identity, logs and cleanup protection, even when reached through a symlink.
    for (let dir = cwd; dir !== base; dir = dirname(dir)) {
      const dot = join(dir, '.git')
      invariant(dir !== join(base, '.zephyr', 'worktrees') && !(existsSync(dot) && statSync(dot).isFile()),
        'validation', '工作目录位于其他工作树，请先切换运行版本')
    }
    return cwd
  } catch (error) {
    if (error instanceof DomainError) throw error
    throw new DomainError('validation', '工作目录不存在或无法访问')
  }
}

function manifest(dir: string) {
  const path = join(dir, 'package.json')
  const scripts = new Map<string, string>()
  let manager = ''
  let dsh = false
  try {
    if (inside(dir, realpathSync(path)) && statSync(path).size <= 1024 * 1024) {
      const pkg = JSON.parse(readFileSync(path, 'utf8'))
      dsh = !!(pkg?.dsh?.client || pkg?.dsh?.bundle)
      manager = /^(npm|pnpm|yarn|bun)@/.exec(pkg?.packageManager)?.[1] ?? ''
      for (const [key, val] of Object.entries(pkg?.scripts ?? {})) {
        if (typeof val === 'string' && /^[\w][\w:.-]*$/.test(key)) scripts.set(key, val)
      }
    }
  } catch { /* Non-Node projects can still have custom commands. */ }
  if (!manager) manager = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'],
    ['package-lock.json', 'npm']].find(([name]) => existsSync(join(dir, name!)))?.[1] ?? ''
  return { scripts, manager, dsh }
}

/** Only offer an explicit, lockfile-based install in a new checkout. Never
 * copy the main node_modules, .env or accept an install command from the UI. */
export function missingInstallSteps(path: string, services: LaunchService[], retry = false) {
  const directories = new Set<string>()
  const tasks: NonNullable<LaunchConfig['install']> = []
  for (const service of services) {
    if (!/^(npm|pnpm|yarn|bun|vite)\b/.test(service.command)) continue
    const parts = relative(realpathSync(path), launchDirectory(path, service.directory)).split(sep).filter(Boolean)
    while (true) {
      const directory = parts.join('/') || '.'
      const cwd = launchDirectory(path, directory)
      const lock = [['pnpm-lock.yaml','pnpm'], ['npm-shrinkwrap.json','npm'], ['package-lock.json','npm'],
        ['yarn.lock','yarn'], ['bun.lock','bun'], ['bun.lockb','bun']].find(([file]) => existsSync(join(cwd, file!)))
      if (lock && existsSync(join(cwd, 'package.json'))) {
        if (directories.has(cwd) || (!retry && existsSync(join(cwd,'node_modules')))) break
        for (const file of [lock[0]!, 'package.json']) {
          invariant(inside(cwd,realpathSync(join(cwd,file))), 'validation', '安装清单指向目录外，请在终端检查依赖')
        }
        const manager = lock[1]!
        const args = installArgs(manager, 'cached', existsSync(join(cwd,'pnpm-workspace.yaml')))
        directories.add(cwd)
        tasks.push({ directory, command:[manager, ...args].join(' ') })
        break
      }
      if (!parts.pop()) break
    }
  }
  return tasks
}

// Resolve only a single executable and its arguments. Never interpolate form input into a shell.
export function launchArgs(command: string): string[] {
  invariant(typeof command === 'string' && command.trim() && command.length <= 1000 && !/[\0\r\n]/.test(command),
    'validation', '请填写单行启动命令')
  const args: string[] = []
  let quote = '', part = '', pending = false
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = ''
      else part += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      pending = true
    } else if (/\s/.test(ch)) {
      if (pending) args.push(part)
      pending = false
      part = ''
    } else {
      invariant(!/[;&|<>]/.test(ch), 'validation', '每个服务只填一条命令，复合命令请放在项目脚本中')
      part += ch
      pending = true
    }
  }
  if (pending) args.push(part)
  invariant(!quote && args[0] && !args[0].startsWith('-'), 'validation', '命令或引号不完整')
  invariant(!/(?:password|passwd|secret|token|api[-_]?key)\s*(?:=|\s)\S+/i.test(command), 'validation', '启动命令不能包含口令，请在项目本地配置环境变量')
  return args
}

const viteCommand = (script: string) => /^(?:cross-env\s+)?(?:\w+=\S+\s+)*(?:(?:pnpm exec|npx|yarn exec|bunx)\s+)?(?:[\w./-]+\/)?vite(?!\s+(?:build|optimize)\b)(?:\s|$)/.test(script.trim()) && !/[;&|]/.test(script)
export function detectsVite(cwd: string, args: string[]) {
  if (viteCommand(args.join(' '))) return true
  if (!['npm','pnpm','yarn','bun'].includes(args[0]!)) return false
  const name = args[1] === 'run' ? args[2] : args[1]
  return !!name && viteCommand(manifest(cwd).scripts.get(name) ?? '')
}

export function buildCommand(command: string) {
  return /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|build:watch|watch)(?:\s|$)/.test(command.trim())
}

export function launchConfig(root: string, saved: string | null): LaunchConfig {
  const suggestions: LaunchService[] = []
  const services: LaunchService[] = []
  const base = launchDirectory(root, '.')
  const top = manifest(base)
  const vite: LaunchService[] = []
  const dirs = new Set(['.', 'apps/web', 'web', 'frontend', 'packages/web', 'client', 'apps/client', 'apps/server', 'apps/api', 'server', 'backend', 'ui'])
  for (const folder of ['apps','packages']) {
    if (!existsSync(join(base, folder))) continue
    try {
      const items = readdirSync(launchDirectory(base, folder), { withFileTypes: true })
      for (const item of items.filter(x => x.isDirectory() && /^[\w-]+$/.test(x.name)).slice(0, 48)) {
        if (item.name !== 'node_modules') dirs.add(folder + '/' + item.name)
      }
    } catch { /* An unreadable package folder must not prevent a custom command. */ }
  }
  for (const dir of dirs) {
    if (!existsSync(join(base, dir, 'package.json'))) continue
    let cwd: string
    try { cwd = launchDirectory(base, dir) } catch { continue }
    const { scripts, manager } = dir === '.' ? top : manifest(cwd)
    for (const script of ['dev', 'dev:web', 'dev:server', 'dev:api', 'dev:backend', 'dev:all', 'serve', 'start', 'preview', 'watch', 'build:watch']) {
      if (!scripts.has(script)) continue
      const isVite = viteCommand(scripts.get(script)!)
      const isServer = /server|api|backend/.test(script + dir)
      const entry: LaunchService = {
        id: 'script-' + createHash('sha256').update(dir + ':' + script).digest('hex').slice(0, 16),
        name: isVite ? '前端' : isServer ? '后端' : /watch/.test(script) ? '监听构建' : dir === '.' ? '开发服务' : dir.split('/').pop()!,
        directory: dir, command: (manager || top.manager || 'npm') + ' run ' + script, portMode: 'auto', port: null,
      }
      suggestions.push(entry)
      if (isVite && script !== 'preview') vite.push(entry)
    }
  }
  const primary = suggestions.find(s => s.directory === '.' && / run (dev|serve|start)$/.test(s.command))
  const server = suggestions.find(s => s.directory === '.' && / run dev:(server|api|backend)$/.test(s.command))
  // Split common monorepo wrappers so Vite gets its own --port without passing it to the API.
  const turbo = /^(?:pnpm )?turbo (?:run )?dev$/.test(top.scripts.get('dev')?.trim() ?? '')
  const apps = suggestions.filter(s => s.directory.startsWith('apps/') && s.command.endsWith(' run dev'))
  if (turbo && apps.some(s => vite.includes(s)) && apps.length <= 8) {
    services.push(...apps.map(app => ({ ...app, name: app.directory.slice(5) })))
  } else if (vite[0] && server && (!vite.includes(primary!) || top.scripts.has('dev:all'))) services.push(vite[0], server)
  else if (primary || vite[0] || suggestions[0]) services.push((primary ?? vite[0] ?? suggestions[0])!)
  const selected = saved ? JSON.parse(saved) as LaunchService[] : services
  const onlyWatch = selected.length && selected.every(s => buildCommand(s.command))
  const hint = top.dsh ? '这是 DSH Web 插件。监听构建只更新插件文件，网页由宿主提供。'
    : onlyWatch ? '当前命令只负责构建。请在启动配置中添加项目的运行命令。' : ''
  return { suggestions, services: selected, custom: !!saved, ...(onlyWatch ? { buildOnly:true } : {}),
    ...(hint ? { hint } : {}), ...(top.dsh ? { host:'dsh-web' as const } : {}) }
}

export function validateServices(root: string, services: unknown): LaunchService[] {
  invariant(Array.isArray(services) && services.length > 0 && services.length <= 8, 'validation', '每个仓库可配置 1 到 8 个服务')
  const ids = new Set<string>()
  return services.map(service => {
    invariant(service && typeof service.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(service.id) && !ids.has(service.id) &&
      typeof service.name === 'string' && service.name.trim() && service.name.length <= 60 &&
      ['auto', 'project', 'vite', 'env'].includes(service.portMode) &&
      (service.port === null || (Number.isInteger(service.port) && service.port >= 1024 && service.port <= 65535)),
      'validation', '请检查服务名称、端口和启动方式')
    ids.add(service.id)
    launchDirectory(root, service.directory)
    launchArgs(service.command)
    return { id: service.id, name: service.name.trim(), directory: service.directory || '.', command: service.command.trim(),
      portMode: service.portMode, port: service.port }
  })
}

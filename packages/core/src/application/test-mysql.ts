import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const docker = async (args: string[], env: NodeJS.ProcessEnv = {}) => {
  const result = await execute('docker', args, {
    timeout: 20_000, maxBuffer: 64 * 1024, windowsHide: true, env: { ...process.env, ...env },
  })
  return result.stdout.trim()
}
type Docker = typeof docker

/** 仅由用户在验收设置显式选用。无需项目提供镜像名、挂载目录、连接地址或已有数据库账号。 */
export async function withTestMysql<T>(
  signal: AbortSignal,
  run: (url: string) => Promise<T>,
  cli: Docker = docker,
): Promise<T> {
  signal.throwIfAborted()
  const endpoint = process.env.DOCKER_HOST || await cli(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).catch(() => '')
  if (!/^(unix:\/\/\/|npipe:\/\/)/.test(endpoint)) {
    throw new Error('临时 MySQL 8 需要本机 Docker，请检查 Docker 是否运行及当前用户的权限。')
  }
  const local = ['--host', endpoint]
  const name = 'zephyr-test-' + randomUUID()
  const password = randomBytes(24).toString('hex')
  const db = 'zephyr_test'
  const user = 'zephyr_check'
  let container: string
  try {
    container = await cli([...local, 'run', '--pull=never', '--rm', '--detach', '--name', name,
      '--memory=680m', '--cpus=2', '--tmpfs', '/var/lib/mysql:rw,size=430m', '--publish', '127.0.0.1::3306',
      '--env', 'MYSQL_ROOT_PASSWORD', '--env', 'MYSQL_PASSWORD', '--env', 'MYSQL_USER=' + user, '--env', 'MYSQL_DATABASE=' + db,
      'mysql:8.0', '--performance-schema=OFF', '--innodb-buffer-pool-size=64M', '--max-connections=80', '--skip-log-bin',
    ], { MYSQL_ROOT_PASSWORD: randomBytes(32).toString('hex'), MYSQL_PASSWORD: password })
    if (!/^[a-f0-9]{64}$/.test(container)) throw new Error()
  } catch {
    // docker run 超时时容器可能刚启动。只按本次生成的随机名称清理。
    await cli([...local, 'rm', '--force', name]).catch(() => {})
    throw new Error('临时 MySQL 8 启动失败。请确认本机 Docker 可用、有 mysql:8.0 镜像和足够的内存。')
  }
  try {
    signal.throwIfAborted()
    const address = await cli([...local, 'port', container, '3306/tcp']).catch(() => '')
    if (!/^127\.0\.0\.1:\d{1,5}$/.test(address)) throw new Error('临时 MySQL 8 未绑定到本机回环端口。')
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      // TCP 连接就绪且临时用户能查询测试库，才允许执行准备脚本或测试。
      const ready = await cli([...local, 'exec', '--env', 'MYSQL_PWD', container, 'mysql',
        '--protocol=tcp', '--host=127.0.0.1', '--connect-timeout=2', '--user=' + user, '--skip-column-names', db, '-e', 'SELECT 1',
      ], { MYSQL_PWD: password }).catch(() => '')
      if (ready === '1') {
        signal.throwIfAborted()
        return await run('mysql://' + user + ':' + password + '@' + address + '/' + db)
      }
      await delay(850, undefined, { signal })
    }
    throw new Error('临时 MySQL 8 在 90 秒内未就绪，请检查本机 Docker 资源。')
  } finally {
    // 清理不依赖被取消的信号。绝不操作用户原有的数据库或容器。
    try { await cli([...local, 'rm', '--force', container]) }
    catch (cause) {
      if (!/No such container/i.test(String(cause))) throw new Error('临时 MySQL 8 清理失败，请检查容器 ' + name)
    }
  }
}

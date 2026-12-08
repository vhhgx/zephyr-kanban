#!/usr/bin/env node

import { Command } from 'commander'
import { setup } from './commands/setup.js'
import { startWeb } from './commands/web.js'
import {
  compactKnowledge,
  exportSnapshot,
  issueToken,
  listTokens,
  migrate,
  revokeToken,
  rotateToken,
} from './commands/admin.js'

const program = new Command()

program
  .name('zephyr-kanban')
  .description('Local-first AI development workflow board')
  .version('0.1.0')

program.command('setup')
  .description('Initialize the zephyr-kanban data store')
  .option('--database <path>', 'Use a specific SQLite database')
  .action((options: { database?: string }) => {
    const result = setup(options)
    process.stdout.write(`zephyr-kanban initialized at ${result.database}\n`)
    if (result.setupToken !== null) {
      process.stdout.write(`One-time setup token: ${result.setupToken}\n`)
    } else {
      process.stdout.write('Authentication is already configured.\n')
    }
  })

program.command('web')
  .description('Start the zephyr-kanban web service')
  .option('--host <host>', 'Address to bind', '127.0.0.1')
  .option('--port <port>', 'Port to bind', '4178')
  .option('--database <path>', 'Use a specific SQLite database')
  .option('--adapter <adapter>', 'Default Agent adapter (codex, claude, pi, opencode, command-code, kimi, agy, codebuddy, codebuddy-cn, qoder or qoder-cn)', 'codex')
  .option('--claude-permission-mode <mode>', 'Claude Code permission mode')
  .option('--codex-sandbox <mode>', 'Codex sandbox mode')
  .option('--codex-ignore-user-config', 'Ignore ~/.codex/config.toml (providers, MCP) in executions')
  .action(async (options: {
    host: string
    port: string
    database?: string
    adapter: string
    claudePermissionMode?: string
    codexSandbox?: string
    codexIgnoreUserConfig?: boolean
  }) => {
    await startWeb(options)
  })

program.command('migrate')
  .description('Apply database migrations')
  .option('--database <path>', 'Use a specific SQLite database')
  .action((options: { database?: string }) => {
    process.stdout.write(`Migrations applied at ${migrate(options.database)}\n`)
  })

const token = program.command('token').description('Manage access tokens')

token.command('create')
  .requiredOption('--label <label>', 'Human-readable token label')
  .option('--scopes <scopes>', 'Comma-separated scopes', 'read,approve,write,terminal')
  .option('--database <path>', 'Use a specific SQLite database')
  .action((options: { label: string; scopes: string; database?: string }) => {
    process.stdout.write(`${JSON.stringify(issueToken(options), null, 2)}\n`)
  })

token.command('list')
  .option('--database <path>', 'Use a specific SQLite database')
  .action((options: { database?: string }) => {
    process.stdout.write(`${JSON.stringify(listTokens(options.database), null, 2)}\n`)
  })

token.command('revoke')
  .argument('<token-id>')
  .option('--database <path>', 'Use a specific SQLite database')
  .action((tokenId: string, options: { database?: string }) => {
    revokeToken(tokenId, options.database)
    process.stdout.write(`Token revoked: ${tokenId}\n`)
  })

token.command('rotate')
  .argument('<token-id>')
  .option('--database <path>', 'Use a specific SQLite database')
  .action((tokenId: string, options: { database?: string }) => {
    process.stdout.write(`${JSON.stringify(rotateToken(tokenId, options.database), null, 2)}\n`)
  })

program.command('knowledge-compact')
  .requiredOption('--project <id>', 'Project id')
  .option('--database <path>', 'Use a specific SQLite database')
  .action((options: { project: string; database?: string }) => {
    compactKnowledge(options.project, options.database)
    process.stdout.write(`Knowledge compacted for ${options.project}\n`)
  })

program.command('export')
  .requiredOption('--output <path>', 'Snapshot output path')
  .option('--database <path>', 'Use a specific SQLite database')
  .action((options: { output: string; database?: string }) => {
    process.stdout.write(`Snapshot written to ${exportSnapshot(options.output, options.database)}\n`)
  })

await program.parseAsync(process.argv)

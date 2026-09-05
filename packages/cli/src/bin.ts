#!/usr/bin/env node

import { Command } from 'commander'
import { setup } from './commands/setup.js'
import { startWeb } from './commands/web.js'

const program = new Command()

program
  .name('zephyr-kanban')
  .description('Local-first AI development workflow board')
  .version('0.1.0')

program.command('setup')
  .description('Initialize the zephyr-kanban data store')
  .option('--database <path>', 'Use a specific SQLite database')
  .action((options: { database?: string }) => {
    const filename = setup(options)
    process.stdout.write(`zephyr-kanban initialized at ${filename}\n`)
  })

program.command('web')
  .description('Start the zephyr-kanban web service')
  .option('--host <host>', 'Address to bind', '127.0.0.1')
  .option('--port <port>', 'Port to bind', '4178')
  .option('--database <path>', 'Use a specific SQLite database')
  .action(async (options: { host: string; port: string; database?: string }) => {
    await startWeb(options)
  })

await program.parseAsync(process.argv)

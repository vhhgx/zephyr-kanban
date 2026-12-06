# zephyr-kanban Project Overview

Local-first multi-project AI coding workflow console bundling a CLI, local HTTP/WS server, and Vue 3 Web/PWA workbench in a single npm package (`zephyr-kanban`).

## Workspace Packages
- `packages/core`: Domain state machine, SQLite ledger (`better-sqlite3`), orchestration run-group coordinator, code pre-slicer, knowledge base, and document review services.
- `packages/cli`: Fastify HTTP/WS server, node-pty terminal host, 7 built-in headless CLI adapters (Claude Code, Codex, Command Code, Kimi Code, OpenCode, Pi, Harness), and `zephyr-kanban` binary.
- `packages/web`: Vue 3 + Pinia + Ark UI + Vite frontend workbench.
- `packages/harness-plugin`: DeepSeek Harness bridge plugin.
- `packages/mobile`: Capacitor mobile wrapper.

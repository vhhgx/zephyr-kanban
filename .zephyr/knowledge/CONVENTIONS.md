# zephyr-kanban Engineering Conventions

- **Package manager**: `pnpm` workspace (Node.js `>= 22.19.0`). Always run `pnpm check` before merging.
- **Data source of truth**: SQLite is authoritative for board/card/run state; `.zephyr/knowledge/` holds Git-trackable long-term project memory.
- **Orchestration policy**: Multi-agent orchestration is enabled by default; code-write workers execute serially, read-only/doc workers may run concurrently; final synthesis produces human-advisory verdicts only (no automatic rework loops).
- **Security**: Default bind is `127.0.0.1`; non-loopback exposure requires token authentication and reverse-proxy HTTPS.
- **License**: Apache-2.0 across workspace packages.

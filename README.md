# zephyr-kanban

Local-first multi-project workflow control for AI-assisted software development.

## Development

Requires Node.js 22.19 or newer and pnpm.

```sh
pnpm install
pnpm check
pnpm --filter zephyr-kanban dev -- setup
pnpm --filter zephyr-kanban dev -- web
```

The first runnable slice binds to `127.0.0.1` by default and stores its SQLite database in the platform user data directory. Override it with `ZEPHYR_KANBAN_DATA_DIR` for isolated development.

Project documentation is indexed through `docs/README.md`.

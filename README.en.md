# zephyr-kanban

<p align="center">
  <strong>Local-first multi-project AI development workflow board</strong><br />
  Orchestrate Claude Code, Codex, Command Code, Kimi Code, OpenCode, and Pi in one unified Kanban pipeline.
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README.en.md">English</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/api.md">HTTP / WS API</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="LICENSE">Apache-2.0</a>
</p>

---

> A single npm package bundling the **CLI, local daemon server, and full Web / PWA workspace**. SQLite is the source of truth for board state, while `.zephyr/knowledge/` inside each repository acts as Git-trackable long-term project memory.

![zephyr-kanban Board Overview](docs/assets/board-overview.png)

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/orchestration-run-group.png" alt="Multi-Agent Orchestration Run Group" />
      <br />
      <sub><strong>Orchestration Run Group</strong> · Horizontal stepper, interleaved Thinking → Output timeline, live token &amp; speed metrics</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/diff-drawer.png" alt="Built-in Git Diff Drawer" />
      <br />
      <sub><strong>Built-in Git Diff Drawer</strong> · Split/unified code review with current-run vs. full-workspace scope</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/knowledge-panel.png" alt="Project Knowledge Base" />
      <br />
      <sub><strong>Project Knowledge Base (.zephyr/knowledge/)</strong> · Visual injection pipeline, per-file toggles &amp; live preview</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/doc-review.png" alt="Document Review & Approval Workflow" />
      <br />
      <sub><strong>Document &amp; Knowledge Review</strong> · Clean Markdown reader with inline annotations and approval actions</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/adapters-settings.png" alt="Unified CLI Agent Adapters & Model Settings" />
      <br />
      <sub><strong>Unified CLI Adapters</strong> · Auto-detected local CLIs, live model discovery, and per-CLI thinking effort</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/floating-tools.png" alt="Server-hosted Floating PTY Terminal" />
      <br />
      <sub><strong>Floating PTY Terminal</strong> · Server-hosted sessions that survive page reloads, with tiling &amp; dock minimize</sub>
    </td>
  </tr>
</table>

## Key Features

- **End-to-End Engineering Board**: `Project → Backlog → Review → Ready → Dev → Test → Release → Done`, with multi-project global view, independent per-column scrolling, and version batching.
- **7 Built-in CLI Agent Adapters**: Supports **Claude Code, Codex, Command Code, Kimi Code, OpenCode, Pi, and DeepSeek Harness**, with dynamic model discovery, per-CLI default model & thinking effort settings, and human-readable permission modes.
- **Multi-Agent Orchestration & Speedups**:
  - Master planning → safe DAG execution (concurrent read-only/doc workers, serialized code-write workers) → structured human-advisory synthesis verdict (no blind auto-rework loops).
  - Horizontal stepper UI with interleaved **Thinking → Output** timeline, live token throughput (`tok/s`), and one-click changed-file Diff jump.
  - **Zero-token Code Pre-Slicer & Large-File Symbol Map**: Extracts referenced code snippets and symbol/route line numbers locally before launching the CLI; single-file bug cards take a fast path that bypasses master cold starts.
- **4-Layer Automatic Context Injection**: Global system prompt + tech-stack matched prompt profiles + repository `AGENTS.md / CLAUDE.md` auto-loading + zero-LLM environment profiling (OS, shell, EOL, real `package.json` scripts).
- **Integrated Developer Workbench**:
  - Resizable right-side **Git Diff Drawer** (split/unified modes, current-run vs full-workspace scope).
  - **Git Worktree Isolation** per task, feature, or document with one-click merge back.
  - **Project Knowledge Base** (`.zephyr/knowledge/`) with live injection preview and **Document Review** (read-only browsing by default, opt-in review with inline annotations).
  - Server-hosted floating **PTY Terminals** & **Agent Consoles** that survive page reloads.

## Quick Start

Requires **Node.js `>= 22.19.0`**, **Git**, and at least one locally installed CLI agent.

```bash
# Install globally from npm
npm i -g zephyr-kanban
zephyr-kanban setup
zephyr-kanban web
```

Or run from source:

```bash
git clone https://github.com/vhhgx/zephyr-kanban.git
cd zephyr-kanban
pnpm install
pnpm check
pnpm dev
```

Open `http://127.0.0.1:4178` in your browser. Loopback access requires no login; non-loopback access requires Argon2id password login (HttpOnly cookie + CSRF) or a scoped Bearer token. See [SECURITY.md](SECURITY.md) for deployment guidelines.

## License

- Source code is licensed under the **[Apache License 2.0](LICENSE)**.
- Bundled fonts: [D-DIN](https://github.com/amcchord/datto-d-din) (Copyright © 2017 Datto Inc., SIL OFL-1.1, see `packages/web/public/fonts/din/OFL-1.1.txt`), [Alibaba PuHuiTi 3.0](https://www.alibabafonts.com/#/font) (free for commercial use, see `packages/web/public/fonts/puhuiti/LICENSE.txt`), and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) (SIL OFL-1.1).
- Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) (including a guide on adding new CLI adapters).

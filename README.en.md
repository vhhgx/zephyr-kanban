# zephyr-kanban

<p align="center">
  <strong>Local-first multi-project task &amp; delivery board powered by your CLI Agents</strong><br />
  Manage requirements, doc reviews, tasks, Git worktrees, and version releases across multiple local repositories in one Kanban pipeline — executed by Claude Code, Codex, Command Code, Kimi Code, OpenCode, Pi, and Antigravity.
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

<p align="center">
  <img src="docs/assets/mobile-web.png" alt="Mobile Responsive Web / PWA: Kanban Board, Document Review, and AI Assistant" />
  <br />
  <sub><strong>Mobile Web / PWA</strong> · Works directly in mobile browsers or installed as a PWA, with touch-friendly board, document annotations, AI Assistant &amp; terminal</sub>
</p>

## Key Features

- **Multi-Project Task & Delivery Board**: Manage several projects on a shared board. Each project can contain multiple repositories and modules. Hover over a project to inspect progress and branches, or use the context menu to open project settings. Global chat creates unassigned cards until a project is selected. Cards preserve IDs, priorities, labels, due dates, acceptance criteria, discussion threads, and execution history across `Project → Backlog → Review → Ready → Dev → Test → Release → Done`, with **Version Containers** for batch releases.
- **Compact cards and work mode** let you switch density, import a work document, review a plan, create linked Todos, check deliverables, and record a retrospective. Work mode also works without a project.
- **Batch review fixes** groups findings by project in Ready. Drag the group to Development or choose Batch fix, then select the issues. Run them in order on one shared worktree (default) or on the current branch, or use independent worktrees for parallel fixes. Answer questions and retry individual issues before a single acceptance review.
- **Single-issue review** checks a project review finding against the current working copy, including uncommitted fixes by another CLI. Confirmed fixes advance to testing with the evidence recorded on the card.
- **Project Git management** — Right-click a project card and choose **Git 管理** to fetch, pull, push, track remote branches, preview merges, stage files, commit, browse history, and manage worktrees, stashes, tags, and remotes.
- **[Worktree previews and guided merges](docs/project-overview.md#把多个需求合到一个版本)** let you test one reviewed commit or combine several branches in an isolated checkout. Check each card’s criteria and record the trial before approving it, or send it back for rework. Confirm each merge, then start the updated target. Each working directory has its own service controls and logs.
- **Git Diff Drawer** supports split and unified views for the current run or the full workspace.
- **Project Knowledge Base & Document Review**: Store Git-trackable long-term project memory under `.zephyr/knowledge/` with visual injection previews; browse Markdown docs read-only by default, or opt into review with inline line-referenced annotations that dispatch fixes straight to an agent.
- **8 Swappable Local CLI Agent Adapters**: Plug **Claude Code, Codex, Command Code, Kimi Code, OpenCode, Pi, Antigravity (`agy`), and DeepSeek Harness** into the same project management workflow without losing task context or project memory; supports live model discovery and per-CLI default model & thinking effort.
- **Multi-Agent Orchestration & Speedups**:
  - Master planning → safe DAG execution (concurrent read-only/doc workers, serialized code-write workers) → structured human-advisory synthesis verdict (no blind auto-rework loops).
  - Horizontal stepper UI with interleaved **Thinking → Output** timeline, live token throughput (`tok/s`), and one-click changed-file Diff jump.
  - **Zero-token Code Pre-Slicer & Large-File Symbol Map**: Extracts referenced code snippets and symbol/route line numbers locally before launching the CLI; single-file bug cards take a fast path that bypasses master cold starts.
- **4-Layer Automatic Context Injection**: Global system prompt + tech-stack matched prompt profiles + repository `AGENTS.md / CLAUDE.md` auto-loading + zero-LLM environment profiling (OS, shell, EOL, real `package.json` scripts).
- **Server-Hosted Terminals, Task Sessions & Mobile PWA**: Floating **PTY Terminals** and **Task Sessions** survive page reloads and minimize to the dock, paired with a mobile-responsive **Web / PWA** interface. (`packages/mobile` Capacitor native wrapper is currently **Experimental / WIP** and not yet verified on physical devices — use the responsive Web / PWA on mobile today.)

## Two Interactive AI Entry Points

zephyr-kanban separates **read-only exploration** from **card-bound code execution** into two clear entry points:

| Entry Point | Scope & Default Mode | Best For |
| --- | --- | --- |
| **AI Assistant** (`⌘K` / `Ctrl+K`) | **Global drawer · Read-only by default** (board-wide or single project) | Brainstorming, cross-project Q&A, `@`-referencing cards/docs, saving memos and creating requirements |
| **Task Session** (Card detail / Dock) | **Card-bound floating window · Read-write by default**, supports multi-window tiling & background minimize | Multi-turn coding on a specific card/project with execution logs, token/speed metrics, diff follow-ups, and `.zephyr/knowledge/` memory writes |

- **What you can ask the AI Assistant**:
  - Cross-project comparison: *"Compare auth handling across `api` and `cli` — what can be extracted into a shared module?"*
  - Design review with `@card` & `@doc`: *"Does this webhook retry design risk thundering herds on HTTP 429? Help complete the acceptance criteria."*
  - Choose **Save as memo** under a reply to keep it in the separate [memo workspace](docs/board.md#独立备忘). Open Memos from the toolbar for the sidebar, full page, or quick capture. Convert a memo to a requirement or work goal when you want it on the board. The original text and checklist stay available.
- **What you can do in a Task Session**:
  - Plan-then-code loop: *"Inspect the module and propose a change plan first"* → follow up in the same session with *"Go with option B and add unit tests."*
  - Quick follow-up after Diff review: *"Edge cases for empty input and timeouts are missing — please add them."*
  - Persist project memory: *"Record this Windows ConPTY gotcha into `.zephyr/knowledge/`"* (rendered as a compact memory chip and auto-injected into future tasks).
  - Run multiple cards in parallel by minimizing Task Sessions to the dock.

> **vs. Orchestration Run Groups**: Use **Task Sessions** when you want turn-by-turn steering; use **Orchestration Run Groups** when requirements and acceptance criteria are ready for automated master-worker execution.

## Quick Start

Requires **Node.js `>= 22.19.0`**, **pnpm `10+`**, **Git**, and at least one locally installed CLI agent (`claude`, `codex`, `command-code`, `agy`, etc.).

```bash
# Clone and run from source (recommended for now)
git clone https://github.com/vhhgx/zephyr-kanban.git
cd zephyr-kanban
pnpm install
pnpm dev
```

Or run the production build locally:

```bash
pnpm build
node packages/cli/dist/bin.mjs setup
node packages/cli/dist/bin.mjs web
```

> Global npm distribution (`npm i -g zephyr-kanban`) is planned for an upcoming release; please run from source for now.

Open `http://127.0.0.1:4178` in your browser. Loopback access requires no login; non-loopback access requires Argon2id password login (HttpOnly cookie + CSRF) or a scoped Bearer token. See [SECURITY.md](SECURITY.md) for deployment guidelines.

## License

- Source code is licensed under the **[Apache License 2.0](LICENSE)**.
- Bundled fonts: [D-DIN](https://github.com/amcchord/datto-d-din) (Copyright © 2017 Datto Inc., SIL OFL-1.1, see `packages/web/public/fonts/din/OFL-1.1.txt`), [Alibaba PuHuiTi 3.0](https://www.alibabafonts.com/#/font) (free for commercial use, see `packages/web/public/fonts/puhuiti/LICENSE.txt`), and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) (SIL OFL-1.1).
- Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) (including a guide on adding new CLI adapters).

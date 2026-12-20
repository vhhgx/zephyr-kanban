# zephyr-kanban

<p align="center">
  <strong>本地优先的多项目 AI 研发看板与任务管理工作台</strong><br />
  把多个本地仓库的需求、文档审阅、任务拆解、Worktree 开发与版本发布收进同一条看板流水线，由你已有的 CLI Agent 协同推进。
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README.en.md">English</a> ·
  <a href="docs/architecture.md">架构说明</a> ·
  <a href="docs/api.md">HTTP / WS API</a> ·
  <a href="SECURITY.md">安全说明</a> ·
  <a href="LICENSE">Apache-2.0</a>
</p>

---

> **一个 npm 包 = CLI + 常驻服务 + Web / PWA 工作台。** 状态存在本机 SQLite；每个项目的长期知识存在仓库里的 `.zephyr/knowledge/`，可以跟着 Git 一起提交。

![zephyr-kanban 看板全景](docs/assets/board-overview.png)

## 它解决什么问题

一个人或小团队同时推进多个本地仓库（前端 / 后端 / CLI / 文档）时，最难管的是**跨项目的任务状态与上下文**：

- 多个项目的需求、Bug、备忘和设计文档散落在不同目录和聊天窗口里，不知道今天该先推进哪一张
- 每次新开会话或切换模型 / CLI，都要把项目背景、约束和验收标准重讲一遍
- 改完代码不知道动了哪些文件、多个任务改同一个仓库容易互相覆盖，也难按版本成批验收发布
- 关掉终端或刷新页面，执行进度和讨论记录就断了

zephyr-kanban 把**多项目任务管理**作为主干，把本地 CLI Agent 作为可控执行引擎，收进一条完整的研发交付流水线：`项目 → 需求池 → 待审阅 → 待开发 → 开发中 → 测试中 → 待发布 → 已上线`。

## 界面一览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/orchestration-run-group.png" alt="编排运行组：横向步骤条与交错思考输出时间线" />
      <br />
      <sub><strong>多 Agent 编排运行组</strong> · 横向步骤条、交错「思考 → 输出」时间线、实时 Token 与生成速度</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/diff-drawer.png" alt="右侧 Git Diff 抽屉并排视图" />
      <br />
      <sub><strong>内置 Git Diff 抽屉</strong> · 支持本次改动 / 工作区全部切换与左右并排代码 Review</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/knowledge-panel.png" alt="项目知识库与长期记忆管理" />
      <br />
      <sub><strong>项目知识库（.zephyr/knowledge/）</strong> · 注入顺序可视化、按文件开关与即时预览</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/doc-review.png" alt="文档审阅与审批工作流" />
      <br />
      <sub><strong>文档审阅与知识修改</strong> · 沉浸式 Markdown 阅读、划词批注与一键审阅流转</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/adapters-settings.png" alt="8 种 CLI Agent 适配器与模型配置" />
      <br />
      <sub><strong>多 CLI 适配器统一配置</strong> · 自动发现本机 CLI、实时拉取模型列表与思考强度</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/floating-tools.png" alt="服务端托管的多项目悬浮 PTY 终端" />
      <br />
      <sub><strong>悬浮 PTY 项目终端</strong> · 服务端托管会话（刷新不断线），支持多窗口平铺与最小化</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/assets/mobile-web.png" alt="移动端响应式 Web / PWA：看板、文档审阅与 AI 助手" />
  <br />
  <sub><strong>移动端响应式 Web / PWA</strong> · 手机浏览器或添加到主屏幕即开即用，支持单列看板、文档选区批注、AI 助手与移动端终端</sub>
</p>

## 核心能力

- **[多项目看板](docs/board.md)** 同一张看板管理多个项目，每个项目可登记多个仓库与模块。悬停项目卡查看进度和分支，右键进入「项目设置」。全局 AI 对话生成的需求保留为「未分配」，在卡片详情中可更改所属项目。
- **[独立备忘](docs/board.md#独立备忘)** 在顶栏打开侧栏、整页或随手记。可以记下对话、加清单、搜索、置顶或归档。确定要做时再转为需求或工作目标，保留原文和来源链接。
- **紧凑卡片与工作模式** 在顶栏切换显示密度或工作流程。无需创建项目，输入工作目标或导入文档，即可审阅、拆解 Todo、检查成果、交付和复盘。
- **批量修复审查问题** 在「待开发」按项目收纳审查缺陷。展开可单独操作，拖到「开发中」或点「批量修复」可勾选问题。默认共用一个分支和工作树串行修复，也可选当前分支串行修复或独立工作树并行修复。点开批次可逐项回答和重试，整批验证后统一验收。
- **单项缺陷复查** 其他 CLI 修好项目审查发现的问题后，右键缺陷卡选择「再次审查此问题」。只读复查会核对当前代码和未提交修改，确认修复后进入待测试。
- **[多仓库开发与重构](docs/design/multi-repo-implementation.md)** 只为明确选中的改动模块生成开发任务，其他受影响模块参加联调。重构面板分别显示业务点映射、人工检查和测试执行证据。
- **全生命周期任务流转与版本交付**：覆盖 `项目 → 需求池 → 待审阅 → 待开发 → 开发中 → 测试中 → 待发布 → 已上线`；支持用「版本容器」把同一迭代的卡片打包管理与一键发布。
- **[项目 Git 管理](docs/git-management.md)** 在项目卡片上右键选择「Git 管理」，即可获取远程更新、拉取和推送、创建跟踪分支、预览并合并分支，还能按文件暂存、提交、查看历史、管理 Stash 和标签。
- **[工作树验收与合并引导](docs/project-overview.md#把多个需求合到一个版本)** 在「待测试」启动单个需求，或在「项目总览」选择多条本地分支联合试运行。按卡片核对验收标准并记录试用结果，再决定通过、合并或返工。逐项合并后，从目标分支启动最新版本。各工作树的服务、端口和日志分别管理。
- **Git Diff 抽屉** 支持左右并排、上下对比，能切换查看本次执行改动和整个工作区的差异。
- **项目知识库与文档审阅**：每个项目的长期规范与踩坑沉淀在仓库内 `.zephyr/knowledge/`（随 Git 提交），支持可视化编辑与注入顺序预览；设计文档默认只读浏览，按需「加入待审阅」做划词批注（精确到文档名与行号）并通知 Agent 改稿。
- **8 种本地 CLI Agent 无缝接入**：Claude Code、Codex、Command Code、Kimi Code、OpenCode、Pi、Antigravity（`agy`）与 DeepSeek Harness 桥接统一作为看板执行引擎；换 CLI 不丢任务上下文，各自记忆默认模型与思考强度。
- **主从编排 & 省 Token 加速**：主 Agent 拆解计划，只读与文档子任务按路径范围并发、代码写任务强制串行，实时展示横向步骤条、交错「思考 → 输出」时间线与 `tok/s`；执行前本地预切片代码与大文件符号行号，单文件缺陷卡直通跳过冷启动。
- **四层上下文自动注入**：全局系统提示词、按技术栈匹配的模板、项目根目录 `AGENTS.md` / `CLAUDE.md`，以及本机运行环境画像（系统、Shell、换行符、`package.json` 真实脚本）。
- **多项目悬浮终端、任务会话与移动端 PWA**：PTY 终端与任务会话均由服务端托管（刷新不断线），支持多窗口平铺与最小化；内置移动端响应式 Web / PWA，手机浏览器打开即可查看多项目进度、审阅文档、聊 AI 与操作终端。

## 两种交互式 AI 入口（怎么选、能做什么）

看板内置两个定位完全不同的交互式 AI 入口，把「只读想清楚」和「绑定卡片动手改」拆开：

| 入口 | 定位与默认权限 | 适合什么时候用 |
| --- | --- | --- |
| **AI 助手**（顶栏 `⌘K` / `Ctrl+K`） | 全局默认只读，选择项目后可以设置写入权限并[查看执行进度](docs/board.md#在-ai-助手中查看执行进度) | 跨项目调研、引用卡片和文档讨论方案、直接在项目目录执行、形成需求卡或保存备忘 |
| **任务会话**（卡片详情 / 工具坞） | **卡片级悬浮窗 · 默认读写**，支持多窗口并排与最小化后台运行 | 已经落到具体项目/卡片，需要多轮交互让 CLI 读写代码、记录 Execution 与 Token 统计、沉淀项目记忆 |

### 1. 用「AI 助手」聊思路、孵化需求
- **跨项目查与对比**：*“对比一下 `api` 和 `cli` 两个项目里的鉴权逻辑，哪些地方可以抽成公共模块？”*
- **结合已有卡片/文档做方案评审**：输入 `@` 引用任意卡片和文档，问 *“这个 Webhook 重试方案遇到下游 429 会有雪崩风险吗？帮我补全边界条件和验收标准。”*
- **保存对话结论** 直接点回复下方的「记为备忘」，或用「形成需求卡」把明确的需求放进需求池。

### 2. 用「任务会话」盯着某张卡把活干完
- **先看再改的多轮协作**：*“先读相关代码给我列改动方案，别急着写”* → 确认后在同一会话继续说 *“按方案 B 改，顺手把单测补上并跑通。”*
- **看完 Diff 直接返工微调**：在右侧 Git Diff 抽屉 Review 后，切回该卡的任务会话补一句 *“空值和超时分支漏了，再补一下。”*
- **沉淀长期项目记忆**：*“把这次踩到的 Windows 路径编码坑记进项目知识库”* —— Agent 写入 `.zephyr/knowledge/` 后会自动折叠为记忆芯片，后续该项目的任务都会自动带上。
- **多卡并行挂后台**：同时给多个项目或卡片各开一个任务会话，最小化到工具坞各自运行，切回来逐个验收。

> **和「编排运行组」的区别**：想**逐轮对话、随时插话控盘**时用「任务会话」；需求和验收标准已经写清楚、想**一键交给主从 Agent 自动拆解并行跑完再统一验收**时用「编排运行组」。

## 支持的 CLI 适配器矩阵

| 适配器 | 命令 | 流式思考折叠 | 模型列举 / 选择 | 思考强度参数 | 会话恢复 |
| --- | --- | :---: | :---: | :---: | :---: |
| **Claude Code** | `claude -p` | 支持 | 预设 + 自定义 | `--effort` | `--resume` |
| **Codex** | `codex exec` | — | 本机配置 + 预设 + 自定义 | `model_reasoning_effort` | `exec resume` |
| **Command Code** | `command-code` / `cmdc` | 支持 | 实时 `--list-models` | `--effort` | `--resume` |
| **Kimi Code** | `kimi -p` | 支持 | 本机配置 + 预设 + 自定义 | — | `--session` |
| **OpenCode** | `opencode run` | — | 实时 `models` | — | `--session` |
| **Pi** | `pi --mode json` | — | 实时 `--list-models` | `--thinking` | `--session` |
| **Antigravity** | `agy -p` | 支持 | 实时 `agy models` | `--effort` | `--resume` |
| **Harness** | DSH Bridge | — | 桥接托管 | — | 桥接会话 |

前 7 种直接调用本机已安装的 CLI；Harness 通过 DSH 桥接会话，不直接起本地进程。

## 快速开始

需要 Node.js `>= 22.19.0`、pnpm `10+`、Git，以及至少一个已登录的本地 CLI Agent（`claude`、`codex`、`command-code`、`agy` 等）。

### 从源码运行（当前推荐 · pnpm monorepo）

```bash
git clone https://github.com/vhhgx/zephyr-kanban.git
cd zephyr-kanban
pnpm install
pnpm dev
```

如需以构建产物方式启动：

```bash
pnpm build
node packages/cli/dist/bin.mjs setup
node packages/cli/dist/bin.mjs web
```

> npm 全局包（`npm i -g zephyr-kanban`）将在后续版本发布，当前请直接使用源码方式运行。

启动后在浏览器打开 `http://127.0.0.1:4178`，回环地址默认免登录。数据默认存在系统用户目录（Windows 为 `%LOCALAPPDATA%`），可以用 `ZEPHYR_KANBAN_DATA_DIR` 或 `--database <path>` 换一个独立的 SQLite 库（比如给测试环境单独一个）。

提交 PR 前请跑一次 `pnpm check`（类型检查 + 测试 + core 覆盖率门禁 + 构建），详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

### 常用 CLI 命令

```bash
zephyr-kanban web --host 127.0.0.1 --port 4178 --adapter codex
zephyr-kanban web --port 4179 --database ./sandbox.sqlite
zephyr-kanban migrate
zephyr-kanban token create --label mobile --scopes read,approve,write,terminal
zephyr-kanban token list
zephyr-kanban token rotate <token-id>
zephyr-kanban token revoke <token-id>
zephyr-kanban knowledge-compact --project <project-id>
zephyr-kanban export --output snapshot.json
```

### Windows 说明

Windows 已原生适配：数据目录走 `%LOCALAPPDATA%`，终端走 ConPTY，npm 的 `.cmd` 包装和 `taskkill` 进程树都已处理，只需要 Node.js `>= 22.19.0` 和 Git for Windows。

`better-sqlite3`、`argon2`、`node-pty` 三个原生依赖默认使用预编译二进制，正常安装不需要 Visual Studio Build Tools；如果你的环境超出预编译范围，仍可能需要本地编译。

## 安全边界

- **默认只监听本机**：服务绑定 `127.0.0.1`，直接回环来源免登录（同时校验 `Host` 必须是本机回环防 DNS Rebinding）；非回环来源或经同机反向代理转发（携带 `X-Forwarded-For` 等头）的流量必须用口令登录（HttpOnly Cookie + SameSite + CSRF）或 Bearer Token。
- **危险权限档受限**：`yolo`、`bypassPermissions`、`danger-full-access` 这类无沙箱 / 免确认档位，只允许本机回环或管理员 Token 使用。
- **凭据只存哈希**：访问口令存 Argon2id 哈希，API Token 只存 SHA-256 哈希。

完整说明见 [SECURITY.md](SECURITY.md)。

### 它不做什么

- **不托管你的代码**：只在本地读写你指定的仓库与工作树。
- **不做云端中转**：状态存在本机 SQLite；远程访问需要你自己架 HTTPS 反向代理。
- **不替你管模型账号**：模型、密钥与配额都由各 CLI Agent 自己管理，zephyr-kanban 只负责调度。

## 架构概览

```mermaid
flowchart LR
  CLI[zephyr-kanban CLI] --> SVC[Fastify HTTP / WS 服务]
  WEB[Vue 3 Web / PWA] --> SVC
  MOBILE[Capacitor 原生壳 · WIP] --> SVC
  DSH[DeepSeek Harness 插件] --> SVC
  SVC --> CORE[core 工作流与编排引擎]
  CORE --> DB[(SQLite)]
  CORE --> KB[项目 .zephyr/knowledge 知识库]
  CORE --> ADAPTER[AgentAdapter 抽象层]
  ADAPTER --> CLIS[Claude / Codex / Command Code / Kimi / OpenCode / Pi / Antigravity]
```

```text
packages/
├── core/            状态机、工作流与编排引擎、代码预切片、SQLite、知识库、鉴权
├── cli/             npm bin、setup/迁移/令牌命令、Fastify 服务、WebSocket、PTY、8 种 CLI 适配器
├── web/             Vue 3 看板、卡片详情、AI 助手、任务会话、Diff 抽屉、文档审阅、知识库与移动端 PWA
├── harness-plugin/  DeepSeek Harness 桥接与侧边栏挂载
└── mobile/          [Experimental / WIP] Capacitor 原生壳（开发中，尚未完成真机验证；当前移动端请直接使用响应式 Web / PWA）
```

## 开源协议与致谢

- 本项目源码采用 **[Apache License 2.0](LICENSE)** 开源协议。
- 界面内嵌字体：
  - [D-DIN](https://github.com/amcchord/datto-d-din)（Copyright © 2017 Datto Inc.，SIL Open Font License 1.1，见 `packages/web/public/fonts/din/OFL-1.1.txt` 与 `FONTLOG.txt`）
  - [阿里巴巴普惠体 3.0](https://www.alibabafonts.com/#/font)（Alibaba PuHuiTi 3.0，免费商用授权，见 `packages/web/public/fonts/puhuiti/LICENSE.txt`）
  - [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)（SIL Open Font License 1.1，见 `packages/web/public/fonts/jetbrains-mono/OFL.txt`）
- 欢迎通过 [CONTRIBUTING.md](CONTRIBUTING.md) 提交 Issue 或 PR（尤其欢迎贡献新的 CLI Agent 适配器）。

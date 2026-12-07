# zephyr-kanban

<p align="center">
  <strong>本地优先的多项目 AI 开发工作流控制台</strong><br />
  用一条看板流水线，统一调度 Claude Code、Codex、Command Code、Kimi Code、OpenCode、Pi、Antigravity，并可桥接 DeepSeek Harness。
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

同时用多个 CLI Agent 推进多个本地仓库时，最容易丢的是上下文：

- 终端开了一堆，每个窗口都要把需求重讲一遍
- 改完不知道动了哪些文件
- 关掉窗口或重启服务，任务就断了
- 多个 Agent 一起改同一个仓库，谁覆盖了谁说不清

zephyr-kanban 把这些收进一条看板流水线：`项目 → 需求池 → 待审阅 → 待开发 → 开发中 → 测试中 → 待发布 → 已上线`。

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

- **全生命周期看板**：单项目与全局多项目两种视图，每列独立滚动；「版本容器」可以把一批卡片打包成一次发布。
- **8 种 CLI Agent 统一接入**：Claude Code、Codex、Command Code、Kimi Code、OpenCode、Pi、Antigravity（`agy`），加上 DeepSeek Harness 桥接；每个 CLI 各自记住默认模型与思考强度，模型列表可实时拉取。
- **主从编排**：主 Agent 拆计划，子 Agent 按读写类型调度——只读和文档任务按路径范围并发，写代码的任务强制串行；最后只给人工评判建议，是否返工由你决定。
- **过程可见**：横向步骤条 + 交错的「思考 → 输出」时间线，实时显示输入 / 输出 token 与生成速度（`tok/s`），改动文件一键打开 Diff。
- **省 Token**：执行前先在本地把卡片涉及的代码片段和大文件符号行号切好喂给 Agent，避免它整文件盲读；只涉及单个文件的缺陷卡跳过主 Agent 直接开工。
- **四层上下文自动注入**：全局系统提示词、按技术栈匹配的模板、项目根目录的 `AGENTS.md` / `CLAUDE.md`，以及本机环境信息（系统、Shell、换行符、`package.json` 里真实存在的脚本）。
- **Git Diff 抽屉**：右侧可拖拽宽度，支持左右并排 / 上下视图，可切换「本次执行改动」与「工作区全部」。
- **Git Worktree 隔离**：按任务 / 功能 / 文档粒度自动建工作树，隔离开发，完成后一键合并回开发分支。
- **项目知识库**：`.zephyr/knowledge/` 里的长期记忆可视化编辑，注入顺序与按文件开关可预览。
- **文档审阅**：文档默认只读浏览，需要时显式「加入待审阅」，再做划词批注与审批。
- **多项目悬浮终端 & 任务会话**：PTY 终端与任务会话均由服务端托管（刷新页面不断线），窗口可最小化到底部工具坞；同时提供移动端响应式 Web / PWA，手机浏览器打开即可审阅、对话与操作终端。

## 两种交互式 AI 入口（怎么选、能做什么）

看板内置两个定位完全不同的交互式 AI 入口，把「只读想清楚」和「绑定卡片动手改」拆开：

| 入口 | 定位与默认权限 | 适合什么时候用 |
| --- | --- | --- |
| **AI 助手**（顶栏 `⌘K` / `Ctrl+K`） | **全局抽屉 · 默认只读**（全看板或指定项目），不直接修改仓库代码 | 还没建卡、跨项目调研、结合 `@卡片 / @文档` 讨论方案、把结论一键转为需求卡或备忘卡 |
| **任务会话**（卡片详情 / 工具坞） | **卡片级悬浮窗 · 默认读写**，支持多窗口并排与最小化后台运行 | 已经落到具体项目/卡片，需要多轮交互让 CLI 读写代码、记录 Execution 与 Token 统计、沉淀项目记忆 |

### 1. 用「AI 助手」聊思路、孵化需求
- **跨项目查与对比**：*“对比一下 `api` 和 `cli` 两个项目里的鉴权逻辑，哪些地方可以抽成公共模块？”*
- **结合已有卡片/文档做方案评审**：输入 `@` 引用任意卡片和文档，问 *“这个 Webhook 重试方案遇到下游 429 会有雪崩风险吗？帮我补全边界条件和验收标准。”*
- **一键转成看板卡片**：方案聊清楚后，直接点回复底部的「转为需求卡 / 转为备忘卡」，自动带入标题与正文落进需求池，不用手动复制整理。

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

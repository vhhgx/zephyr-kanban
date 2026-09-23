# zephyr-kanban

本地优先的多项目 AI 开发流程控制台。一个 npm 包同时提供 CLI、常驻服务和完整 Web GUI；SQLite 是权威账本，各项目仓库中的 `.zephyr/knowledge/` 是可进入 Git 的长期知识库。

## 架构

```mermaid
flowchart LR
  CLI[zephyr-kanban CLI] --> SVC[Fastify 服务]
  WEB[Vue Web / PWA] --> SVC
  MOBILE[Capacitor 伴侣端] --> SVC
  DSH[DeepSeek Harness 插件] --> SVC
  SVC --> CORE[core 工作流引擎]
  CORE --> DB[(SQLite)]
  CORE --> KB[项目 .zephyr/knowledge 知识库]
  CORE --> ADAPTER[AgentAdapter]
  ADAPTER --> CODEX[codex exec]
  ADAPTER --> CLAUDE[claude -p]
```

```text
packages/
├── core/            状态机、工作流、SQLite、知识库、鉴权与 AgentAdapter 契约
├── cli/             npm bin、setup/迁移/令牌命令、Fastify、WebSocket、Node PTY
├── web/             Vue 3 看板、文档审阅、执行历史、项目终端与 PWA
├── harness-plugin/  DSH Host 会话网关与 sidebar/overlay 客户端入口
└── mobile/          Capacitor 伴侣端、通知、审批、安全存储与生物识别
```

详细设计见 [架构说明](docs/architecture.md) 与 [HTTP/WS API](docs/api.md)。

## 快速开始

要求 Node.js `>=22.19.0` 和 pnpm。开发工作区可直接运行：

```sh
pnpm install
pnpm check
pnpm --filter zephyr-kanban dev -- setup
pnpm --filter zephyr-kanban dev -- web
```

npm 包发布后使用同一套入口：

```sh
npm i -g zephyr-kanban
zephyr-kanban setup
zephyr-kanban web
```

`setup` 初始化数据目录并打印一次性 setup token。`web` 默认监听 `127.0.0.1:4178`，在浏览器打开该地址即可使用由 CLI 托管的 GUI。数据默认存入平台用户数据目录；可通过 `ZEPHYR_KANBAN_DATA_DIR` 或各命令的 `--database` 指定隔离位置。

### Windows 注意事项

代码层面已兼容（数据目录走 `%LOCALAPPDATA%`、PTY 走 ConPTY、npm CLI 的 `.cmd` 可执行体、taskkill 进程树），运行前只需满足：

- **Node.js `>=22.19.0`**（与 Linux 一致）与 **Git for Windows**（工作树与自动提交都调 `git` CLI）。
- 三个原生依赖（`better-sqlite3` / `argon2` / `node-pty`）自带 Windows 预编译二进制，`npm i` 通常直接可用；若 Node 版本超出预编译范围回落本地编译，需安装 **Visual Studio Build Tools**（含 C++ 工作负载）。`node-pty` 在 Windows 上基本必走编译。
- Agent CLI（codex / claude 等）按各自文档安装即可，`.cmd` 可执行体已由启动器自动适配，无需额外配置。

## CLI

```sh
zephyr-kanban web --host 127.0.0.1 --port 4178 --adapter codex
zephyr-kanban web --adapter codex --codex-sandbox workspace-write
zephyr-kanban web --adapter codex --codex-ignore-user-config
zephyr-kanban web --adapter claude --claude-permission-mode acceptEdits
zephyr-kanban migrate
zephyr-kanban token create --label mobile --scopes read,approve,write,terminal
zephyr-kanban token list
zephyr-kanban token rotate <token-id>
zephyr-kanban token revoke <token-id>
zephyr-kanban knowledge-compact --project <project-id>
zephyr-kanban export --output snapshot.json
```

“添加项目”是接入向导：选择本机项目根目录（该目录也是 terminal/Agent cwd）、填写项目名称、选择 Codex/Claude、权限模式和首轮审查范围；项目文档默认放在仓库根的 `docs/`，建项目时自动挂为第一个文档位置，之后可在文档审阅面板追加或移除位置。可以只登记，也可以登记后立即审查；审查输出写回项目卡，发现项生成缺陷卡，Agent GUI 同时显示实时执行与历史。需求卡先通过评论与 Agent 对话，形成审阅文档；批准后拆分任务。任务或缺陷从“待开发”进入“开发中”会再次确认 Agent，成功后进入“待测试”并生成验收卡。

桌面端底部执行栏可以按已登记项目路径连续创建多个项目终端或 Agent GUI；每个窗口保留自己的项目、卡片、CLI 与权限选择，项目卡右键也可直接打开对应 cwd。卡片详情按卡片位置显示滴答式锚定悬浮窗，子任务继续级联，放大后才进入居中模态。终端会话由服务端持有并通过 `sessionId` 重连，离开页面不会自动杀死 PTY。手机 Web 与 Capacitor 伴侣端使用半屏工具层保留同样的多工作区能力，Agent GUI 以聊天气泡流式显示输出。未显式重选 Agent 时，后续评论与返工优先沿用卡片当前 session 所属 CLI。

## 鉴权

- 回环来源免登录；非回环来源必须鉴权。
- 浏览器以 HttpOnly Cookie 登录，所有变更请求同时校验 SameSite 与 CSRF token。
- 移动端和自动化客户端使用 `Authorization: Bearer <token>`。
- token 只保存 SHA-256 hash，访问口令只保存 Argon2id hash。
- 需要使用完整移动伴侣功能时，token 使用 `read,approve,write,terminal`；仅审批设备可缩减为 `read,approve`。
- Harness 自身端口保持回环绑定。反向代理的 token 只通过环境变量注入，不写插件配置。

## Agent 适配器

standalone 服务内置两种 headless 适配器：

- Codex：`codex exec --json`，恢复使用 `codex exec resume --json`。默认尊重用户 `~/.codex/config.toml`（含自定义 provider / base_url / 密钥引用）；如需隔离用户配置（如 MCP 泄漏），使用 `--codex-ignore-user-config` 显式开启。
- Claude Code：`claude -p --output-format stream-json --verbose`，恢复使用 `--resume`。

每次执行冻结 prompt、session ID、结果摘要、退出码以及输入/输出 token 估算。恢复旧 session 失败时，工作流会用冻结上下文启动新会话。

沙箱说明：codex 默认以 `workspace-write`（bubblewrap）执行。在 bwrap/用户命名空间受限的环境（部分 NAS、容器或加固内核）会出现 `bwrap: ... Operation not permitted` / `setting up uid map: Permission denied`，导致所有写入被拒。此时用 `zephyr-kanban web --codex-sandbox danger-full-access` 启动，跳过 bwrap 沙箱。

## DeepSeek Harness 插件

```sh
pnpm --filter @zephyr-kanban/harness-plugin build
```

将 `packages/harness-plugin` 作为 DSH 插件安装；`cordis.patch.yml` 挂载 Host 服务，客户端在 `sidebar.footer.action` 与 `shell.overlay` 注册入口。插件样式仅使用官方 `--dsw-*` token，并作用域在 `data-zephyr-kanban-plugin` 下。

本地开发安装命令：

```sh
npx @deepseek-ai/dsh plugin --profile web add link:$(pwd)/packages/harness-plugin
```

Harness 适配器通过 provider-neutral 的 `create/prompt/cancel` 网关提交会话，并轮询 `session.history`：只有看到本轮 `turn/end` 后才提取 assistant 输出、token 估算和真实成功/失败/取消状态。插件 overlay 默认连接 `http://127.0.0.1:4178`。Host 启动后通过回环地址向 standalone 注册临时 `harness` adapter，使用仅驻留内存的 Bearer 密钥和 20 秒心跳租约；服务会在注册成功后恢复未完成工作流，插件卸载或租约过期后自动移除适配器，不会把密钥写入配置文件。

## 移动端

```sh
pnpm --filter @zephyr-kanban/mobile sync
```

伴侣端提供服务器/token 登录、待审批通知、通过、驳回、多 Agent 工作区和多项目终端。每个 Agent 工作区独立保存项目、卡片、CLI、权限与输出流；终端以页签保持多个 PTY。token 使用 Keychain/Keystore 安全存储，可启用生物识别解锁。Android 构建要求 JDK 21 与 Android SDK 36；iOS/TestFlight 需要 macOS 和 Xcode。

```sh
cd packages/mobile/android
ANDROID_HOME="$HOME/Android/Sdk" ./gradlew assembleDebug
```

Web GUI 在 `620px` 以下切换为按列 tab 的纵向卡片流，移动卡片通过卡片右上角的“⋯”菜单完成（与右键菜单同一入口），执行工具条默认收起为右下角浮动按钮、点击展开为浮层；桌面端 Agent GUI 与终端固定在页面右侧并贯穿 `100dvh`，Agent 内容采用 ChatGPT/DeepSeek 式上下消息流与底部圆角输入框，宽度可水平调整，多实例通过底部工作区导航切换。移动端从底部半屏工具层打开，可展开为完整页面并返回看板，不会在移动断点隐藏。移动壳把终端 `sessionId` 存入系统安全存储，重开应用后按服务器与项目恢复会话；只有显式关闭终端才结束 PTY。文档审阅保留小悬浮、放大模态和右侧抽屉三种模式。PWA manifest、service worker 和 maskable 图标由 Vite 构建生成。

## 验证

```sh
pnpm typecheck
pnpm test
pnpm --filter @zephyr-kanban/core test:coverage
pnpm build
```

`pnpm check` 顺序执行以上检查。core 覆盖率门槛为 statements/functions/lines `80%`、branches `75%`。

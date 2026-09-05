# zephyr-kanban

本地优先的多项目 AI 开发流程控制台。一个 npm 包同时提供 CLI、常驻服务和完整 Web GUI；SQLite 是权威账本，各项目仓库中的 `.kanflow/` 是可进入 Git 的长期知识库。

## 架构

```mermaid
flowchart LR
  CLI[zephyr-kanban CLI] --> SVC[Fastify 服务]
  WEB[Vue Web / PWA] --> SVC
  MOBILE[Capacitor 伴侣端] --> SVC
  DSH[DeepSeek Harness 插件] --> SVC
  SVC --> CORE[core 工作流引擎]
  CORE --> DB[(SQLite)]
  CORE --> KB[项目 .kanflow 知识库]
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

## CLI

```sh
zephyr-kanban web --host 127.0.0.1 --port 4178 --adapter codex
zephyr-kanban web --adapter codex --codex-sandbox workspace-write
zephyr-kanban web --adapter claude --claude-permission-mode acceptEdits
zephyr-kanban migrate
zephyr-kanban token create --label mobile --scopes read,approve
zephyr-kanban token list
zephyr-kanban token rotate <token-id>
zephyr-kanban token revoke <token-id>
zephyr-kanban knowledge-compact --project <project-id>
zephyr-kanban export --output snapshot.json
```

创建项目后服务会建立 `.kanflow/` 知识库并触发项目审查。需求卡先通过评论与 Agent 对话，形成审阅文档；批准后拆分任务。任务或缺陷从“待开发”进入“开发中”会启动 Agent，成功后进入“待测试”并生成验收卡。

## 鉴权

- 回环来源免登录；非回环来源必须鉴权。
- 浏览器以 HttpOnly Cookie 登录，所有变更请求同时校验 SameSite 与 CSRF token。
- 移动端和自动化客户端使用 `Authorization: Bearer <token>`。
- token 只保存 SHA-256 hash，访问口令只保存 Argon2id hash。
- 移动端 token 默认建议使用 `read,approve`；终端和管理接口使用独立 scope。
- Harness 自身端口保持回环绑定。反向代理的 token 只通过环境变量注入，不写插件配置。

## Agent 适配器

standalone 服务内置两种 headless 适配器：

- Codex：`codex exec --json`，恢复使用 `codex exec resume --json`。
- Claude Code：`claude -p --output-format stream-json --verbose`，恢复使用 `--resume`。

每次执行冻结 prompt、session ID、结果摘要、退出码以及输入/输出 token 估算。恢复旧 session 失败时，工作流会用冻结上下文启动新会话。

## DeepSeek Harness 插件

```sh
pnpm --filter @zephyr-kanban/harness-plugin build
```

将 `packages/harness-plugin` 作为 DSH 插件安装；`cordis.patch.yml` 挂载 Host 服务，客户端在 `sidebar.footer.action` 与 `shell.overlay` 注册入口。插件样式仅使用官方 `--dsw-*` token，并作用域在 `data-zephyr-kanban-plugin` 下。

一期 Harness 适配器只负责 `create/prompt/cancel` 入队，不把 prompt 入队误判为 Agent 完成；执行结果对账属于插件增强项。完整工作流优先使用 standalone 服务，插件 overlay 默认连接 `http://127.0.0.1:4178`。

## 移动端

```sh
pnpm --filter @zephyr-kanban/mobile sync
```

伴侣端提供服务器/token 登录、待审批通知、通过、驳回和 Agent 补充指令。token 使用 Keychain/Keystore 安全存储，可启用生物识别解锁。Android 构建要求 JDK 21 与 Android SDK 36；iOS/TestFlight 需要 macOS 和 Xcode。

```sh
cd packages/mobile/android
ANDROID_HOME="$HOME/Android/Sdk" ./gradlew assembleDebug
```

Web GUI 在 `620px` 以下切换为按列 tab 的纵向卡片流，以“移动到…”替代拖拽，并隐藏终端入口。PWA manifest、service worker 和 maskable 图标由 Vite 构建生成。

## 验证

```sh
pnpm typecheck
pnpm test
pnpm --filter @zephyr-kanban/core test:coverage
pnpm build
```

`pnpm check` 顺序执行以上检查。core 覆盖率门槛为 statements/functions/lines `80%`、branches `75%`。

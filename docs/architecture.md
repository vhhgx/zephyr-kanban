# 架构说明

## 运行形态

`zephyr-kanban web` 是统一服务入口。CLI 注册 Codex 与 Claude Code 适配器，创建 core 实例，恢复未完成执行，然后由 Fastify 同时提供 REST API、终端/通知 WebSocket 和打包后的 Vue GUI。

```text
浏览器 / PWA ─┐
Capacitor ─────┼─ HTTP/WS ─ Fastify ─ core ─ SQLite
DSH overlay ───┘                    ├─ .kanflow/*.md
                                   └─ AgentAdapter ─ CLI 子进程或 Harness
```

core 不依赖 Vue、Fastify、Capacitor 或任何 `@deepseek-ai/*` 包。各客户端只投影 Host 权威状态，不能绕过状态机直接改写 SQLite。

## 权威数据与隔离

SQLite 表包括 `projects`、`cards`、`columns`、`transitions`、`executions`、`comments`、`triggers`、`tokens`、`auth_credentials` 与 `knowledge_entries`。项目路径唯一；卡片、列、执行、评论和知识索引均通过 `project_id` 或卡片归属隔离。

每个项目的 `.kanflow/` 固定包含：

```text
.kanflow/
├── OVERVIEW.md
├── UI-SPEC.md
├── CONVENTIONS.md
├── DECISIONS.md
├── INDEX.md
└── archive/
```

`DECISIONS.md` 可追加；其他知识文件必须生成审阅卡并由人工批准。单文件超过 4 KiB 时归档旧段落，手动压缩会去重并重建稳定索引。

## 工作流与幂等

状态列为 `project/backlog/review/ready/dev/test/release/done`。每次合法迁移先写 `transitions`；附带动作再以 `card + action` 或显式 request ID 形成幂等键写入 `triggers`。claimed trigger 使用 lease，进程重启后恢复 pending 或租约过期的动作。

核心闭环：

```text
需求讨论 → 文档审阅 → 拆分任务 → 待开发
待开发 → 开发中 → Agent 执行 → 待测试 + 验收卡
验收通过 → 待发布；驳回 → 评论注入 + 恢复开发
```

每卡仅保留最近 20 条执行。上下文稳定顺序为全局约定、`INDEX.md`、知识文件、卡片正文、验收标准、评论、历史执行摘要。稳定前缀不注入时间戳。

## 安全边界

服务以 socket 来源地址判断回环豁免，不信任代理伪造的回环 `X-Forwarded-For`。远程 Cookie 写操作要求 CSRF header/cookie 恒定时间比较；Bearer token 按路由执行 `read/write/approve/terminal/admin` scope 校验。

项目终端只允许进入已登记项目路径。Agent 子进程使用参数数组和 `shell: false`，权限模式由 CLI 显式传入。项目与知识内容在 prompt 中标记为不可信数据，不能提升为系统指令。

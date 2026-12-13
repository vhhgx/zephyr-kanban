# 架构说明

## 运行形态

`zephyr-kanban web` 是统一服务入口。CLI 注册 Codex、Claude Code、pi、opencode、Command Code 与 Kimi Code 适配器，创建 core 实例，恢复未完成执行，然后由 Fastify 同时提供 REST API、终端/通知 WebSocket 和打包后的 Vue GUI。卡片可选择以 Git 工作树隔离执行：`GitService` 在 `<项目>/.zephyr/worktrees/` 下创建分支工作树，分支与工作树路径归属「维度锚点卡」（任务 / 功能 / 文档）并在返工时复用，引擎据此解析执行 cwd（`resolveExecutionCwd`）。并发门禁分层：只读审查与工作树隔离执行可并行，非隔离写执行在项目内串行（`projectHasBlockingExecution`）。项目卡右键可管理分支并设定开发主分支（`projects.dev_branch`），验收通过后按留存策略 `worktreeRetention` 决定是否干净合并并删除工作树。多模型交叉审查由 `runReviewBatch` 编排：N 个模型并行只读审计，仲裁模型综合后才是缺陷卡唯一来源。

```text
浏览器 / PWA ──┐
Capacitor ─────┼─ HTTP/WS ─ Fastify ─ core ─ SQLite
DSH overlay ───┘                    ├─ .zephyr/knowledge/*.md
                                    └─ AgentAdapter ─ CLI 子进程或 Harness
```

core 不依赖 Vue、Fastify、Capacitor 或任何 `@deepseek-ai/*` 包。各客户端只投影 Host 权威状态，不能绕过状态机直接改写 SQLite。

web **只允许以 `import type` 从 `@zephyr-kanban/core` 根入口取类型**。根入口会连带 `storage` / `application` 层，而 core 的 dependencies 含 `better-sqlite3` 与 `argon2`（Node 原生模块）；一旦在 web 里写成值导入，这些包就会被打进浏览器包，运行时抛 `process is not defined`。需要运行时的纯逻辑时走 `exports` 里的子路径（现已有 `./domain/git`、`./domain/version`），它们只依赖纯 domain 文件。

## 权威数据与隔离

SQLite schema 当前版本为 34（含 027 运行组与模型列、028 `routing_decisions` 路由决策日志表、029 `triggers.write_class` 写入类别列、030 `requirement_sessions` CLI 绑定列、031 token 统计、032 文件变更、033 协同执行与 034 多仓库模型）。表包括 `projects`、`cards`、`checklist_items`、`card_changes`、`columns`、`transitions`、`executions`、`comments`、`triggers`、`tokens`、`auth_credentials`、`settings`、`knowledge_entries`、`document_roots`、`document_reviews`、`document_annotations`、`requirement_sessions`、`requirement_session_messages` 与 `routing_decisions`。项目路径唯一；卡片、列、执行、评论、文档和知识索引均通过 `project_id` 或卡片归属隔离。卡片软归档只写 `archived_at`，不会删除 Checklist、子任务、评论、执行或变更记录。

一个项目可登记多个 Git 仓库（`system_repos`），每个仓库包含一个或多个模块（`system_modules`）。迁移 034 为存量项目补齐原仓库与根模块，旧卡保留原有项目归属。卡片 `repo_scope` 保存模块 ID 数组。单模块写任务按模块找到 Git 根目录、目标分支和工作树池，验证命令在相应模块内执行。系统级资料和任务计划的使用方法见[多仓库使用说明](design/multi-repo-implementation.md)。

跨仓库功能通过 `sourceCardId` 关联契约、迁移、模块任务及联调卡。协同引擎记录每个仓库的合并提交。系统服务等待任务全部合并后启动联调，保留联调报告，验收和发布时再次检查计划状态。规范提案、重构批次、冻结测试及回归证据由 core 统一管理。

每个项目的 `.zephyr/knowledge/` 固定包含：

```text
.zephyr/knowledge/
├── OVERVIEW.md
├── UI-SPEC.md
├── CONVENTIONS.md
├── DECISIONS.md
├── INDEX.md
└── archive/
```

`DECISIONS.md` 可追加；其他知识文件必须生成审阅卡并由人工批准。单文件超过 4 KiB 时归档旧段落，手动压缩会去重并重建稳定索引。

## 工作流与幂等

状态列为 `project/backlog/review/ready/dev/test/release/done/archive`。每次合法迁移先写 `transitions`；附带动作以迁移 ID 或显式 request ID 形成幂等键写入 `triggers`。trigger 同时冻结 adapter、权限模式和结构化项目审查范围，并由 `executions.trigger_id` 关联恢复。claimed trigger 使用 lease，进程重启后恢复 pending、可重试失败项或租约过期的动作；已成功但尚未完成副作用的执行会重放保存结果，不会再次调用模型。

核心闭环：

```text
需求讨论 → 文档审阅 → 拆分任务 → 待开发
待开发 → 开发中 → Agent 执行 → 待测试 + 验收卡
验收通过 → 待发布；驳回 → 评论注入 + 恢复开发
```

每卡仅保留最近 20 条执行。上下文稳定顺序为全局约定、`INDEX.md`、知识文件、卡片正文、验收标准、评论、历史执行摘要。稳定前缀不注入时间戳。后台执行另有静默看门狗：连续 10 分钟没有任何 stdout/stderr 才判定为「疑似等待人工输入」并终止（`ZEPHYR_AGENT_SILENCE_TIMEOUT_MS` 可覆盖）—— 阈值不能短，工具调用阶段（构建、检索大仓库、等模型响应）可以长时间无输出。

## 客户端工作区

Web 看板始终展示所有项目；顶部项目选择只决定新增卡片、知识库、文档和执行工具的目标项目。项目状态为暂停或归档时，全局投影只在“暂停/归档”列保留项目卡，业务卡状态仍保存在 SQLite 中，恢复项目后原位出现。

卡片详情采用滴答式锚定悬浮窗：以卡片 DOM 矩形为锚点，优先显示在卡片右侧，右侧空间不足时翻转到左侧，并限制在视口内；点击放大后才进入居中模态。子任务详情按父卡右侧继续级联，关闭时按层级回退。桌面端默认不使用抽屉；文档审阅（可切换为右侧抽屉）与全局设置（右侧抽屉）是两处例外。项目卡右键菜单提供“打开终端”和“打开 Agent”，自动继承项目 cwd。

终端和 Agent GUI 都是**悬浮窗**，且可同时显示多个：桌面端自右向左平铺（右边距 24px、窗间距 16px、底边对齐、避开底部工具坞），屏上数量按可用宽度算出 —— `N = max(1, floor((视口宽 − 48 + 16) / (窗宽 + 16)))`（1440px 下可并排 2 个终端或 2 个 Agent，1920px 下 2 个终端或 3 个 Agent）；放不下时把最早唤出的窗口收进工具坞腾位。终端默认 680×400、Agent 默认 500×560（最小 420×560），桌面端均可拖边改尺寸，高度上限 85vh，尺寸随窗口记忆。**最小化只是收进工具坞的小标签，不结束会话**：进程与 session 一直保留到用户显式关闭，被最小化的窗口可随时再点开。Agent GUI 使用左右对齐的气泡消息流（人工=主色右对齐、Agent=灰底左对齐）与底部药丸输入框，Agent stdout 按块流式渲染 Markdown。每个实例先选择一个已登记项目，其绝对路径就是受控 cwd。终端会话由服务端持有 PTY，WebSocket 断开不会杀死进程，客户端保存 `sessionId` 并在重新打开时恢复最近输出；显式关闭才结束会话。移动端（≤620px）一次只显示一个占满宽度的浮层，其余留在工具坞，且不开边缘拖拽。响应式 Web 与 Capacitor 端都保留 Agent 和终端入口。

Harness Host 内的 `HarnessAgentAdapter` 按真实 `turn/end` 结算执行。插件通过回环 bridge 向 standalone 动态注册 `harness` adapter：注册请求包含随机内存密钥，服务端只接受回环 bridge URL，默认 20 秒租约并由心跳续租；失联自动注销，注册成功后调用 `workflow.resumeRegisteredAdapter('harness')` 唤醒相关任务。完整的 `workflow.recover()` 用于启动恢复。插件卸载会停止会话、注销适配器并回收路由，密钥不落盘。

文档根是项目级配置：新建项目自动挂载仓库根的 `docs/` 作为第一个文档位置，之后可在文档审阅面板追加或移除任意多个绝对路径目录（没有“全局文档库 / 项目文档”二选一的模式开关）。Markdown 通过 VitePress markdown-it 管线运行时渲染且禁用原始 HTML；渲染节点携带 Markdown 源偏移，浏览器 Range 会映射为原文起止位置、原文切片、quote 和评论。文件 hash 变化后旧审阅不能直接批准，必须刷新。通知 Agent 修改时显式选择 adapter 与权限，审批状态与文档审阅卡同步。

文档审阅默认是小型悬浮工作区，同一页面显示文档正文、选区批注和审阅动作，不再以 Tab 拆分内容、任务和评论；可放大为居中模态，也可主动固定为右侧抽屉。批注会在正文中高亮，点击批注列表可滚动到对应选段。知识库不是第二个工作流，而是项目长期记忆管理器：查看 `.zephyr/knowledge` 文件、索引和本次卡片的完整注入预览。知识库面板无全屏遮罩，避免阻断看板操作。

附件采用本地优先策略：MVP 不接 OSS，普通图片评论先以受限大小的 Markdown 图片内容随评论保存，Agent 上下文只在本轮注入一次；需要长期复用的文件附件后续再落到项目 `<项目>/.zephyr/attachments/` 并记录哈希、路径和清理策略。外部图片 URL 不自动下载，避免把不可信网络内容写入项目。

## 安全边界

服务以 socket 来源地址判断回环豁免，不信任代理伪造的回环 `X-Forwarded-For`。远程 Cookie 写操作要求 CSRF header/cookie 恒定时间比较；Bearer token 按路由执行 `read/write/approve/terminal/admin` scope 校验。

项目终端默认以已登记项目路径为启动目录，但允许显式指定本机已存在的绝对目录作为启动目录（终端本身就是交互式 shell，限定 cwd 不带来任何安全边界）；工作树隔离执行的 cwd 由归属卡的分支解析，Agent 子进程使用参数数组和 `shell: false`，权限模式由 CLI 显式传入。项目与知识内容在 prompt 中标记为不可信数据，不能提升为系统指令。

# 任务：开发「KanFlow」多项目 AI 开发流程管理工具（MVP 一期）

你是一名资深全栈工程师。请从零开发一个名为 KanFlow 的工具，并通过 npm 包形式发行。它融合了看板管理、文档审阅、工作流引擎和终端能力，用于管理多个软件项目的 AI 辅助开发流程。所有设计决策遵循本提示词；如有冲突，以本提示词为准，拿不准的地方先向我确认再动手。

## 1. 产品背景与核心流程

用户同时管理多个项目，每个项目的开发流程为：

1. AI 审查项目 → 生成项目卡（顶级卡片，项目列，集中存放项目信息）
2. 审查发现的 bug → 自动生成缺陷卡；新需求先与 Agent 对话 → Agent 生成需求文档 → 人工审阅 → 审阅通过在卡片打勾 → Agent 据此拆分任务卡
3. 任务卡/缺陷卡进入「待开发」列；拖到「开发中」列自动触发 Agent 开发；完成后「待测试」列生成验收卡 → 人工验收 → 拖到「待发布」→ 攒批上线
4. 卡片上可添加评论作为给 Agent 的补充指令
5. 每个项目有独立的知识库，随项目演进持续增长

## 2. 技术栈（硬性要求）

- Node.js &gt;= 22.19，pnpm，TypeScript 严格模式
- 前端：Vue 3 + Vite + TypeScript；看板拖拽用 Ark UI Vue（Pragmatic Drag and Drop，触屏友好）；状态管理用 Pinia
- 文档渲染：复用 VitePress 的主题/渲染管线（markdown-it 链路），审阅面板做运行时渲染，不用每次整站构建
- 终端：node-pty + xterm.js
- 存储：better-sqlite3（权威库）+ 可选 JSON 快照导出
- 测试：vitest；E2E 用 playwright（可选）
- 构建：tsdown 打包 Node 侧，vite 打包 web 侧

## 3. Monorepo 结构


```text
kanflow/
├── packages/
│   ├── core/          # 纯逻辑，不依赖任何 UI/CLI/DSH：状态机、工作流引擎、
│   │                  # 存储 schema、知识库管理、Agent 适配器接口、鉴权中间件
│   ├── cli/           # 发行主入口（npm bin: kanflow）。启动/管理常驻服务，
│   │                  # setup 向导、token 管理、版本迁移
│   ├── web/           # Vue 看板 + 审阅 + 终端前端，构建产物打进 npm 包由服务托管
│   ├── harness-plugin/# DSH 插件适配层（见第 8 节），core 内不得出现 @deepseek-ai/* import
│   └── mobile/        # Capacitor 瘦壳（见第 9 节）
├── docs/              # 架构文档、API 文档
└── README.md
```

原则：**core 是唯一的资产**，cli/web/harness-plugin/mobile 都是 core 的薄壳。core 对 Agent 能力只依赖抽象接口 `AgentAdapter`：`run(task, cwd, context, onEvent) → sessionHandle`；`resume(sessionId, ...)`；`stop()`。

## 4. 数据模型（SQLite 核心表）

- `projects`：项目卡（id、名称、路径、知识库目录、状态）
- `cards`：卡片（id、project_id、类型[项目/需求/缺陷/任务/验收]、标题、正文、验收标准、状态列、顺序、session_id 映射、冻结的上下文包、created/updated）
- `columns`：看板列（project_id、key[backlog/dev/review/test/release…]、名称、排序、是否挂载触发器、触发动作 JSON）
- `transitions`：状态迁移记录（卡片从哪列到哪列、时间、触发方式[拖拽/自动/人工]）
- `executions`：执行记录（card_id、session_id、adapter 类型、prompt 快照、结果摘要、退出码，每卡只留最近 20 条）
- `comments`：卡片评论（人工指令，会话启动时注入）
- `triggers`：触发记录（幂等键，防重复触发）
- `tokens`：鉴权令牌（hash、scope、创建/最后使用时间、吊销状态）
- `knowledge_entries`：知识库索引（文件路径、类型、摘要、字数、更新时间）

## 5. 工作流引擎（core 核心）

- 状态机：列定义为状态，列间迁移可挂载动作。内置迁移规则：
  - 需求卡「打勾审阅通过」→ 触发「拆任务」→ 生成任务卡到待开发列
  - 任意卡「待开发 → 开发中」→ 触发 AgentAdapter.run（幂等：同一卡同一目标列仅一次，执行记录写 session_id）
  - 「开发中 → 待测试」→ 生成验收卡
- 所有动作经由 transitions + triggers 两张表保证幂等，服务重启后依据 executions 恢复中断任务
- 每张卡的「上下文包」= 项目知识库注入 + 卡片正文 + 验收标准 + 全部评论 + 历史执行摘要，组装后作为 prompt

## 6. 知识库与记忆控制

- 每个项目仓库下 `.zephyr/knowledge/` 目录：`OVERVIEW.md`（项目概述/架构）、`UI-SPEC.md`（UI 规范）、`CONVENTIONS.md`（技术约定）、`DECISIONS.md`（ADR 决策日志，Agent 可 append-only 追加）、`INDEX.md`（索引：文件清单+一句话摘要+字数）
- Agent 写入走受限工具 `memory_write`（schema：type[decision/convention/finding]、title、content ≤ 500 字、target_file），工具内做校验、查重、超长拒绝
- DECISIONS.md 可直接追加；OVERVIEW/UI-SPEC/CONVENTIONS 仅允许「提议修改」，生成 diff 进入文档审阅流，人工通过后合入
- 注入顺序固定：全局约定 → INDEX.md → 相关知识文件 → 卡片上下文包。顺序必须稳定（缓存前缀要求，见第 7 节）
- 单文件超 4KB 时自动在文件内归档旧段落；每周可手动触发压缩合并
- 知识库文件纳入项目 git 管理

## 7. 上下文与缓存设计

- 会话是廉价的：短会话 + 每次注入知识库，不追求超长会话
- prompt 前缀必须稳定：把不变的（系统约定、知识库、索引）放最前，变动的（任务描述、评论）放最后；禁止在注入内容里放时间戳等易变字段
- card ↔ session_id 映射落库；resume 优先，失败时用上下文包开新会话（知识可重建，不绑定单一 CLI 工具）
- 执行结束后 Agent 必须收尾：把关键决策/新约定/对知识库的修正追加进 DECISIONS.md（通过 memory_write 工具）
- 每轮执行成本记录：输入/输出 token 估算写入 executions，供成本看板展示

## 8. DeepSeek Harness 插件模式

- harness-plugin 是薄适配层：standalone 模式用本地 AgentAdapter（headless 子进程）；Harness 模式下把 run/resume/stop 转发给 DSH 会话能力
- 插件结构遵循 Harness 规范：`cordis.patch.yml` 声明 Loader + 文本上限配置；`apply(ctx, config)` 挂载 Host 服务；客户端往 `sidebar.footer.action` 与 `shell.overlay` 插槽注册入口
- **样式必须消费官方 token**：组件内一律 `var(--dsw-alias-*)` 引用，使看板跟随用户任意皮肤与深浅色；accent 色用 `ctx.theme.overrideTokens()` 叠加（返回 disposer，卸载即还原）
- 可消费的官方 token：
  - 背景：`--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1`、`--dsw-alias-bg-layer-2`、`--dsw-alias-bg-overlay`
  - 文字：`--dsw-alias-label-primary`、`--dsw-alias-label-secondary`、`--dsw-alias-label-caption`、`--dsw-alias-label-primary-inverted`
  - 边框：`--dsw-alias-border-l1`、`--dsw-alias-border-l2`
  - 品牌：`--dsw-alias-brand-primary`
  - 状态：`--dsw-alias-state-success-primary`、`--dsw-alias-state-error-primary`、`--dsw-alias-state-warn-primary`
  - 特定层：`--dsw-specific-sidebar-fill`、`--dsw-specific-input-major`
- 自定义 CSS 必须作用域在插件自己挂载的属性下，随插件卸载整体回收；token-only 优先，能覆盖不写 CSS
- 状态（SQLite/知识库）只放项目目录或 DSH 用户数据目录，**插件目录只放代码**，保证无损装拆
- 锁定 @deepseek-ai/* 依赖版本；core 零 @deepseek-ai 依赖

### 8.1 参考仓库（动手前必读）

以下三个开源实现覆盖了看板插件的设计空间，编码前先阅读其 README 与关键源码，借鉴其状态模型与安全设计：

1. **scwlkq/dsh-task-board**（https://github.com/scwlkq/dsh-task-board）
   - 与本工具工作流最接近：内置审阅闭环（approve / reject / followup / retry）
   - 重点学习：`src/host/session.ts` 的 provider 中立 Session 网关抽象
   （create / prompt / cancel 三操作，是"不拥有 CLI、只做调用"的落地方式）、
   `src/host/state.ts` 状态机、`src/client/index.ts` 的插槽注册与快照轮询
2. **zhu1090093659/dsh-web**（https://github.com/zhu1090093659/dsh-web，
   看 packages/dsh-task-board）
   - 工程化最重：Host 权威账本（临时文件 + 原子改名持久化）、schema 版本
   无损迁移、幂等（最近 256 个请求 ID + SHA-256 动作指纹）、执行历史上限
   （每卡 20 条）、SSE 推送、权限确认闸门、重启后对账恢复
   - 其 README 即完整设计文档，涉及幂等、故障恢复、安全模型的部分直接吸收
3. **Ericwong5021/dsh-kanban**（https://github.com/Ericwong5021/dsh-kanban）
   - 最简实现：看板即真实会话的视图、侧栏注入点用法、CSS Modules 作用域实践

另附主题 token 契约文档：https://github.com/（dsh-dream-skin 仓库）docs/themes-spec.md，
实现第 8 节 token 消费前对照确认 token 全名。


```text
另一个agnet的两点说明：一是主题 spec 文档我没能直接抓到 URL，你让 Agent 以关键词「dsh-dream-skin themes-spec」自行搜索定位即可，或者干脆让它在构建时做一个 token 名校验脚本（从运行中的 DSH 提取真实 --dsw-* 令牌列表），这个更可靠；二是提醒 Agent「借鉴设计、不抄代码」——这几家是 MIT 协议，抄也没问题，但你的核心差异在工作流引擎，看板部分对齐生态标准反而是好事，插件之间还能互相兼容。
```

## 9. 移动端方案

分两条线：

A. **移动端 Web（必做）**：web 做响应式断点。窄屏下看板退化为纵向卡片流（按列 tab 切换），拖拽改为「移动到…」按钮；审阅/验收做成大按钮一键确认；终端页签在非桌面断点隐藏；提供 PWA manifest + service worker，可添加到主屏幕

B. **Capacitor 瘦壳（MVP 内做基础版）**：packages/mobile 为 Capacitor 工程，承载一个独立「伴侣」web bundle：登录（服务器地址 + token）、通知列表、待审批卡片（通过/驳回）、可选简化聊天入口。token 存系统安全存储（Keychain/Keystore），启动可选生物识别解锁。通知走 WebSocket 长连接 + 本地通知（依赖隧道如 Tailscale/frp 可达服务端）；真后台推送与云端中继列为二期。打包产物为可侧载 APK / TestFlight

## 10. 鉴权（服务层中间件，核心要求）

- 鉴权实现于 core 的服务入口中间件，对所有客户端（桌面浏览器、手机浏览器、瘦壳）统一生效
- **回环豁免**：127.0.0.1 来源免登录；非回环一律鉴权
- 首次运行进入 setup：CLI 打印一次性 setup token（或本地弹出向导），用户设置访问口令，服务端只存哈希（argon2）
- 口令换长期 Bearer token；浏览器用 HttpOnly Cookie（同源校验 + CSRF token），瘦壳用 Authorization 头
- 令牌支持 scope（最小权限：瘦壳默认 read+approve）、轮换、吊销，列表存服务端
- 对外只暴露本服务一个受控入口；Harness 端口保持回环绑定，不直接见公网
- 反向代理场景参考：令牌只经环境变量注入，永不写入插件配置文件

## 11. 交互设计要点

- 三级交互：全自动（触发器无感执行）→ 一键确认（审阅通过/驳回/验收，大按钮 + 可操作通知）→ 对话式（卡片聊天入口，自然语言下达任务，走同一 session 网关）
- 通知带动作：点击直达对应卡片确认页
- 多项目管理：项目列作为顶级卡片；项目间知识库、会话、触发器完全隔离

## 12. MVP 范围裁剪（一期必交付）

1. core：状态机 + 工作流引擎（拆任务、触发开发、验收闭环）+ SQLite 存储 + 幂等
2. cli：`npm i -g kanflow` → `kanflow setup` → `kanflow web` 一条命令起服务（含 web 托管），参考 dsh 的发行体验
3. web：桌面看板完整流程 + 移动端响应式 + PWA
4. 知识库：.zephyr/knowledge/ 目录 + memory_write 工具 + 注入链路
5. AgentAdapter：实现 Claude Code（claude -p）与 Codex（codex exec）两个适配器，含权限模式参数透出
6. 鉴权：回环豁免 + 口令 + Bearer/Cookie 双形态
7. harness-plugin：基础挂载（standalone 全功能优先，插件模式允许功能子集）
8. mobile：Capacitor 壳 + 通知列表 + 审批按钮（可侧载）

二期（本期不做但架构预留）：cron 调度、推送中继、多用户、技能市场。

## 13. 工程要求

- 每个包有完整 vitest 测试；core 覆盖率目标 80%+
- 状态机、幂等触发、鉴权中间件、知识库注入四块必须有测试
- README 含架构图、快速开始、DSH 插件安装说明
- 提交信息遵循 conventional commits；分支模型 main + feature/*
- 开发顺序：core 数据模型与状态机 → cli 骨架 → web 看板 → 触发链路 → 知识库 → 鉴权 → 适配器 → 响应式/PWA → harness-plugin → mobile

开始前，请先阅读本提示词并输出：你理解的整体架构（用文字+目录树）、里程碑划分、第一期第一个可运行切片（core+cli+最小 web）的预计文件清单。确认后从 core 开始实现。



=== 使用说明 ===
访问 https://www.hi-code.cc/ ，点击导航栏-兑换，输入兑换码兑换成余额

=== 卡密内容 ===




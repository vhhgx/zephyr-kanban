# 贡献指南（Contributing）

欢迎参与 `zephyr-kanban` 的开发与改进！所有向本仓库提交的代码与文档贡献默认按仓库根目录的 [Apache License 2.0](LICENSE) 授权。

## 环境要求

- Node.js `>= 22.19.0`
- pnpm `>= 10`
- Git

## 本地开发

```bash
pnpm install
pnpm dev
```

服务默认启动在 `http://127.0.0.1:4178`。提交 PR 前请确保全量校验通过：

```bash
pnpm check
```

## Monorepo 包结构

| 目录 | 包名 | 职责 |
| --- | --- | --- |
| `packages/core` | `@zephyr-kanban/core` | 状态机、工作流引擎、编排调度、SQLite 存储、知识库、鉴权与 `AgentAdapter` 契约 |
| `packages/cli` | `zephyr-kanban` | npm CLI 入口、Fastify HTTP/WS 服务、PTY 终端、各 CLI 适配器实现 |
| `packages/web` | `@zephyr-kanban/web` | Vue 3 看板、卡片详情、Diff 抽屉、运行组面板、文档审阅、知识库与 PWA |
| `packages/harness-plugin` | `@zephyr-kanban/harness-plugin` | DeepSeek Harness 插件桥接与 UI 挂载 |
| `packages/mobile` | `@zephyr-kanban/mobile` | Capacitor 移动端伴侣应用 |

## 如何新增一个 CLI Agent 适配器

所有外部 CLI 适配器均位于 `packages/cli/src/agents/`，并继承自 `ProcessAgentAdapter`：

1. 在 `packages/cli/src/agents/` 新增 `<name>-adapter.ts`，继承 `ProcessAgentAdapter` 并实现：
   - `type`、`permissionModes`、`defaultPermissionMode`、`silentModes`
   - `runInvocation(task, context)` 与 `resumeInvocation(sessionId, task, context)`
   - `parseSessionId(line)` 与 `parseStdoutFragments(line)`（若 CLI 支持思考流，可将思考片段标为 `stream: 'reasoning'`）
2. 在 `packages/cli/src/agents/model-catalog.ts` 中补充模型列举或预设与支持的思考强度档位。
3. 在 `packages/cli/src/commands/web.ts` 中注册该适配器，并在 `packages/web/src/agent-options.ts` 中补充显示名称与权限模式中文说明。
4. 在 `packages/cli/tests/agents.test.ts` 中补充单元测试并运行 `pnpm --filter zephyr-kanban test`。

## 提交规范

推荐使用约定式提交前缀（Conventional Commits），例如 `feat:`、`fix:`、`refactor:`、`docs:`、`style:`、`test:`、`chore:`。

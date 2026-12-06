# HTTP 与 WebSocket API

所有路径以服务同源地址为基准。回环访问免鉴权；非回环使用 HttpOnly Cookie + CSRF 或 Bearer token。

## 鉴权

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/auth/status` | 配置与认证状态 |
| POST | `/api/v1/auth/setup` | setup token 换初始密码与浏览器会话 |
| POST | `/api/v1/auth/login` | 密码登录 |
| POST | `/api/v1/auth/logout` | 吊销当前 Cookie 会话并清除 Cookie |
| GET/POST | `/api/v1/tokens` | 列出或创建 scoped token |
| POST | `/api/v1/tokens/:id/rotate` | 轮换 token |
| POST | `/api/v1/tokens/:id/revoke` | 吊销 token |

## 项目与卡片

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET/POST | `/api/v1/projects` | 项目列表或登记项目（登记时自动挂载 `<项目>/docs` 为第一个文档位置；目录建不出来则只登记项目、不挂文档根） |
| GET | `/api/v1/board` | 所有项目共用的全局看板快照 |
| GET | `/api/v1/projects/:id/board` | 项目看板快照与合法迁移矩阵 |
| POST | `/api/v1/projects/:id/review` | 按 Agent、权限和结构化范围幂等触发项目审查 |
| POST | `/api/v1/projects/:id/status` | 暂停、恢复或归档项目 |
| POST | `/api/v1/projects/:id/release` | 将项目待发布卡片作为一个批次上线 |
| GET | `/api/v1/projects/:id/executions` | 项目的最近执行记录 |
| POST | `/api/v1/cards` | 新建需求、缺陷、任务或验收卡 |
| GET/PATCH | `/api/v1/cards/:id` | 卡片详情或更新标题、正文、验收标准、优先级、标签、日期 |
| POST | `/api/v1/cards/:id/subtasks` | 新建子任务 |
| POST/PATCH/DELETE | `/api/v1/cards/:id/checklist/...` | 管理任意卡片的 Checklist |
| POST | `/api/v1/cards/:id/transitions` | 带 request ID 的状态迁移 |
| POST | `/api/v1/cards/:id/reorder` | 在全局状态列内持久化排序 |
| GET | `/api/v1/cards/archived` | 列出全部或指定项目的软归档卡片 |
| POST | `/api/v1/cards/:id/archive` | 软归档卡片并保留所有关联历史 |
| POST | `/api/v1/cards/:id/restore` | 将卡片恢复到原项目与状态列 |
| POST | `/api/v1/cards/:id/comments` | 添加 Agent 补充指令 |
| POST | `/api/v1/cards/:id/continue` | 继续对话或生成需求文档 |
| POST | `/api/v1/cards/:id/approve` | 审阅或验收通过 |
| POST | `/api/v1/cards/:id/reject` | 带返工意见驳回 |
| POST | `/api/v1/cards/:id/stop` | 停止当前执行 |

## 知识与通知

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/projects/:id/knowledge` | 知识索引 |
| GET | `/api/v1/projects/:id/knowledge/:file` | Markdown 与 VitePress 运行时 HTML |
| POST | `/api/v1/projects/:id/memory-write` | 校验并追加或生成审阅提案 |
| POST | `/api/v1/projects/:id/knowledge/compact` | 手动压缩知识文件 |
| POST | `/api/v1/markdown/render` | VitePress markdown-it 运行时渲染 |
| GET | `/api/v1/notifications` | 待审阅与待验收列表 |
| GET | `/api/v1/projects/:id/document-roots` | 文档位置与 Markdown 文件索引 |
| POST/DELETE | `/api/v1/projects/:id/document-roots/...` | 添加或删除文档位置 |
| POST | `/api/v1/projects/:id/document-reviews` | 为指定 Markdown 文件创建审阅实例和审阅卡 |
| GET | `/api/v1/document-reviews/:id` | 文档、VitePress HTML 与选区批注 |
| POST/PATCH | `/api/v1/document-reviews/:id/annotations/...` | 新增或解决锚定到原文偏移量的批注 |
| GET | `/api/v1/runtime` | Agent CLI 可用性、版本和权限模式 |
| GET | `/api/v1/admin/directories` | 管理员目录浏览器 |
| POST/DELETE | `/api/v1/internal/adapters/harness` | 回环 Harness bridge 注册、续租与注销；仅供插件 Host 使用 |

## WebSocket

- `/ws/terminal?projectId=...&cols=...&rows=...`：xterm 输入、输出和 resize frame；要求 `terminal` scope。
- 通知没有 WS 推送：桌面端通知面板打开期间每 5s 轮询 `GET /api/v1/notifications`；移动端按需拉取。
- `/ws/events?projectId=...`：项目执行、Agent 流式输出和看板变更；要求 `read` scope。

项目审查请求示例：

```json
{
  "requestId": "uuid",
  "adapterType": "codex",
  "permissionMode": "workspace-write",
  "reviewScope": ["architecture", "bugs", "dependencies", "tests"]
}
```

`transitions` 可附带 `beforeCardId`，用于跨列移动时指定目标卡片；同列排序使用 `reorder`。文档返修与卡片 `continue` 都接受 `adapterType`、`permissionMode`，从而显式选择 Codex、Claude Code、pi、opencode、Command Code、Kimi Code 或已注册适配器。未显式指定时按「卡片会话所属适配器 > 全局设置 defaultAdapter > 启动参数 --adapter」解析；`defaultAdapter` 通过 `PUT /api/v1/settings` 配置，保存后立即生效。

`transitions` 与 `continue` 还接受 `gitIsolation`（`none` | `worktree`）、`gitBranch`、`gitBase`、`gitGranularity`（`task` | `feature` | `document`）：`worktree` 表示在 `<项目>/.zephyr/worktrees/` 下创建分支工作树并在其中执行，分支名按维度归属锚点卡且返工时复用。

Git 相关路由：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/projects/:id/git-info` | `{ isRepo, currentBranch, defaultBase, devBranch }`，前端据此展示隔离选项 |
| GET | `/api/v1/projects/:id/worktrees` | 项目内已开启工作树（按分支去重，含归属卡） |
| POST | `/api/v1/cards/:id/git-attach` | 卡片加入已有分支（`{ branch }`；已关联分支的卡返回 409） |
| GET | `/api/v1/projects/:id/git-branches` | 本地分支列表与当前开发主分支 |
| POST | `/api/v1/projects/:id/git-branches` | 基于指定基线新建分支（`{ name, base? }`） |
| PUT | `/api/v1/projects/:id/dev-branch` | 设置 / 清除开发主分支（`{ devBranch: string \| null }`） |

`POST /api/v1/projects/:id/review` 支持多模型交叉审查：`adapterTypes`（2~3 个去重后的 adapter）与 `arbiterAdapter`（必须是其一）；批次内的审计与仲裁执行共享 `reviewBatchId`，只有仲裁结果裂变缺陷卡。

危险权限档（`bypassPermissions` / `danger-full-access` / `yolo`）仅回环请求或 admin scope 令牌可用，其余返回 403。

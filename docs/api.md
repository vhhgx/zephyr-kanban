# HTTP 与 WebSocket API

所有路径以服务同源地址为基准。回环访问免鉴权；非回环使用 HttpOnly Cookie + CSRF 或 Bearer token。

## 鉴权

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/auth/status` | 配置与认证状态 |
| POST | `/api/v1/auth/setup` | setup token 换初始密码与浏览器会话 |
| POST | `/api/v1/auth/login` | 密码登录 |
| POST | `/api/v1/auth/logout` | 清除 Cookie |
| GET/POST | `/api/v1/tokens` | 列出或创建 scoped token |
| POST | `/api/v1/tokens/:id/rotate` | 轮换 token |
| POST | `/api/v1/tokens/:id/revoke` | 吊销 token |

## 项目与卡片

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET/POST | `/api/v1/projects` | 项目列表或登记项目 |
| GET | `/api/v1/projects/:id/board` | 项目看板快照与合法迁移矩阵 |
| POST | `/api/v1/projects/:id/review` | 幂等触发项目审查 |
| POST | `/api/v1/cards` | 新建需求、缺陷、任务或验收卡 |
| GET | `/api/v1/cards/:id` | 卡片、评论和最近 20 次执行 |
| POST | `/api/v1/cards/:id/transitions` | 带 request ID 的状态迁移 |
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

## WebSocket

- `/ws/terminal?projectId=...&cols=...&rows=...`：xterm 输入、输出和 resize frame；要求 `terminal` scope。
- `/ws/notifications`：发送 `{ type: "notifications", notifications: [...] }` 快照；移动端可用 `bearer.<token>` 子协议认证。

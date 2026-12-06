# Security Policy

## 安全边界与使用须知

`zephyr-kanban` 是一款**本地优先（Local-First）**的 AI 开发工作流控制台，直接操作本机 Git 仓库、执行本地 CLI Agent 并提供受控 PTY 终端。使用前请务必了解以下安全边界：

1. **默认仅绑定回环地址（`127.0.0.1:4178`）**
   - 直接回环来源免登录，仅限本机浏览器访问，并强制校验 `Host` 为 `localhost` / `127.0.0.1` / `[::1]`（防 DNS Rebinding）。
   - 如需局域网或远程访问，请务必置于 HTTPS 反向代理之后，先执行 `zephyr-kanban setup` 设置访问口令，并使用 `zephyr-kanban token create` 签发最小权限（如 `read,approve`）的 Bearer Token。
   - **同机反向代理**：当反代转发携带 `X-Forwarded-For` / `X-Real-IP` / `Forwarded` 时，服务端会自动拒绝将其当作回环免登，强制走 Token / Cookie 鉴权；如使用自定义公开域名并需本机直连调试，可通过环境变量 `ZEPHYR_PUBLIC_HOST` 显式放行。
2. **Token Scope 权限矩阵与风险说明**

   | Scope | 能力 | 风险等级与建议 |
   | --- | --- | --- |
   | `read` | 读取项目、看板、卡片、知识库与文档 | 低：只读访问 |
   | `approve` | 审批待审阅文档与知识修改卡片 | 中：可推进工作流，适合移动端/远程伴侣端（推荐 `read,approve`） |
   | `write` | 修改卡片、提交评论、**触发本地 CLI Agent 执行** | **高：等价于在项目目录执行代码**，远程令牌请谨慎授予 |
   | `terminal` | 连接 `/ws/terminal` 打开或附着（按 `sessionId`）服务端托管 PTY 终端 | **严重：直接交互式 Shell 访问** |
   | `admin` | 管理访问令牌、注册项目、配置危险权限档与管理接口 | **严重：完全控制权** |

3. **权限档位风险提示**
   - 无沙箱或全自动权限档（如 `yolo`、`bypassPermissions`、`danger-full-access`）允许 Agent 直接读写文件并执行 Shell 命令。
   - 系统已对非回环来源与非管理员 Token 封禁此类危险权限档；在本机使用时，也建议开启 Git Worktree 隔离以便随时回滚。
4. **凭据、限速与数据保护**
   - 访问口令使用 Argon2id 哈希存储，API Token 仅保存 SHA-256 哈希，不落盘明文；`/api/v1/auth/login` 与 `/setup` 内置按来源 IP 的失败指数退避限速。
   - 请勿将 SQLite 数据库文件（`*.db` / `*.sqlite`）或 `.env` 提交到公开仓库。

## 报告安全漏洞

如果你发现了安全漏洞（例如路径穿越、命令注入、SSRF、越权访问或鉴权绕过）：

- **请勿**直接提交公开 Issue。
- 请通过 GitHub 仓库的 **Security → Report a vulnerability（Private Vulnerability Reporting）** 私下提交报告，或联系维护者。
- 请尽量提供复现步骤、影响范围与建议修复方式，我们会在确认后尽快响应并发布修复。

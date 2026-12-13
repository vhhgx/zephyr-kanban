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

## 多 Agent 协同

看板开发使用原有的 `POST /api/v1/cards/:id/transitions`。任务卡、缺陷卡或已拆分的功能卡从 `ready` 进入 `dev` 后，由引擎分诊并继续调度。功能卡下的任务随父卡移动。关闭全局编排开关后沿用原单 Agent 流程。

### 运行与控制

| 方法和路径 | 请求 | 成功响应 |
| --- | --- | --- |
| POST `/api/v1/cards/:id/orchestrate` | 手动调试入口，可传 `requestId`、布尔值 `planOnly` 和字符串 `goal` | HTTP 202，`{groupId}`。同卡相同请求重放，复用 ID 修改参数返回 409 |
| GET `/api/v1/run-groups/:id` | 路径中传组 ID | `{runGroup}`，包含 plan、executions、progress、status 和 verdict |
| POST `/api/v1/run-groups/:id/stop` | 空请求体 | `{stopped}`，取消未启动的步骤并停止指定组 |
| GET `/api/v1/collaboration?project=P&card=C` | 两个参数均可选，传卡片时须带项目 | config、overrides、cards、states、slots、adapters、templates、preferences、environment、profile、measurements |
| POST `/api/v1/collaboration/:action` | `{ids, text?, steps?}` | `{ids}`，后续进度从 states 读取 |
| GET `/api/v1/cards/:id/artifacts` | 卡片 ID | `{artifacts}`，最近 200 条记录按 ID 倒序，包括 kind、schema_version、group_id、execution_id、payload、created_at |
| POST `/api/v1/collaboration/cards/:id/preview` | 验收中的卡片 | `{path}`，临时 detached HEAD 检出 |

`action` 可取 `approve`、`reject`、`solo`、`answer`、`retry`、`cancel`。驳回和回答须传非空 text。控制动作需要 write 权限，批准、驳回和改为 Solo 还需要 approve 权限。验收卡的批准合并同样要求 write 和 approve，团队规范提案的批准要求 admin。仅 approve 支持多张卡，批量时不可改步骤。单卡批准时可传完整步骤数组，保持原键和 CLI，修改 instruction、scope、dependsOn 或 parallel。依赖步骤必须排在本步骤之前。C 级 CLI 写入必须经计划审批。

### 任务编辑

编辑成功后发送 board 事件。merge、split 和 dependencies 要求非空 `requestId`，相同正文重发会取回已保存的结果。客户端从 cards 读取 `updatedAt`，作为 `expectedUpdatedAt` 传回。更新并发冲突时重新读取卡片和依赖后再提交。

| 方法和路径 | 请求体 | 成功响应 |
| --- | --- | --- |
| PUT `/api/v1/cards/:id/dependencies` | `{requestId,expectedUpdatedAt,dependencies:[上游卡片ID]}`，传空数组解除依赖 | `{card,dependencies}` |
| POST `/api/v1/cards/merge` | `{requestId,primaryId,cardIds,expectedUpdatedAt:{卡片ID:时间戳}}` | `{card,criteria,dependencies}`，其余卡片归档 |
| POST `/api/v1/cards/:id/split` | `{requestId,expectedUpdatedAt,parts}` | `{cards}`，原卡归档，下游依赖改指新卡 |
| POST `/api/v1/cards/:id/suggest-split` | 空请求体 | `{parts}`，只读生成建议，等待用户确认 |
| POST `/api/v1/cards/:id/tasks` | 待开发功能卡传 `{expectedUpdatedAt,parts}` | `{cards}`，新卡挂在原功能卡下 |

parts 是数组。每项包含 title、body、criteria，可选 key、dependsOn、files。dependsOn 使用同一请求中其他项的 key。功能卡拆分还要求 reason 和 files，且每项至少有一条 command 或显式声明 `noAutomation: true`。拆分已有任务卡时，每条旧验收项至少有一条新项通过 inheritedFrom 引用。

```json
{
  "key": "backend",
  "title": "导出周报",
  "body": "增加导出逻辑并覆盖空记录",
  "reason": "可独立验证输出",
  "files": ["src/report.ts", "tests/report.test.ts"],
  "dependsOn": [],
  "criteria": [
    {"id":"AC-1","type":"command","check":"test","expect":"退出码为零","executable":true,"inheritedFrom":"AC-1"}
  ]
}
```

验收项 type 可取 command、api、ui、manual、equivalence、metric、permission。自动验证使用 package.json 已登记的脚本标识，例如 `test` 或 `packages/core/test`。不接受模型返回的任意 shell 命令。

错误响应为 `{error:{code,message,details?}}`。HTTP 409 常见原因有 card_running、cross_feature、has_branch、cycle_detected、conflict。未分配原验收项返回 HTTP 400 和 acceptance_unassigned。

### 配置与模板

以下路径均以 `/api/v1/collaboration` 为前缀。配置写入、模板写入、偏好确认、环境规则确认、评估及工作树维护仅限本机或管理员。

| 方法和路径 | 约定 |
| --- | --- |
| PUT `/config` | 替换当前层覆盖项，空对象恢复继承。查询参数 project 和 card 指定作用域，卡片层只支持 mode、approval、worktree 和 roles |
| PUT `/preferences` | 请求 `{preferences:[{title,level,tags,stack,content}]}`，level 为 hard 或 soft |
| POST `/projects/:id/probe` | 重新扫描项目及 CLI，返回 `{profile,environment}`，导出项目结构画像 |
| POST `/cards/:id/confirm-rule` | 确认本卡提出的环境规则，返回更新后的 CLI 环境信息 |
| POST `/projects/:id/clean` | `{path?,rebuild?}` 安全清理或重建槽位，返回最新列表 |
| GET / PUT `/templates/:name` | 可选 project。GET 返回 `{current,versions}`，PUT 传 `{body}` 追加版本，空正文恢复继承，历史正文可重新保存 |
| POST `/templates/:name/preview` | 传 `{cardId}`，返回 name、version、hash、prompt，包含引擎追加的协议 |

模板必须保留 `{{card.title}}`、`{{acceptance}}` 和 `{{context}}`。结构化输出、字段校验和引擎权限由服务端控制。运行时的模板哈希、CLI 能力、耗时和 token 统计见 execution 产物。未上报的读取文件数记为 null。

## 多仓库、联调与重构

卡片增加 `contract`、`integration`、`refactor`、`decision` 四种类型。创建或更新卡片时，`repoScope` 为当前项目的模块 ID 数组。单个写任务只能指定一个模块。卡片详情的 `moduleProgress` 逐项返回模块、仓库、负责人、分支、提交、阶段、验证结果和发布顺序。

管理操作统一使用 `POST /api/v1/admin/systems/:id/:action`。`:id` 是项目 ID，请求体为 JSON 对象，无参数时传 `{}`。所有操作限本机或管理员。以下动作名中的点号是路径的一部分。

| 动作 | 用法 |
| --- | --- |
| `state` | 返回 repos、modules、roles、plans、directory 和 location |
| `saveRepo`、`saveModule` | 登记或修改。仓库传 `{id?,name,path,devBranch?,isPrimary?,pool?}`，模块传 `{id?,repoId,name,subPath,role,owners?,adapter?,model?}` |
| `owners`、`location` | 前者传 `{repoId}` 读取 CODEOWNERS，后者传 `{location}`，值为 primary、local 或仓库 ID |
| `removeRepo`、`removeModule` | 传 `{id}` 解除登记，保留磁盘文件 |
| `impact`、`split` | 前者传 `{modules}` 返回受影响模块 ID。后者传 `{featureId,modules,providerId?,contract?,migration?}` 生成计划，返回 featureId、modules、cardIds 和 releaseOrder |
| `start`、`integrate` | 前者传功能卡 `{cardId}` 启动计划。后者传联调卡 `{cardId,mode?}`，可临时指定 local、remote 或 hybrid |
| `attribute`、`rework` | 前者传 `{featureId,evidence?}` 返回责任模块和返工建议。后者传 `{featureId,moduleId,feedback}` 创建待开发任务，更新联调依赖 |
| `integration.*` | state、detect、propose、trial、adopt、discover、enrich、topology、impact、baseline、history、compare、exception、client、bindMobile、consumers、library、config、run、cancel |
| `refactor.conventions.*` | scan、template、compare、trial、propose、sync、plan、install。提案通过卡片审批接口处理 |
| `refactor.*` | state、settings、diagnose、draft、start、approve、freeze、sample、suggestCodemod、codemod、triage、launch、finalize |
| `regression.*` | state、baseline、compare、freeze、retire。按 moduleId 读取测试产物，冻结与停用需携带 baselineId |

技术栈试运行传 `{moduleId,profile}`。试运行成功后使用返回的 fingerprint 调用 `integration.adopt`，传 `{moduleId,fingerprint}`。远程联调需先通过 `integration.config` 提交 `{config,testOnly:true}`。版本未匹配时返回 waiting，详情见[使用说明](design/multi-repo-implementation.md)。

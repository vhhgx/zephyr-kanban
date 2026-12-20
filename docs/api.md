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
| GET/POST | `/api/v1/projects` | 项目列表含可选的 `moduleOptions`，每项包含模块 ID、仓库 ID、名称、路径与开发分支。登记项目（登记时自动挂载 `<项目>/docs` 为第一个文档位置；目录建不出来则只登记项目、不挂文档根） |
| GET | `/api/v1/board` | 包含所有活动项目、未分配卡片和两种模式的全局快照。`pendingAnswers` 单独列出待回答卡片，包含子任务，供网页顶栏和通知使用 |
| GET | `/api/v1/projects/:id/board` | 项目看板快照与合法迁移矩阵 |
| GET | `/api/v1/projects/overview` | 跨项目 Git 总览，返回 `{checkedAt, projects}`。按项目、仓库、工作目录分层，含关联卡片摘要。只读，不切换分支 |
| POST | `/api/v1/projects/:id/review-fixes` | 选择同项目的待开发审查缺陷，启动一个修复批次，返回 `{ card }` |
| POST | `/api/v1/projects/:id/review` | 按 Agent、权限和结构化范围幂等触发项目审查 |
| POST | `/api/v1/projects/:id/status` | 暂停、恢复或归档项目 |
| POST | `/api/v1/projects/:id/release` | 将项目待发布卡片作为一个批次上线 |
| GET | `/api/v1/projects/:id/executions` | 项目的最近执行记录 |
| POST | `/api/v1/cards` | 新建卡片。`projectId` 可省略或为 `null`，`mode` 为 `development`（默认）或 `work` |
| PUT | `/api/v1/cards/:id/project` | 传 `{projectId, expectedUpdatedAt}` 分配项目或显式传 `projectId: null` 取消归属。详情中的 `canAssign` 表示可调整 |
| POST | `/api/v1/cards/:id/board-action` | 传 `{action, expectedUpdatedAt, adapterType?}`，返回 `{card, message, todos?}` |
| GET/PATCH | `/api/v1/cards/:id` | 卡片详情含 `canSetScope`。可更新标题、正文、验收标准、优先级、标签、日期。调整模块时传 `{repoScope: [模块 ID], expectedUpdatedAt}`，清除时传空数组。版本冲突返回 409 |
| POST | `/api/v1/cards/:id/subtasks` | 新建子任务 |
| POST/PATCH/DELETE | `/api/v1/cards/:id/checklist/...` | 管理任意卡片的 Checklist |
| POST | `/api/v1/cards/:id/transitions` | 带 request ID 的状态迁移 |
| POST | `/api/v1/cards/:id/reorder` | 在全局状态列内持久化排序 |
| GET | `/api/v1/cards/archived` | 列出全部或指定项目的软归档卡片 |
| POST | `/api/v1/cards/:id/archive` | 软归档卡片并保留所有关联历史 |
| POST | `/api/v1/cards/:id/restore` | 将卡片恢复到原项目与状态列 |
| POST | `/api/v1/cards/:id/comments` | 添加 Agent 补充指令 |
| POST | `/api/v1/cards/:id/continue` | 继续对话或生成需求文档 |
| GET | `/api/v1/cards/:id/delivery` | 获取验收或待合并卡的 `{plan}`。区分 `direct`、`branch`、`legacy` 和无合并信息的 `null` |
| POST | `/api/v1/cards/:id/approve/trial` | 为验收卡记录本次试用，返回 `{receipt}`。不流转卡片、不执行合并 |
| POST | `/api/v1/cards/:id/approve` | 审阅或验收通过。带有 `plan.trial` 的验收卡须先记录试用。独立分支的验收卡可随 `requestId` 提交预览的 `merge` |
| POST | `/api/v1/cards/:id/approve/merge` | 对处于 `awaiting_merge` 的来源卡提交 `{merge}`。成功表示已开始验证，结果以卡片阶段为准 |
| POST | `/api/v1/cards/:id/approve/reopen` | 新提交仍包含原验收版本时，用 `{previousOid, sourceOid}` 撤销旧结论并恢复验收卡 |
| POST | `/api/v1/cards/:id/reject` | 带 `requestId`、`feedback` 驳回验收。可传本批次内唯一的 `targetCardId` 指定返工对象 |
| POST | `/api/v1/cards/:id/stop` | 停止当前执行 |

### 看板级卡片与单项复查

- 未分配开发卡可在需求池与待开发之间整理，开发和项目审阅需要项目归属。独立的未分配需求在外部完成后可通过 `transitions` 手动从 `backlog` 或 `ready` 进入 `test`，验收后归档或退回 `backlog`，不创建项目任务。普通创建和重新分配都不会读取筛选条件或最近使用的项目。卡号在所属范围内唯一，重新分配遇到冲突时以原卡 ID 追踪。
- 工作目标为 `mode: "work", type: "requirement"`，Todo 为 `mode: "work", type: "task"`。工作流沿用列键，显示名见[看板说明](board.md)。`draft` 分析目标并送审，审阅后用 `split` 确认并调用助手拆解，或用 `checklist` 按 Markdown 待办拆解。生成的 Todo 通过 `sourceCardId` 指向目标。状态变更不触发开发任务。
- `recheck` 只接受来源为同项目项目卡的待开发或空闲开发中缺陷。以新只读会话核对原问题，证据与当前仓库状态一致时送测并建立验收卡。正常拖拽不开放待开发直接跳到待测试。
- `expectedUpdatedAt` 取操作前卡片的 `updatedAt`。并发变更返回 409。助手执行期间可以使用现有的停止执行接口，重启后不会自动重放。

## 备忘

备忘单独保存。`GET /api/v1/board` 的 `cards` 不含备忘，`recentMemos` 只包含最近 24 小时创建且未归档的备忘 ID、标题和创建时间。创建卡片时提交 `type: "memo"` 会收到迁移提示。

| 方法和路径 | 请求 | 结果 |
| --- | --- | --- |
| GET `/api/v1/memos` | 无 | `{memos}`，含归档，置顶优先、更新时间倒序 |
| GET `/api/v1/memos/:id` | 无 | `{memo}` |
| POST `/api/v1/memos` | `{requestId,draft}` | HTTP 201，`{memo}`。以请求编号防止重复保存 |
| PUT `/api/v1/memos/:id` | `{version,draft}` | `{memo}`，标题或正文变动后清除过期摘要 |
| POST `/api/v1/memos/:id/archive` | `{version,archived}` | `true` 归档，`false` 恢复，返回 `{memo}` |
| POST `/api/v1/memos/:id/analyze` | `{version}` | 主动调用备忘整理，返回带摘要的 `{memo}`。只补充空清单 |
| POST `/api/v1/memos/:id/convert` | `{version,mode}` | `development` 进入需求池，`work` 进入工作池。返回 `{memo}`，`convertedCard` 指向关联卡 |

`draft` 包含 `projectId`（全局为 `null`）、`title`、`body`、`pinned` 和 `checklist`。清单项包含 `title` 和 `completed`，也可以传 `status`。标题、正文和清单中至少一项有内容。版本过期返回 409，客户端应保留输入。转换时复制正文及清单快照，重复请求只返回原关联。新需求详情的 `sourceMemo` 提供来源。迁移后的 `legacyCardId` 可用于只读查看历史。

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
| GET | `/api/v1/runtime` | Agent CLI 可用性、版本和权限模式。`supportsBoardAnalysis` 表示支持只读复查与工作文档分析。`assistantMemoryIsolation` 表示本机支持按对话轮次限制进程组内存 |
| GET | `/api/v1/runtime/assistant-memory?adapterType=codex` | 需求面板写入卡片或评论前的即时检查。成功返回 `{ "ok": true }`，内存不足返回 409。该检查不预占额度 |
| GET | `/api/v1/admin/directories` | 管理员目录浏览器 |
| POST/DELETE | `/api/v1/internal/adapters/harness` | 回环 Harness bridge 注册、续租与注销；仅供插件 Host 使用 |

## 全局助手与审查卡

### AI 助手内存保护

- `GET /api/v1/settings` 的 `settings.assistantMemory` 包含 `enabled`、`reserveMB` 和 `maxMB`。默认开启，系统预留按主机容量调整（256 至 3072 MiB），每轮最多 6144 MiB。本机或管理员可通过 `PUT /api/v1/settings` 一起提交这三个字段。两项容量均为整数，最小值分别为 256 和 512 MiB，最大值均为 1048576 MiB。变更从下一轮生效。
- 本地 CLI 启动全局对话、续聊、卡片对话和需求整理时，用当前可用内存减去系统预留和其他活跃对话未用的额度，再与单轮上限取较小值。低于 512 MiB 时暂不启动。全局对话在写入用户消息前返回 409，排队的卡片对话在实际启动时会再次检查。
- 支持用户级 systemd 和 cgroup v2 内存控制的 Linux 主机将每轮 CLI 及其子进程放入独立限额组，禁止该组使用交换空间。超限时本轮可能被停止，已经写入磁盘的文件会保留。其他主机仅做启动检查。预留按启动时的可用量计算，无法限制其他程序、已在运行的共享服务或外部代理。

### 对话与建卡

- `GET /api/v1/requirement-sessions/:id/messages/:messageId/features` 解析指定助手回复中的功能清单，返回原文版本 `revision`、可编辑功能点 `features` 和已建卡记录 `links`。只读取本条正文，不调用模型。标题、编号、列表和表格可用于分项，无法分项的正文可手动整理。
- `POST /api/v1/requirement-sessions/:id/messages/:messageId/features` 提交预览的 `revision`、归属 `projectId`（未分配传 `null`）和勾选的 `features`。每项含稳定的 `key`、`title`、`body`、`acceptanceCriteria` 和 `priority`。手动补充项使用独立键。一次创建 1 至 50 张待开发功能卡，返回 `created` 和 `links`。同条回复在同一归属下按键和标题去重，原文已变返回 409，任一项校验失败则整批回滚。创建时不启动开发。之后拖入开发中时，有子任务就按子任务调度，没有子任务就执行该功能卡。
- 回复下方选择的项目仅用于这条回复的需求卡、功能卡、审查卡和备忘。通过 `reviewMessageId` 指定审计原文时，`projectId` 指定审查卡的归属，保留当前对话的项目和 CLI 会话。
- `POST /api/v1/requirement-sessions/:id/run` 在 `content` 之外可携带 `projectId`、`boardMode` 和 `reviewMessageId`。在开发看板传入同一对话内的审计回复 ID，服务会单独进行只读提取，保留原 CLI 对话。此时不接受附件或工作模式。返回 `202` 后通过会话事件查看结果。
- `GET /api/v1/requirement-sessions/:id` 返回 `running`、当前 `turn` 和历史 `messages`。建卡回执的 `channel` 为 `review_receipt`。回执链接使用卡片 ID 定位，卡号只用于展示。相同项目和相同审计原文的重复请求复用首次结果。
- `/ws/events?sessionId=...` 先返回 `session_snapshot`，再推送会话事件。`turn.activities` 和历史回复的 `progress.activities` 中，`answerOffset` 是操作开始时在正文中的 UTF-16 偏移。支持命令事件的适配器会按操作 ID 合并开始和结束信息。命令、输出摘要和退出码仅对具备终端访问权限的请求返回。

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

批量修复需要启用协同编排。将项目审查缺陷按执行顺序放入 `members`，使用看板快照中的卡片 ID 和更新时间。

```json
{
  "requestId": "uuid",
  "adapterType": "codex",
  "permissionMode": "workspace-write",
  "mode": "shared",
  "members": [{ "id": "bug-id", "updatedAt": 1798012345678 }]
}
```

- `direct` 串行修改当前目录，Git 项目还要传入 `currentBranch`。分支变化会暂停执行。
- `shared` 让整批共用一个分支和工作树，按所选顺序修复。`independent` 为每项分配分支和工作树，按并发上限执行，再汇入批次分支。
- 隔离模式用 `gitBase` 选择当前、默认开发或共同审查分支作为合并目标。`startFrom` 可取 `target` 或 `review`。提交请求时固定起点的提交 ID。选择审查版本时，必须有共同的干净审查提交且目标分支已包含该提交。
- 串行批次一次只写一项。某项失败、待回答或待审批时，默认跳过依赖它或与它修改相同文件的项，继续执行可独立修复的项。没有定位信息的新项可以先做只读规划，写入前按计划范围再次检查冲突。将 `batchFailure` 设为 `pause` 可暂停整批新任务。整批验收仍须所有成员通过。
- 当前目录模式下，若 `node --test` 的完整报告能把所有失败用例明确定位到同批其他暂停项修改的测试文件，当前项保留进度，等待相关项验证通过后自动复验。混合失败、归属不清或本项也修改了该测试时，走原有失败处理。缺少 `TEST_DATABASE_URL` 会提示配置独立测试库。
- `testScope` 控制验收要求增改测试时的写入范围。默认 `related` 允许相关新测试、同名测试和同一包内直接导入本步源码的 JS / TS 测试。`modules` 或 `features` 下还会检查与目录名称完全相同的集成测试，例如 `modules/sync/service.ts` 对应同目录的 `sync.integration.test.ts`。关联关系以开工前的文件为准。`named` 仅允许相关新测试和同名测试，`new` 仅允许相关新测试，`ask` 要求确认额外测试，`strict` 严格执行计划。自动纳入仍受敏感路径、文件上限、步骤冲突和已审批范围限制。
- 待开发审查缺陷的 `reviewFixCheck` 给出 `subtaskCount`、可选的限制原因 `reason` 和审查版本 `review`。符合条件的普通子任务留在原缺陷下。服务端在事务内复查资格。
- 同批卡片的项目、模块范围和版本须一致。已有分支或工作树、卡片已变更或选项无效时，整批启动失败。相同请求重复提交会返回同一张批次卡。
- 看板卡片上的 `reviewFix.members` 提供原始卡片和各自的执行状态，`taskProgress` 汇总验证进度。待回答、审批和重试使用成员 ID，整批验证通过后只生成一张验收卡。

`transitions` 可附带 `beforeCardId`，用于跨列移动时指定目标卡片；同列排序使用 `reorder`。文档返修与卡片 `continue` 都接受 `adapterType`、`permissionMode`，从而显式选择 Codex、Claude Code、pi、opencode、Command Code、Kimi Code 或已注册适配器。未显式指定时按「卡片会话所属适配器 > 全局设置 defaultAdapter > 启动参数 --adapter」解析；`defaultAdapter` 通过 `PUT /api/v1/settings` 配置，保存后立即生效。

`transitions` 与 `continue` 还接受 `gitIsolation`（`none` | `worktree`）、`gitBranch`、`gitBase`、`gitGranularity`（`task` | `feature` | `document`）。显式传 `none` 在项目当前分支执行，排队和恢复时校验分支名。省略隔离选项时沿用既有绑定和协同策略。`worktree` 表示在 `<项目>/.zephyr/worktrees/` 下创建分支工作树并在其中执行，分支名按维度归属锚点卡且返工时复用。

### 项目启动器

启动器的读取、配置和启停均使用 `terminal` 权限。下表中 `:id` 是项目 ID，可用 `repoId` 查询参数选择该项目登记的其他仓库。配置、动作、移除检出和日志接口使用 `workspaceId` 查询参数选择目录，省略时使用主目录 `primary`。工作树 ID 从 `workspaces` 或 `previews` 取得，不接受目录路径。开发账号只在浏览器中管理，没有服务端接口。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/launcher` | 返回 `{services}`，传 `catalog=1` 时另含各仓库有效服务数量 `counts` |
| GET | `/api/v1/launcher/:id/workspaces` | 返回 `{workspaces}`，每项给出 `id`、实际目录、分支、`head`、用途及可选的 `blocked`、`dirty`、`stale`、`selection` |
| GET | `/api/v1/launcher/:id` | 返回当前 `workspace`、`services`、`suggestions`、`custom`、`inherited`，以及可能的安装步骤 `install`、配置问题 `problem` 和提示 `hint` |
| PUT | `/api/v1/launcher/:id` | 保存 `{services}`，或用 `{reset:true}` 恢复该目录的自动识别。所选目录有服务运行时返回 409 |
| POST | `/api/v1/launcher/:id/previews` | 使用与 `git/rehearse` 相同的请求体，创建或复用无改动的独立检出，返回 `{workspace}`。不移动分支，不启动服务 |
| POST | `/api/v1/launcher/:id/remove-preview` | 传 `{expectedHead}`，只移除服务已停止、未锁定且版本未变的干净启动器检出 |
| POST | `/api/v1/launcher/:id/actions` | `{action,serviceId?,expectedHead?,expectedBranch?,expectedEdits?,exact?,prepare?}`。动作取 `start`、`stop` 或 `restart`，省略服务 ID 时控制所选目录，返回本仓库所有目录的 `{services}` |
| GET | `/api/v1/launcher/:id/output` | 传 `serviceId` 及上次的 `cursor`、`startedAt`。返回 `{status,cursor,reset,output}`。`reset` 为真时替换当前文本，下一次传 `status.startedAt` |

在非主目录启动或重启必须传 `expectedHead`。按确切版本启动时同时传 `exact:true` 和 `expectedBranch`（游离检出传 `null`），拒绝有本地改动、来源已更新或目标不匹配的版本。显式传 `{action:"start",prepare:true}` 会先执行服务端按锁文件生成的安装步骤，安装日志的 `serviceId` 为 `@install`。停止与读取日志不依赖工作树仍存在。

配置中每项包含唯一的 `id`、名称 `name`、相对目录 `directory`、单条启动命令 `command`、`portMode`（`auto`、`vite`、`env`、`project`）和 `port`（null 或 1024 到 65535 的整数）。每个运行目录可配 1 到 8 项。状态列表只反映当前服务端进程管理的服务。详见[启动器使用说明](project-overview.md)。

### 验收与合并

关联开发任务的项目验收卡通过 `GET /api/v1/cards/:id/delivery` 取得 `plan.trial`。按 `mode` 选择启动目录。独立分支（`branch`）用 `branch` 和 `head` 生成独立检出，也可使用包含该分支对应提交的联合验收版。主目录（`direct`）或既有工作树（`worktree`）按 `path` 匹配目录，启动时附上 `expectedBranch` 和 `expectedEdits`，分别取自 `trial.branch` 和 `trial.fingerprint`。

核对 `trial.checks` 后向验收卡的 `approve/trial` 提交当前 `trial.version` 和试用信息。两种方式均需要审批和写权限。

- `{version,method:"launcher",workspaceId,serviceId,startedAt}` 中的运行信息来自 `GET /api/v1/launcher`。使用 `service.workspace.id`、`service.serviceId`、`service.startedAt`。服务端复核正在运行的服务及其检出，排除安装和纯构建。
- `{version,method:"external",note}` 中的说明去除首尾空白后需有 1 到 1000 个字符。仅全局设置 `acceptancePolicy:"guided"`（默认）允许此方式，`"launcher"` 要求通过启动器试用。

只有当前版本已有有效的 `trial.receipt` 时才可调用 `approve` 通过验收。试用不通过仍可直接驳回。版本过期或服务不匹配会返回 409，请刷新并核对实际版本。文档审阅、知识库审阅和计划审批不使用本流程。

独立分支的 `merge` 取自 `plan.choice`。保留服务端给出的 `source`、`target`、`sourceOid` 和 `targetOid`，仅可调整 `timing`（`on-acceptance` 或 `manual`）、`method`（`rebase-merge` 或 `ff-only`）和 `cleanup`（`keep` 或 `delete`）。设置中的 `branchMerge` 仅包含后三项。目标或提交变化后需要重新获取预览。直接开发的验收卡不传 `merge`。验收、延后合并和重开验收均要求审批与写权限。

### 仓库与 Git

`/api/v1/projects/:id/git` 及其子路径支持查询参数 `repoId`。从项目仓库列表取得 ID，在预览和操作时传入同一个 ID。省略参数时沿用项目登记目录。传入未知仓库或其他项目的仓库会返回 404。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/projects/:id/repositories` | 返回 `{repos}`，加 `?status=1` 返回本地分支和改动摘要，不访问远端 |
| GET | `/api/v1/projects/:id/git` | 实时项目 Git 快照，非仓库返回 `{ repo: null }` |
| GET | `/api/v1/projects/:id/git/history` | 按 `ref`、`exclude`、`author`、`search` 筛选，每页 50 条，`offset` 为跳过的数量 |
| GET | `/api/v1/projects/:id/git/compare` | `source` 和 `target` 使用完整 ref，返回合并预检、提交、代码差异及两端 OID |
| POST | `/api/v1/projects/:id/git/rehearse` | 传 `{target,sources}`，每项是本地分支 `{name,oid}`，来源最多 32 条且不重复。按顺序返回 `{target,steps,impact?}`，步骤状态为 `included`、`covered`、`ready`、`conflict` 或 `skipped`。不写入分支或工作区 |
| GET | `/api/v1/projects/:id/git/stash-check` | 查询参数 `oid` 是 Stash 完整提交号。返回按当前 HEAD 评估的 `{checks,collisions,warning?}`，区分共同修改、恢复冲突和未跟踪文件重名 |
| GET | `/api/v1/projects/:id/git/patch` | `kind` 取 `staged`、`unstaged` 时传 `path`，取 `commit`、`stash` 时传 `oid` |
| POST | `/api/v1/projects/:id/git/actions` | 传 `{ version, action }`，成功返回 `{ ok: true }` |
| POST | `/api/v1/projects/:id/git/message` | 传 `{ version }`，使用默认只读 Agent 根据暂存差异生成 `{ message, truncated }` |
| GET | `/api/v1/projects/:id/git-info?repoId=…` | `{ isRepo, currentBranch, defaultBase, devBranch }`，前端据此展示隔离选项 |
| GET | `/api/v1/projects/:id/worktrees` | 可传 `?cardId=...` 按卡片所属仓库列出可复用工作树，手动建树尚未关联卡片时 `cardId` 为 `null` |
| POST | `/api/v1/cards/:id/git-attach` | 卡片加入已有分支（`{ branch }`；已关联分支的卡返回 409） |
| GET | `/api/v1/projects/:id/git-branches` | 本地分支列表与当前开发主分支 |
| POST | `/api/v1/projects/:id/git-branches` | 基于指定基线新建分支（`{ name, base? }`） |
| PUT | `/api/v1/projects/:id/dev-branch` | 设置 / 清除开发主分支（`{ devBranch: string \| null }`） |

管理窗口从 `repo.version` 获取操作版本。每次写入后重新读取快照。若仓库已变化或操作与当前状态冲突，服务返回 409，请先检查最新状态再决定是否重试。合并操作还需传回预览中的 `sourceOid` 和 `targetOid`。添加、修改、移除远程仓库及删除远程分支限回环或管理员调用。完整的动作参数见 [GitAction](../packages/core/src/domain/git-manager.ts)。

`POST /api/v1/projects/:id/review` 支持多模型交叉审查：`adapterTypes`（2~3 个去重后的 adapter）与 `arbiterAdapter`（必须是其一）；批次内的审计与仲裁执行共享 `reviewBatchId`，只有仲裁结果裂变缺陷卡。

危险权限档（`bypassPermissions` / `danger-full-access` / `yolo`）仅回环请求或 admin scope 令牌可用，其余返回 403。

## 多 Agent 协同

看板开发使用原有的 `POST /api/v1/cards/:id/transitions`。任务卡、缺陷卡或已拆分的功能卡从 `ready` 进入 `dev` 后，由引擎分诊并继续调度。功能卡下的任务随父卡移动。关闭全局编排开关后，无模块范围的开发卡沿用原单 Agent 流程。按模块开发需先启用编排。

### 运行与控制

| 方法和路径 | 请求 | 成功响应 |
| --- | --- | --- |
| POST `/api/v1/cards/:id/orchestrate` | 手动调试入口，可传 `requestId`、布尔值 `planOnly` 和字符串 `goal` | HTTP 202，`{groupId}`。同卡相同请求重放，复用 ID 修改参数返回 409 |
| GET `/api/v1/run-groups/:id` | 路径中传组 ID | `{runGroup}`，包含 plan、executions、progress、status 和 verdict |
| POST `/api/v1/run-groups/:id/stop` | 空请求体 | `{stopped}`，取消未启动的步骤并停止指定组 |
| GET `/api/v1/collaboration?project=P&card=C` | 两个参数均可选，传卡片时须带项目 | config、overrides、cards、states、slots、adapters、templates、preferences、environment、profile、measurements |
| POST `/api/v1/collaboration/:action` | `{ids, text?, steps?, expectedSince?}` | `{ids}`，后续进度从 states 读取 |
| GET `/api/v1/cards/:id/artifacts` | 卡片 ID | `{artifacts}`，最近 200 条记录按 ID 倒序，包括 kind、schema_version、group_id、execution_id、payload、created_at |
| POST `/api/v1/collaboration/cards/:id/preview` | 验收中的卡片 | `{path}`，临时 detached HEAD 检出 |

`action` 可取 `approve`、`reject`、`solo`、`answer`、`retry`、`cancel`。驳回和回答须传非空 text。控制动作需要 write 权限，批准、驳回和改为 Solo 还需要 approve 权限。验收卡的批准合并同样要求 write 和 approve，团队规范提案的批准要求 admin。仅 approve 支持多张卡，批量时不可改步骤。单卡批准时可传完整步骤数组，保持原键和 CLI，修改 instruction、scope、dependsOn 或 parallel。依赖步骤必须排在本步骤之前。C 级 CLI 写入必须经计划审批。

当 `GET /api/v1/cards/:id` 返回的 `collaborationState.phase` 为 `awaiting_answer` 时，同一对象中的 `question` 是问题正文，`options` 是可选答案数组，`since` 是本轮提问时间。调用 `POST /api/v1/collaboration/answer` 时，传入单个卡片 ID 组成的 `ids` 数组与回答 `text`。建议将 `since` 作为 `expectedSince` 一并提交，问题已变更或已处理时服务会返回 409。

Lead 串行步骤申请补充 Markdown 文档时，可在阻塞型实现问题中提供 `scopeFiles`，内容为新增文档的仓库相对路径数组。符合文件范围和数量限制的申请会进入 `awaiting_approval`。`pendingPlan.extraFiles` 列出本次新增文件。审批前保留原写入范围，仅回答文本不会扩大授权。其他业务问题仍通过 `awaiting_answer` 处理。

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
| GET `/config` | 返回合并后的配置。可传 project 和 card 指定作用域，省略时读取全局配置 |
| PATCH `/config` | 仅更新传入的全局字段，返回生效配置。见[批次与验收策略](project-overview.md) |
| PUT `/config` | 替换当前层覆盖项，空对象恢复继承。查询参数 project 和 card 指定作用域，卡片层只支持 mode、approval、worktree、roles 和 maxFiles |
| PUT `/preferences` | 请求 `{preferences:[{title,level,tags,stack,content}]}`，level 为 hard 或 soft |
| POST `/projects/:id/probe` | 重新扫描项目及 CLI，返回 `{profile,environment}`，导出项目结构画像 |
| POST `/cards/:id/confirm-rule` | 确认本卡提出的环境规则，返回更新后的 CLI 环境信息 |
| POST `/projects/:id/clean` | `{path?,rebuild?}` 安全清理或重建槽位，返回最新列表 |
| GET / PUT `/templates/:name` | 可选 project。GET 返回 `{current,versions}`，PUT 传 `{body}` 追加版本，空正文恢复继承，历史正文可重新保存 |
| POST `/templates/:name/preview` | 传 `{cardId}`，返回 name、version、hash、prompt，包含引擎追加的协议 |

批次验收支持以下项目配置。写入时注意保留同层的其他覆盖项。

- `reviewOverview` 控制审查附带的概览提案。默认 `when-clear` 在同项目已有待审阅的概览时跳过，`each` 每次提议并沿用内容去重，`off` 关闭自动提案。手动提交的知识修改不受影响。
- `pendingTestFiles` 仅在共享分支且 `batchFailure` 为 `continue` 时生效。默认 `recheck` 允许在未写入的待审批计划之前串行修改共用的非敏感测试文件，实际变更后重新核对计划。手动重试保留了临时提交的返工任务时，只有原范围、实际改动和检查点都记录的同一个测试文件才能继续复用。可选 `reserve` 等待审批。
- `maxFiles` 控制单卡计划按路径去重后的文件上限。自动返工开启且次数上限大于零时，超限计划会先只读复核一次。范围仍过大时保留 `scope_limit` 记录，包含 `limit`、`files` 和 `attempt`。
- `testEnvironment` 默认 `temporary`，也可选 `project` 或 `mysql8`。`mysql8` 仅在有测试命令时使用本机已有的 `mysql:8.0` 镜像，分配临时回环端口和数据库。结束后移除容器。
- `testSetup` 默认 `off`。`prisma` 运行事先记录的独立 `prisma generate` 脚本，`script` 运行 `test:setup`，`prisma-script` 按此顺序运行两者。
- `prisma-status` 适用于使用临时 MySQL 8 的项目。先生成客户端，常规测试成功后在同一临时库用本地 CLI 执行 `prisma migrate status`，记录退出码与结果。生成脚本需通过 `--schema` 指定项目内的文件，且只有一个通过 `DATABASE_URL` 连接的静态 MySQL 数据源。不执行迁移、下载 CLI 或连接开发库。定向验收不会追加迁移检查。
- `testFixtures` 是项目层的 JSON 文件名数组。最多 32 项，每项限项目根目录的普通文件且不超过 32 MB，来源和目标都须被 Git 忽略。隔离工作树已有同名文件时停止，不覆盖。

模板必须保留 `{{card.title}}`、`{{acceptance}}` 和 `{{context}}`。结构化输出、字段校验和引擎权限由服务端控制。运行时的模板哈希、CLI 能力、耗时和 token 统计见 execution 产物。未上报的读取文件数记为 null。

## 多仓库、联调与重构

卡片增加 `contract`、`integration`、`refactor`、`decision` 四种类型。创建或更新卡片时，`repoScope` 为当前项目的模块 ID 数组。单个写任务的模块必须属于同一个仓库。卡片详情的 `moduleProgress` 逐项返回模块、仓库、负责人、分支、提交、阶段、验证结果和发布顺序。

管理操作统一使用 `POST /api/v1/admin/systems/:id/:action`。`:id` 是项目 ID，请求体为 JSON 对象，无参数时传 `{}`。所有操作限本机或管理员。以下动作名中的点号是路径的一部分。

| 动作 | 用法 |
| --- | --- |
| `state` | 返回 repos、modules、roles、plans、directory 和 location |
| `renameProject` | 传 `{name, previous}` 同步改名项目与项目卡，保留仓库名和项目目录 |
| `saveRepo`、`saveModule` | 登记或修改。仓库传 `{id?,name,path,devBranch?,isPrimary?,pool?}`，模块传 `{id?,repoId,name,subPath,role,owners?,adapter?,model?}` |
| `owners`、`location` | 前者传 `{repoId}` 读取 CODEOWNERS，后者传 `{location}`，值为 primary、local 或仓库 ID |
| `removeRepo`、`removeModule` | 传 `{id}` 解除登记，保留磁盘文件 |
| `impact`、`split` | 前者传 `{modules}` 返回受影响模块 ID。后者传 `{featureId,modules,expectedImpact?,providerId?,contract?,migration?}` 生成计划。`modules` 只含写入模块，`affectedModules` 为全部联调范围，`expectedImpact` 可传入上次预览结果防止范围漂移 |
| `start`、`integrate` | 前者传功能卡 `{cardId}` 启动计划。后者传联调卡 `{cardId,mode?}`，可临时指定 local、remote 或 hybrid |
| `attribute`、`rework` | 前者传 `{featureId,evidence?}` 返回责任模块和返工建议。后者传 `{featureId,moduleId,feedback}` 创建待开发任务，更新联调依赖 |
| `integration.*` | state、detect、propose、trial、adopt、discover、enrich、topology、impact、baseline、history、compare、exception、client、bindMobile、consumers、library、config、run、cancel |
| `refactor.conventions.*` | scan、template、compare、trial、propose、sync、plan、install。提案通过卡片审批接口处理 |
| `refactor.*` | state、settings、diagnose、draft、start、approve、freeze、sample、suggestCodemod、codemod、triage、launch、finalize |
| `regression.*` | state、baseline、compare、freeze、retire。按 moduleId 读取测试产物，冻结与停用需携带 baselineId |

技术栈试运行传 `{moduleId,profile}`。试运行成功后使用返回的 fingerprint 调用 `integration.adopt`，传 `{moduleId,fingerprint}`。远程联调需先通过 `integration.config` 提交 `{config,testOnly:true}`。版本未匹配时返回 waiting，详情见[使用说明](design/multi-repo-implementation.md)。

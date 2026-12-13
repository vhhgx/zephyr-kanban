# 多 Agent 协同代码审计

审计日期为 2026-12-13，范围为 `docs/multi-agent-collaboration` 分支在 `5256421` 基础上的工作区改动，含新增文件。下文行号对应审计时的工作区。审计依据为[第三版设计](multi-agent-collaboration.md)、[安全边界](../../SECURITY.md)和[架构说明](../architecture.md)。

## 修复复核

本轮开发已针对原审计的 11 项问题修改代码并加入回归测试。下文的复现结果、风险等级与行号保留为修复前记录。表中列出本轮复核依据，测试范围限于本地工作区。

| 编号 | 修复结果 | 回归用例 |
| --- | --- | --- |
| S1 | 协同控制要求写权限，审批操作额外校验审批权限，验收合并需要写权限 | [server.test.ts](../../packages/cli/tests/server.test.ts) |
| S2、S3 | 在线注册执行器只恢复相关调度，避免回收活跃工作树。模板变量和项目画像按不可信数据处理 | [system.test.ts](../../packages/core/tests/system.test.ts) |
| F1、F2 | 共享分支任务可以继续调度和重新验收，中断后从 L3 检查点恢复 | [collaboration-audit.test.ts](../../packages/core/tests/collaboration-audit.test.ts) |
| F3、F4 | 拆卡在事务提交后唤醒调度，合卡保留目标文件并集 | [collaboration-audit.test.ts](../../packages/core/tests/collaboration-audit.test.ts) |
| F5、F7、F8 | 验证分支包含任务提交，检查执行前后的提交和未提交差异，按冻结的脚本执行验证 | [collaboration-audit.test.ts](../../packages/core/tests/collaboration-audit.test.ts) |
| F6 | 父卡迁移、项目发布和版本发布核对任务、联调与验收状态 | [system-plan.test.ts](../../packages/core/tests/system-plan.test.ts) |

## 原始审计结论

共 11 项待修复问题，其中严重 2 项、高风险 7 项、中风险 2 项。建议暂缓合并。**F5 会把未进入开发分支的任务标为已合并，F6 允许在任务尚未执行时完成发布。** 因此，仅凭看板状态无法确认代码已交付。

复现使用临时 Git 仓库、SQLite 和模拟执行器。下表区分运行复现与静态审查。文中的回归条件是修复后的验收要求，本次未修改业务代码，也未将临时复现脚本纳入正式测试。

| 编号 | 风险 | 发现 | 证据 |
| --- | --- | --- | --- |
| S1 | 高 | 审批权限可以改写计划并触发本地执行 | 静态审查 |
| S2 | 高 | 在线注册执行器时误回收活跃工作树 | 复现恢复路径 |
| S3 | 中 | 执行指令缺少不可信数据标记 | 静态审查 |
| F1 | 高 | 文档共享分支在依赖和重新验收时互相等待 | 两种场景均已复现 |
| F2 | 高 | L3 中断后无法继续验收 | 恢复数据库快照复现 |
| F3 | 高 | 开发中拆卡后新任务没有进入调度 | 已复现 |
| F4 | 中 | 合卡丢失其他任务声明的目标文件 | 已复现 |
| F5 | 严重 | 任务分支遗漏改动仍可发布 | 已复现 |
| F6 | 严重 | 父卡可以绕过子任务审批、验证和验收 | 已复现 |
| F7 | 高 | 执行期间 HEAD 变化使越界提交逃过检查 | 已复现 |
| F8 | 高 | 实际执行的验证脚本与证据摘要不一致 | 已复现 |

## 规范与安全

### S1 审批权限超出约定

[权限路由](../../packages/cli/src/server/auth.ts#L45) 将协同审批归为 `approve`。[控制接口](../../packages/cli/src/server/routes/collaboration.ts#L324) 将编辑后的步骤交给[协同引擎](../../packages/core/src/application/collaboration-engine.ts#L1167)，允许修改指令、文件范围和依赖并重新调度。按 [Token 权限矩阵](../../SECURITY.md#L16)，修改和触发本地 CLI 需要 `write`。

**修复与回归**　分开校验审批、编辑和启动执行的权限。覆盖仅有审批权限、同时有写权限以及批量审批三种情况，确认拒绝请求时计划、队列与执行记录均不变。

### S2 活跃工作树被误回收

[Harness 注册](../../packages/cli/src/server/routes/adapters.ts#L113) 会调用[恢复流程](../../packages/core/src/application/workflow-engine.ts#L1448)。[运行组恢复](../../packages/core/src/application/run-registry.ts#L65) 和[工作树恢复](../../packages/core/src/application/worktree-pool.ts#L255) 未区分仍在运行的任务和上次进程遗留的任务。

**复现**　模拟执行器写入后保持运行，此时调用 `workflow.recover()`。任务从 `running` 变为 `waiting`，工作树从已租用变为不存在，分支上出现 WIP 提交。此时执行器尚未返回。

**修复与回归**　区分冷启动恢复和在线注册。在线注册不得结算活跃组、提交改动、删除目录或重复派发。另测服务实际重启后可回收遗留租约。

### S3 项目数据混入执行指令

[提示词模板](../../packages/core/src/application/collaboration-config.ts#L306) 将卡片标题、验收项、上下文及项目画像直接拼入[执行指令](../../packages/core/src/application/workflow-engine.ts#L2672)，缺少[架构说明](../architecture.md#L70)规定的不可信数据标记。

**修复与回归**　复用[知识库的包装逻辑](../../packages/core/src/application/knowledge-service.ts#L53)。检查最终提示词，确保外部内容始终置于数据区域，指令和协议由可信模板提供。

## 功能与设计一致性

### F1 文档共享分支互相等待

- **跨功能依赖**　同一文档下功能 A、B 共享分支，B 的任务依赖 A 的任务。[依赖判断](../../packages/core/src/application/collaboration-engine.ts#L244) 仅允许同一父卡的任务在上游验证通过后启动。[整体验证](../../packages/core/src/application/collaboration-engine.ts#L836) 又要等待全部功能。实测 A 停在 `verified`，B 停在 `waiting`，没有验收卡。
- **驳回后重新验收**　A 批准提交 H1 后[验收卡归档](../../packages/core/src/application/workflow-engine.ts#L1129)。B 驳回返工产生 H2，批准后[合并逻辑](../../packages/core/src/application/collaboration-engine.ts#L1315)要求双方批准同一提交。实测两卡均停在 `merging`，没有可供重新审批的验收卡。

**修复与回归**　按共享验收分支判断依赖就绪条件。提交更新时使旧审批失效并重新生成验收入口。两种场景均应在同一提交获全体批准后只合并一次。对应设计第 10、11 章。

### F2 L3 验证中断后无法恢复

[任务验证](../../packages/core/src/application/collaboration-engine.ts#L835) 先保存 `verified` 再执行 L3。[恢复逻辑](../../packages/core/src/application/collaboration-engine.ts#L283) 忽略该状态，[取消与重试](../../packages/core/src/application/collaboration-engine.ts#L1124) 也不接受该状态。取 L3 开始时的数据库快照，重新打开并恢复后，卡片仍在开发中，没有验收卡。

**修复与回归**　持久化 L3 的执行进度或在恢复时检查同组任务是否全部就绪。重复恢复不能重复派发开发任务或生成多张验收卡。对应设计第 10 章。

### F3 开发中拆卡后新任务无人调度

[拆分逻辑](../../packages/core/src/application/collaboration-store.ts#L399) 创建的新卡继承 `dev` 列，但没有协同状态。[唤醒逻辑](../../packages/core/src/application/collaboration-engine.ts#L257) 只遍历已有状态。实测拆分等待中的任务后，即使主动唤醒，两张子卡仍无状态，功能卡无法进入整体验证。

**修复与回归**　在拆分事务中初始化协同状态，提交后唤醒调度。验证依赖继承、原卡归档、子卡各执行一次及功能最终进入验收。对应设计第 17 章。

### F4 合卡丢失文件范围

[合卡逻辑](../../packages/core/src/application/collaboration-store.ts#L363) 合并正文和验收项，遗漏 `targets`。正文未提及路径、仅在文件字段分别声明 `a.ts` 和 `b.ts` 时，合并后只剩 `a.ts`，可能漏判并行写入冲突。

**修复与回归**　保存所有来源卡目标文件的去重并集，验证另一个涉及 `b.ts` 的非胶水文件任务会排队。对应设计 D8。

### F5 部分任务未合入却显示全部已合并

1. 在临时仓库创建一个功能和两个任务，分别修改 `a.ts` 和 `b.ts`。
2. 协同设置关闭工作树，启动时选择 Git 工作树隔离并按任务拆分。
3. 等待两张任务完成，批准功能验收并执行批量发布。直接读取主分支文件核对结果。

| 核对项 | 实测结果 | 修复后要求 |
| --- | --- | --- |
| 功能和两个任务 | 均为 `merged` | 所有任务改动进入目标分支后才允许标记 |
| 主分支 `a.ts` | 仍为初始内容 | 包含任务 A 改动 |
| 主分支 `b.ts` | 包含任务 B 改动 | 包含任务 B 改动 |
| 批量发布 | 成功发布 1 张功能卡 | 缺少任何任务改动时阻止发布 |

[任务调度](../../packages/core/src/application/workflow-engine.ts#L1556) 为各任务分配独立分支，但[原地执行分支处理](../../packages/core/src/application/collaboration-engine.ts#L981) 跳过功能分支集成。[父卡](../../packages/core/src/application/collaboration-engine.ts#L881) 继承最后一个任务的分支，[合并完成逻辑](../../packages/core/src/application/collaboration-engine.ts#L1260) 又将全部子卡标为已合并。

**修复与回归**　统一解析启动选项和项目设置，合并前确认候选版本包含每张任务的改动。覆盖工作树开关、拆分粒度与任务完成顺序的组合。对应设计 H23、H27。

### F6 未执行的功能可以直接发布

1. 将计划审批配置为始终审批，启动含子任务的功能卡。
2. 保持子任务处于 `awaiting_approval`，将父卡从开发中依次移至待测试、待发布。
3. 调用 `releaseProject`。实测发布成功 1 张功能卡，父子卡均进入 `done`，执行器调用次数为 0。

[移动校验](../../packages/core/src/application/workflow-engine.ts#L1042) 只在父卡已有协同状态时生效。L3 通过前父卡可能没有该状态，[发布校验](../../packages/core/src/application/workflow-engine.ts#L1321) 也未检查其子任务。

**修复与回归**　父卡流转和发布均需检查子任务、整体验证、验收及合并结果。分别测试手动移动、批量发布与按版本发布，保留无协同任务的历史卡兼容性。对应设计 H27。

### F7 重新定位后遗漏越界提交

任务仅声明 `a.ts`，模拟执行器在首次运行时直接提交了对 `b.ts` 的修改。[HEAD 检查](../../packages/core/src/application/collaboration-engine.ts#L646) 检测到变化后触发[重新分析](../../packages/core/src/application/collaboration-engine.ts#L1073)。第二次执行未再修改文件，实际文件记录为空。验收通过后，主分支仍包含未声明的 `b.ts` 变更。

**修复与回归**　保留审批时的原始基线。HEAD 漂移时先核对完整提交差异及未提交改动，越界时阻止进入验收。覆盖执行器自行提交和正常重新定位两种情况。对应设计 H5、H8。

### F8 验证命令与证据不一致

在快照后为原测试脚本追加一条输出标记的命令。[强度判断](../../packages/core/src/application/verification.ts#L125) 允许这次追加。[执行器](../../packages/core/src/application/verification.ts#L276) 按名称调用当前脚本，实测输出了新增标记，但证据中的来源摘要仍取自旧脚本。本例证明记录与实际执行不符，未证明验证强度下降。

**修复与回归**　确保实际命令和证据引用同一份快照。分别覆盖普通验证、允许修改配置并保存双快照、验证强度下降三类场景。对应设计 V9、H22。

## 建议修复顺序

1. 先处理 F5、F6、F7，验证发布内容、审批状态与文件范围一致。
2. 处理 S1、S2、F8，验证权限、工作树生命周期和执行记录。
3. 处理 F1、F2、F3，验证共享分支、重启和拆卡后的流程能够继续。
4. 处理 F4、S3，验证并行冲突检查和提示词数据边界。

每项修复应附独立回归用例。关闭问题前，对涉及 Git 的场景同时核对目标分支内容、数据库状态及看板结果。

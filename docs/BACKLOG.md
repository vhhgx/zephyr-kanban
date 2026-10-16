# 未闭环事项清单（BACKLOG）

## 为什么有这个文件

> 「如果下次有 N 件之前提过但没有做的事情出现，应该有个全局的清单类窗口/列表去记录。防止这些内容因为上下文长度原因忘记。」

在看板里做出那个「全局清单窗口」之前，本文件就是那个清单。**每轮收尾必须回写这里**：新增的未闭环项加一行，已闭环的删除或移到「已闭环」。

约束：不写本机绝对路径（本文件在源码仓库内，需机器无关）；一行一事项；只记「尚未闭环」的事实，不记过程。

## A. 待你决策（阻塞在用户）

| 编号 | 事项 | 来源 | 现状 / 卡在哪 |
| --- | --- | --- | --- |
| BL-01 | 文档渲染主题：填 `packages/web/src/styles/theme.example.css` 成 `theme.css`，或直接给主题的 npm 包名 / CSS / URL | `docs/plan/0920-02-文档渲染主题接入.md` | 代码侧已就绪并交付模板，只等主题来源 |
| BL-02 | 存量项目文档根收口：`cookbook` 一条文档根都没有（仓库根却有 `docs/` 与一批 Markdown），`musicplayer` 仍指向旧全局文档库 | `docs/plan/0920-03-存量项目文档根收口.md` | 等你确认是否按「只增不删」的选项 A 做 |
| BL-03 | 全局待办清单窗口 / 列表（本需求本身，见下一节） | 本会话 | 需要设计，尚未排期 |
| BL-04 | 历史噪音知识提案卡：早前反复复审产生的重复「知识库修改」卡需要人工驳回 | 0919-05 收尾 | 新代码不再产生同名重复，但存量的几张卡还在待审阅列，驳回即归档 |
| BL-15 | 终端与 Agent GUI 窗口的尺寸与高度调整（DA-01）：多开与右侧停靠不变，高度不再固定 `100dvh`、宽度规则要改 | `docs/plan/0920-04-UI结构重构与视觉调整.md` | 等设计稿；Phase 0–3 可先做 |
| BL-16 | 按用途路由 CLI：写代码 / 写文档 / 做总结分别指定 CLI 与权限（一期望先只做这一层，模型维度二期） | `docs/plan/0920-06-按用途路由CLI与模型.md` | 设计已出，含 8 类「用途」派生表与 5 条风险；等你确认一期范围 |
| BL-17 | AGENTS.md 规范统一管理：全局总规范可编辑 + 注入（替换硬编码常量），项目 AGENTS.md 纳入管理 | `docs/plan/0920-05-AGENTS规范统一管理.md` | 设计已出；等你确认「总规范」是跨项目共用一份还是每项目一份，以及全局改动是否走审阅 |
| BL-29 | 「文档位置」面板的「添加位置」如何设计：现在是两个裸输入框手输「目录名称 + 绝对路径」 | 文件选择器原型接入 | 原型 `文档审阅.html` 已给出答案：两个输入竖排 + 虚线描边的「＋ 添加位置」按钮 + 计数徽章；等确认是否照此实现，以及是否仍允许选到项目目录之外 |
| BL-30 | 通知面板要不要加「每项一个勾选按钮」（原型 `通知.html` 画了：条目右侧 32×32 空心翡翠绿勾） | 三份原型分析 | 这是**功能变更**（面板内快捷审批），不只是样式；原型已画但要等定 |
| BL-31 | 知识库「每个文件一个注入开关」：原型里 `INDEX.md` 恰好没有开关 | 三份原型分析 | 需要确认语义——是「INDEX 永远注入、不可关」，还是原型随手画的？这决定数据模型要不要加字段 |
| BL-32 | 文档审阅的形态：原型是 960px 居中弹窗，现实现是抽屉（带 `data-mode`） | 三份原型分析 | 倾向**保持抽屉**、只搬细节件（计数徽章 / 虚线添加按钮 / 空状态）；等确认 |
| BL-33 | 图层顺序：文档审阅（`--z-document: 51`）在工具坞（`--z-dock: 250`）与终端/Agent 悬浮窗（301+）**之下** | 层级排查 | 实测它在看板卡片（`z-index: 1`）**之上**，「被卡片盖住」不成立；但被工具窗盖住是真实的。要不要把文档审阅抬到工具窗之上，待定 |
| BL-34 | 文档编辑的交互：现在抽屉里左右分栏（左 Markdown 源 / 右渲染）在窄抽屉里太挤 | 本会话 | **已实现**：知识库编辑态隐藏文件列表、`.knowledge-editor` 通栏占满抽屉，保存/取消恢复两栏（即「整块可编辑 DOM，保存后转回渲染」） |

## BL-03 需求原文与要点

需求：看板里需要一个全局的、清单式的窗口/列表，用来登记「之前提过但还没做」的事项，避免它们因为对话上下文被压缩或截断而丢失。

设计时需要定的事：

| 待定项 | 说明 |
| --- | --- |
| 载体 | 独立实体（新表）还是复用卡片（例如某列下的特殊卡片类型）？复用卡片能立刻获得评论 / 指派 / 归档能力 |
| 层级 | 全局一份，还是每项目一份？用户原话是「全局」 |
| 与现有列的关系 | 「待审阅」列已经在承载知识修改卡与文档审阅卡；待办清单是否要独立成列或独立面板 |
| 可见性 | 顶栏图标 + 抽屉？还是项目工具里的一栏？ |
| 写入方式 | 只有人能加，还是 Agent 也能加（当前已有 `zephyr-kanban-ops` 技能可建卡） |
| 与看板的边界 | 待办 ≠ 卡片：卡片有列/流转，待办只表示「还没做、别忘了」 |
| 闭环动作 | 勾掉即消失？还是转成一张真正的卡片？ |

本文件可以先作为该窗口的数据源雏形 —— 结构（编号 / 事项 / 来源 / 现状）就是它该有的字段。

## B. 待开发（已确认的遗留）

| 编号 | 事项 | 来源 | 现状 / 卡在哪 |
| --- | --- | --- | --- |
| BL-05 | `docs/architecture.md` 的 ASCII 架构图缩进未随标签变长而重新对齐 | 0920-01 迁移 | 纯排版，当时刻意没动 |
| BL-07 | `PUT /api/v1/settings` 对已删除字段（`documentMode` / `defaultDocumentRoot`）静默忽略 | 0920-01 §10 | 旧客户端不会收到 400；若要显式拒绝需加字段白名单 |
| BL-08 | AUD-17 剩余：web 端仍无 token 管理 UI；通知面板是 5 秒轮询而非 `/ws/notifications` 推送 | 0919 审计 | 当时只补了「退出登录」与轮询实时性 |
| BL-10 | AUD-20 剩余：`/api/v1/runtime` 首次调用对每个 adapter `spawnSync(..., timeout: 2000)` 阻塞事件循环；`routes/projects.ts` 的 `gitInfoCache` 从不淘汰条目（Map 无界增长） | 0919 审计 | 已加 60s TTL 缓存，异步化与淘汰未做 |
| BL-11 | 迁移边界：目标工作树目录已存在（同名 slug）时跳过该条并记 `skipped` | 0920-01 §5.3 | 有意不覆盖，但需要人工裁决才有出路 |
| BL-12 | 迁移冲突态（新旧知识目录并存）只写 `console.warn` 与 `skipped`，看板里无感知 | 0920-01 §5.3 | 启动日志可见；要不要在 UI 上提示未定 |
| BL-19 | 通知角标双源：角标由看板快照推算，面板列表来自 `GET /notifications` | 0920-04 结构扫描 | 两处**谓词**一致（review 列任意卡 + test 列验收卡），差异只在角标额外计入 24h 内未读备忘；属有意设计，保留 |
| BL-20 | `stores/board.ts` 乐观合并用本地旧卡对象覆盖新快照中的同一张卡 | 0920-04 结构扫描 | 只在 `movingCards` 内的卡上生效，且失败分支已改为硬同步；保留 |
| BL-21 | `BaseDialog` 的 `bodyTag` / `closeMode` 是为「迁移期零差异」保留的保真开关 | 0920-04 执行记录 | 非设计意图；Phase 4 视觉重构时把 10 个调用点归一后删除这两个 prop |
| BL-22 | `DetailActivity.vue` 的「全部 N 条」阈值仍是字面量 `3`，而预览切片取自 `ACTIVITY_PREVIEW_LIMIT` | 0920-04 执行记录 | 迁就原实现保留；统一成常量是一行改动 |
| BL-23 | `useOverlayStack` 目前只有 `BoardView` 消费 | 0920-04 执行记录 | `CardDetailPanel` / `KnowledgePanel` / `DocumentReviewPanel` 本无历史手势逻辑，接入会**改变**行为，故未接；`panels` 句柄数组是预留接缝 |
| BL-24 | 整体验收对比有 2 个状态未覆盖：`board-queue@mobile`、`document-review@tablet` 在旧源码侧驱动不到 | 0920-04 验收记录 | 当前源码侧可稳定采集；要补需先让状态驱动器对旧源码也健壮 |
| BL-25 | `--ink-ter (#8f8f8f)` 用于 11px 的卡片编号与页脚，对比度约 3.0:1，低于 WCAG AA | 0920-04 视觉重绘 | 原型原值；要达标改到 `#6f6f6f` 左右，会略离原型 |
| BL-26 | 卡片面与画布只差约 6/255 个色阶 | 0920-04 视觉重绘 | 原型如此（靠描边、内白高光与淡阴影界定）；真机若显发平，把 `--glass-bg` 提到约 85% 或卡片描边改 `--line-strong` |
| BL-27 | 五种类型胶囊的染色被换成「中性胶囊 + 彩色圆点」 | 0920-04 视觉重绘 | 原型设计；若更想保留染色可回退 |
| BL-28 | 渲染脚本每次采集前需同一次播种，两侧不同播种会在结构性检查里报「different seed runs」并可导致当前项目抖动 | 0920-04 工具经验 | 对比一律「单次播种 + 连采两侧」；跨播种只做定性参考 |
| BL-41 | Windows 支持遗留：三个原生模块（better-sqlite3 / argon2 / node-pty）超出预编译范围时需 VS Build Tools 本地编译，npx 分发要有安装指引；CI 尚无 windows-latest 跑测试，Windows 回归不可见 | 0923 Windows 调研 | spawn `.cmd` 分支与 taskkill 进程树已修（`process-adapter.ts`）；原生模块与 CI 待做 |
| BL-38 | **版本容器卡（发布批次）**：把「版本」从自由文本评论升级为一等实体 | 本会话 | **①②③④已实现**（①②④：版本卡型+触发卡+档位/手输+拖入+发布；③：拆分 prompt 让 agent 自由识别文档里的版本号并归一化，拆分卡自动归入该版本容器，无版本号时不受影响）。剩余缺口：拖拽只支持同列；版本卡不可手动排序。（原「详情面板『移动到』与顶栏『发布本批』两条可绕过路径」已闭环：见 §D 的 D-02） |
| BL-39 | 版本发布与 CI/CD 结合：后续把「发布」动作接到门禁 / GitHub / GitLab 发版流程 | 本会话 | 只先记录，后面再说。当前先做 BL-38 的核心闭环 |
| BL-40 | 版本发布的 git 操作：**node / 前端项目**在发布时自动 bump `package.json` 的版本号并提交 | 本会话 | 只先记录，二期做。其他语言的版本号落点（pom.xml / pyproject / Cargo.toml 等）我不了解，后面逐项确认 |
| BL-42 | 待产品确认：`done → backlog/ready` 已加「已上线回流」系统评论（`noteDoneReversal`），但**已上线统计口径**仍未定——回退过的卡是否计入本期上线数 | 本轮审计 D2 | 留痕已补（见 §D D-23）；统计口径只等你定语义 |
| BL-43 | 待产品确认：`fanOutFeatures` 的拆卡启发式（按 `## ` 切段、`F-\\d+`/`T-\\d+` 行匹配、上限 50、无标题时整篇变一张功能卡）是否即目标规则 | 本轮审计 D5 | 只记录；改动会影响所有「需求转文档」批准后的产出，未改 |



## C. 已确认保留不改（不是遗漏）

| 编号 | 事项 | 依据 |
| --- | --- | --- |
| BL-13 | `settleClaimedTrigger` 条件更新命中 0 行时返回当前行、不报错 | AUD-11：有意的幂等语义，代码里已加注释说明 |
| BL-14 | 目录迁移不新增 SQL 迁移版本（schema 仍是 23），DB 改写在应用层且以磁盘状态为准 | 0920-01 §5.1：SQL 无法验证磁盘改名是否成功，先改 DB 会造成知识库静默丢失与旧文件重新暴露 |
| BL-44 | 自动提交用 `git add -A` 把执行目录的全部改动（含未跟踪文件）一次提交 | `git-service.ts` 的 `commitAll` 注释即为此意图（Agent 新增的实现文件也要入提交）；C4 复核后确认不是缺陷 |
| BL-45 | 通知面板仍是 5s 轮询而非 `/ws/notifications` 推送（BL-08 的一半） | 桌面端刻意保留轮询，避免空转推送；移动端已用 WS |

## D. 本轮审计已闭环（2026-09-29，基线 `b6ef10e`）

结论与证据见当轮审计报告；此处只登记「已改了什么」，方便下一轮核对。

| 编号 | 事项 | 落地 |
| --- | --- | --- |
| D-01 | 「待审阅」列可被 write scope 直接迁到已上线，跳过知识落盘 / 文档批准 / 拆卡副作用 | `state-machine.ts` 对外矩阵不再暴露 `review → ready/done`，只有审批动作能带 `approvalExit` 走；`card-service.move` 增加该开关 |
| D-02 | 顶栏「发布本批」会把版本容器与其成员当普通卡上线，绕开批次记录 | `releaseProject` 只发布「非容器且未归入容器」的待发布卡；前端 `releaseCount` 用同一口径 |
| D-03 | 危险权限档（bypassPermissions / danger-full-access / yolo）可由 write scope 写进全局默认值，绕过 AUD-04 | `SettingsService.update` 新增 `allowDangerousPermissionModes`（默认拒绝）；`PUT /api/v1/settings` 仅回环或 admin 令牌可开 |
| D-04 | 多模型审查批次重启后，同卡的第 2..N 条 audit 被判为「重复执行」中断，批次降级成单模型直出 | `recover()` 改为按 `reviewBatchId` 整批重新编排 |
| D-05 | 验收卡通过/驳回无幂等记录，同 requestId 重放会重复落评论与验收事件 | 新增 `recordApproval` / `replayedApproval`（合成 from==to 迁移行做幂等键） |
| D-06 | `sourceCardId` 不校验存在性与同项目，可跨项目串 Git 锚点与缺陷去重集 | `CardService.create` 增加同项目 + 存在性校验（与 `parentCardId` 对齐） |
| D-07 | 子卡跟随父卡时不校验状态机、不清版本归属 | `syncDescendantColumns` 只走合法目标列，离开待发布列时同步解除 `versionCardId` |
| D-08 | `gitBase` 不随触发器持久化，排队/重试后丢基线 | 新增 `triggers.git_base`（迁移 026）+ fingerprint 纳入 gitBase |
| D-09 | 增量迁移非事务、只按首列判断，半应用后永不重试；`MAX(version)` 会吞掉未来小版本号 | `database.ts` 增量迁移包事务 + 多列守卫 + 按版本集合判定 |
| D-10 | 分支/基线校验两套写法（devBranch 允许 `..` 与结尾 `/`），基线未过滤 `-` 开头 | 新增 `domain/git.isValidRefName` 统一判据，`setDevBranch` / `createBranch` / `createWorktree` / 路由 `gitBase` 全部走它 |
| D-11 | 文档审阅 refresh 会把已批准状态无声回退为 reviewing | 正文 hash 未变时保持原状态 |
| D-12 | `cancelQueued` 只清 pending，failed 触发器仍会被自动重跑 | 改为清理全部未终结触发器（pending + failed） |
| D-13 | project 状态未校验：暂停项目仍可验收通过 / 发布 | `releaseProject` / `releaseVersion` / 验收 approve 补 `assertProjectActive` |
| D-14 | `updateExecutionSession` 无条件写，迟到事件可把终态执行复活成 running | UPDATE 加 `status IN ('pending','running')` 守卫 |
| D-15 | `listLatestExecutions` 用 `MAX(id)` 排序，同毫秒批次执行取错 | 改用窗口函数与 `listExecutions` 同序 |
| D-16 | 执行输出回放把路由参数直接拼进文件路径（潜在路径穿越） | `ExecutionOutputService` 校验 id 为单一安全路径段 |
| D-17 | requirement-sessions 直写客户端 status/projectId，越界值变 500 | 服务层补领域校验，返回 400/404 |
| D-18 | 前端 `canMove` / `allowedTargets` 只看静态列矩阵，与按卡型的后端规则不一致（版本卡被给出必然 409 的选项） | 前端改调 `canMoveCard`（core 新增 `./domain/state-machine` 子路径导出），三处 UI 与后端同一判据 |
| D-19 | `moveCard` 失败回滚分支不可达（refresh 吞异常），乐观位置残留；`triggeredBy` 恒为 drag | 新增 `resync()` 硬同步并先移出 movingCards；`triggeredBy` 由调用方声明（拖拽 drag / 详情面板 manual） |
| D-20 | 前端 `canReview` / `canConvertRequirement` 缺少后端前置条件，给出必然失败的入口 | 按后端可批准类型收紧 `canReview`；`canConvertRequirement` 增加「已转换」判断 |
| D-21 | **测试红**：web 32 例失败、core 覆盖率门禁未过（`72.73% < 75%`） | 见 §E：web 全绿 137 例、core 168 例且分支覆盖 78.16% |
| D-22 | 终端 cwd 与 `docs/architecture.md` 的承诺不符；静默看门狗文档值 120s 与实现 600s 不符 | 修文档（`architecture.md` 安全边界 + 工作流与幂等；0918-01 §4.9 补现行值） |
| D-23 | `done` 回退没有留痕；归档缺陷卡被复审再报时「先 update 后 restore」的顺序违反归档不变量 | `noteDoneReversal` 落「已上线回流」系统评论；`applyReviewOutput` 改为先 restore 再 update，`CardService.update` 增加归档守卫 |

## E. 测试基线（2026-09-29 复核）

| 项 | 结果 |
| --- | --- |
| `pnpm check` | 通过（typecheck 5/5、core 165、cli 42、web 137、mobile 5、harness-plugin 5、core 覆盖率门禁、5 个 build） |
| web 用例为何曾经红 | 两类：① `agent-console.test.ts` 在 jsdom 环境顶层 import `node:fs` → `ERR_UNKNOWN_BUILTIN_MODULE`（样式守卫已拆到 `tests/styles-contract.test.ts` 的 node 环境）；② `@ark-ui/vue@5.39.1`（a9756de 引入）起弹窗正文 Teleport 到 `document.body`，VTU 的 `teleport` stub 拦不住 → 新增 `tests/support/dom.ts` 查真实 DOM |
| `wrapper.emitted()` 不再记录组件 emit | vue@3.5 + @vue/test-utils@2.4.6 组合下实测 `emitted()` 恒为 `{}`（组件 emit 确实发出、父级监听能收到）。新增 `tests/support/mount.ts` 用父级 spy 回填同形状记录。**这属于工具链问题，不是产品缺陷**；后续升级 VTU 后可移除该垫片 |
| 0919-05 §4.10 曾把「测试红（AUD-01）」判为过期快照、不成立 | 该判断与当前基线不符（当时确实红）。本轮已修到全绿，后续每轮请以 `pnpm check` 实测为准 |


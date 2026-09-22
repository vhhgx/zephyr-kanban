# 视觉回归基线（visual regression harness）

用途：在 CSS / 组件**结构重构**前后证明“渲染结果没有变化”。做法不是像素比对，而是
对每个可达 UI 状态、每档视口，逐元素采集**计算样式签名**并做结构化 diff；同时在
`.visual/<label>/` 下留一份 PNG 供人工复核。

- 依赖：系统 `google-chrome`（`/usr/bin/google-chrome`）、Node ≥ 22、工作区已装的
  `better-sqlite3`。**不新增任何 npm 依赖**。
- 隔离：本机端口 `4278`（API）+ `5273`（vite），数据库固定落在
  `/tmp/zephyr-visual/kanban.db`。
- **不会**碰正在运行的 4178 / 5173 实例，也不会写用户真实数据库。
- **不会**启动任何真实编码 Agent：种子数据只用 `POST /cards`（直接落列，不触发状态机），
  开发中卡片的“失败执行”是直接写进隔离 SQLite 的夹具行；测试用的终端窗口在截图后
  会主动关闭（发送 close 帧杀掉 PTY）。

## 文件

| 文件 | 作用 |
| --- | --- |
| `seed.mjs` | 清空隔离库 → 建临时 git 仓库 → 注册项目 → 造全类型/全列卡片与子实体 → 插入夹具执行 → 时间戳归一化 → 校验 |
| `states.mjs` | 23 个状态的驱动定义（全部通过真实 UI 交互到达，失败即报错，不静默跳过） |
| `capture.mjs` | 启动 headless Chrome，逐 状态 × 视口 采集签名 + 截图 |
| `diff.mjs` | 两份采集结果逐元素比对，有差异退出码 1 |
| `snapshot.mjs` | 把 `packages/web` 冻结成一份可服务的副本（工作区被并发编辑时用） |
| `vite.visual.config.ts` | 复用 `packages/web/vite.config.ts`，仅覆盖端口与代理（`VISUAL_WEB_ROOT` / `VISUAL_WEB_PORT` 可覆盖根与端口） |
| `lib/cdp.mjs` | 极简 CDP 客户端（浏览器级 WebSocket + flat session） |
| `lib/page.mjs` | 页面内助手（点击/右键/等待）与签名采集函数 |
| `lib/sqlite.mjs` | 时间戳归一化、夹具执行插入 |
| `lib/source.mjs` | `packages/web` 源码指纹（判断两次采集是否同一份源码） |
| `lib/api.mjs` / `lib/seedfile.mjs` | 只允许访问 4278 的 HTTP 客户端 / 种子清单读取 |

## 命令

```bash
# (a) 启动隔离服务（两个独立终端；不要动 4178 / 5173）
cd /home/vhhg/workspace/www/zephyr-kanban/packages/cli
pnpm exec tsx src/bin.ts web --host 127.0.0.1 --port 4278 --database /tmp/zephyr-visual/kanban.db

cd /home/vhhg/workspace/www/zephyr-kanban
pnpm exec vite --config scripts/visual/vite.visual.config.ts

# 自检：应返回 authenticated:true（回环免登录）
curl -s http://127.0.0.1:4278/api/v1/auth/status
curl -s http://127.0.0.1:5273/api/v1/auth/status

# (b) 造数据（必须在 API 起来之后；可反复执行）
node scripts/visual/seed.mjs

# (c) 采集基线
node scripts/visual/capture.mjs --out baseline

# —— 此处在 packages/web 里做重构 ——

# (d) 采集重构后
node scripts/visual/capture.mjs --out after

# (e) 比对（零差异时退出码 0）
node scripts/visual/diff.mjs baseline after
node scripts/visual/diff.mjs baseline after --summary          # 只看每状态差异计数
node scripts/visual/diff.mjs baseline after --only card-detail # 只看某个状态
```

常用参数：

```bash
node scripts/visual/capture.mjs --out baseline --only settings --only board-queue
node scripts/visual/capture.mjs --out baseline --viewport mobile
node scripts/visual/capture.mjs --out baseline --headed      # 带窗口，便于人工观察
node scripts/visual/capture.mjs --out baseline --cdp-port 9400
node scripts/visual/capture.mjs --out baseline --keep        # 保留目录里已有的文件
```

采集耗时参考：一次 66 个「状态 × 视口」约 4–6 分钟（每个组合都要等页面加载 + 至少
1.6s 静默 + 1.5s 预等待）。任何一个状态/视口失败（含 UI 元素找不到）都会让整次采集
以非 0 退出且不写索引，便于 CI 直接拦截。开始采集前会先探活 vite 并试转译
`/src/main.ts`，配置/编译错误会在 1 秒内直接报错，而不是每个状态各等 30s。

> 两次采集必须基于**同一次 seed**（同一份 `/tmp/zephyr-visual/kanban.db`）。中间重新
> seed 会换掉卡片 id / 卡片编号，`diff.mjs` 会直接报 “different seed runs”。

### 验证「确定性」本身：冻结源码

采集走的是 dev server（源码是活的），所以如果工作区**同时**有别的进程在改
`packages/web/src`，两次采集就会看到不同版本。要证明“同一份源码两次采集零差异”，
先把源码冻结成一个可服务的副本，再对副本跑两次：

```bash
# 1) 冻结（复制 packages/web 到 .visual/source-snapshot/packages/web，node_modules 用符号链接接回真实目录）
node scripts/visual/snapshot.mjs

# 2) 用副本起一个 dev server（5274，代理仍指向 4278）
SNAP=$PWD/.visual/source-snapshot/packages/web
VISUAL_WEB_ROOT=$SNAP VISUAL_WEB_PORT=5274 \
  pnpm exec vite --config scripts/visual/vite.visual.config.ts

# 3) 同一份源码连采两次
export VISUAL_WEB_ROOT=$SNAP VISUAL_WEB_PORT=5274
node scripts/visual/capture.mjs --out frozen-a
node scripts/visual/capture.mjs --out frozen-b
node scripts/visual/diff.mjs frozen-a frozen-b   # 应为 0 差异
```

日常基线不需要冻结：直接对 5273 上的实时源码采集即可，源码指纹会记进结果，
`diff.mjs` 会告诉你两边是不是同一份源码。

## 状态清单（23 × 4 = 92 张签名与截图）

视口：`desktop 1440x900`、`tablet 900x900`、`tablet-narrow 860x900`（900 > 880 命不中该断点，这一档才是真正的 880 断点态）、`mobile 620x900`。

| 状态 | 覆盖对象 |
| --- | --- |
| `board` | 页面外壳、顶栏、看板网格 |
| `board-queue` | 执行队列浮窗 |
| `card-context-menu` | 卡片右键菜单 |
| `card-detail` | 卡片详情浮窗（缺陷卡） |
| `card-detail-review` | 待审阅卡只读 Markdown |
| `card-detail-expanded` | 详情放大（modal） |
| `knowledge-panel` | 知识库抽屉 |
| `document-review` | 文档审阅面板 |
| `notifications` | 通知面板 |
| `archived-cards` | 归档卡片弹窗 |
| `settings` | 设置抽屉（右侧 500px；移动端全宽） |
| `create-project` | 添加项目向导 |
| `worktree-manager` | 工作树管理 |
| `project-git` | 项目 Git 分支 |
| `execution-launch` | 开发启动授权弹窗 |
| `project-review` | 项目 AI 审查弹窗 |
| `tool-launch` | 启动工具弹窗 |
| `retry-adapter` | 换 CLI 重试弹窗 |
| `worktree-picker` | 选择现有工作树 |
| `terminal-window` | 终端悬浮窗 |
| `agent-console` | Agent 控制台悬浮窗 |
| `two-windows` | 终端 + Agent 同时唤出（验证平铺、间距与不重叠；≤900px 时容量为 1，只断言至少一个可见） |
| `mobile-board` | 620px 单列看板（切到“开发中”列） |

## 输出布局

```
.visual/<label>/
├── signature.json                       # 索引：每个状态×视口的元素数、签名摘要哈希
├── state.json                           # 元数据：种子信息、状态表、采集明细
├── signature/<state>@<viewport>.json    # 完整签名（逐元素）
└── <state>@<viewport>.png               # 人工复核用截图（不参与 diff）
```

签名对 `document.documentElement` 下每个元素记录：身份（标签 + class 列表 + 位置路径）、
边界框（保留 3 位小数）、白名单计算样式（62 个属性，含 display/position/盒模型/
边框与圆角/背景/字体/文本/变换/溢出/flex/grid/阴影/可见性）、若干比较属性（role、
aria-label、data-state 等），以及**自身文本**（不含子元素）的哈希与 120 字预览。
`<head>` 内的 script/style/link/meta 不参与比较。

## diff 输出怎么读

```
card-detail@tablet  (before 687 elements, after 687 elements)
  ~ footer.ticktick-footer#html[1]>body[1]>div[2]>div[2]>footer[1]
      box: 923,621,498,48 -> 926,621,498,48
      style.padding-left: 18px -> 99px
  → moved div.toolbar
      path: html[1]>body[1]>div[1]>div[2] -> html[1]>body[1]>div[1]>div[3]
  - removed span.legacy-badge#html[1]>…
  + added span.badge#html[1]>…
```

- `~` 元素仍在但属性/盒模型/文本有变化（逐属性列出 before → after）；
- `→ moved` 元素身份（标签 + class）相同、只是位置路径变化；只有在“该 tag+class 组合
  在两侧各恰好只剩 1 个未匹配元素”时才配对，避免误报；
- `- removed` / `+ added` 真正的增删；
- 每个状态最多打印 40 个元素，超出会提示还有多少条。

按位置路径比对意味着**任何 DOM 结构变动都会报差异**，这正是“证明结构重构没有改变
渲染”所需要的严格程度。退出码：0 = 完全一致，1 = 有差异（含状态缺一侧、含
`NOT COMPARABLE`），2 = 用法错误。

## 确定性措施

- 独立浏览器 context（每个状态都是干净 localStorage），`prefers-reduced-motion: reduce`，
  注入 CSS 关闭动画/过渡/caret，`document.fonts.ready`，`* { scroll-behavior: auto }`。
  每个状态都开一张全新页面这点也顺带覆盖了 Ark UI 的实例 id（`dialog:v-1:…`、
  `datepicker:v-2:…` 这类按挂载顺序递增的 id，属于被比较的 `id` 属性）——改成复用同一张
  页面跑所有状态会让这些计数器漂移。签名里不存在 uuid 形态的 id/文本：卡片编号用的是
  `cardCode()`（类型 + 项目内序号），断言见 `diff.mjs` 的文本哈希与 `attrs.id` 比较。
- 固定视口 + `--hide-scrollbars`（并启用 `Emulation.setScrollbarsHidden`），时区固定 `UTC`，
  locale `zh-CN`，`devicePixelRatio = 1`。
- 采集前的静默判定：页面内用 `MutationObserver` 统计 DOM 变更、包装 `fetch` 统计在途请求；
  同一个签名连续 4 次采样（间隔 400ms）一致且这 4 次都无变更、无在途请求才算稳定。
  看板 2s 轮询用相同数据覆盖时不会产生 DOM 变更，所以这个判据不会被轮询卡住；
  “资源请求数不再增长”则永远不成立，**不能**用作判据。
- 唯一被排除的子树：`#__live-region__`（Ark UI 的无障碍播报节点，1×1px、不可见，会在挂载后
  约 2s 才被异步填入日期文本）。它是签名里唯一的排除项，元素数会记在 `state.json`
  的 `skippedSubtrees` 里。
- 时间戳由 `seed.mjs` 直接写隔离 SQLite：`EPOCH = 2026-01-01T00:00:00Z` 为基准，
  同表内按行序 +1 分钟、列序 +1 秒派生；NULL 保持 NULL。所有 `*_at` 列都被覆盖
  （cards/comments/checklist_items/card_changes/transitions/projects/executions/
  document_roots/knowledge_entries…）。基准刻意落在**过去**，这样任何“相对现在”
  的判断（逾期、24h 窗口）在两次采集之间不会翻面。
- **源码指纹**：采集开始时、以及每个状态采集前都会对 `packages/web/src`（外加
  `index.html` / `vite.config.ts` / `package.json`）做一次 sha256 指纹，写进
  `signature.json` / `state.json` 和每条 capture 记录。dev server 上的文件是活的，
  这个指纹用来回答“两次采集看到的是不是同一份源码”：如果某次采集过程中源码被改动，
  受影响的状态会被 `diff.mjs` 标成 `NOT COMPARABLE` 而不是误报为视觉差异。

### 已知残余不确定性

1. **备忘通知角标**：顶栏角标依据“memo 创建时间 24h 内”。`seed.mjs` 把 memo 的
   `created_at` 设为**种子时刻 - 5 分钟**（同时会被渲染成绝对时间），因此两次采集必须
   在同一次 seed 后 24 小时内完成；超过 24h 请重新 seed（`diff.mjs` 会指出通知面板差异）。
2. **Agent CLI 探测**：`/api/v1/runtime` 会调用本机各 CLI 取版本号并渲染到设置/启动
   弹窗的下拉项里。版本号变化（升级 CLI）会带来差异，属预期。
3. **终端窗口内容**：终端里运行的 shell 提示符/横幅来自本机环境。该状态用于覆盖面板
   外壳样式；如果本机 shell 输出不稳定（例如提示符带时间），该状态会报差异，可先用
   `--only` 排除它再单独确认。
4. 视口固定为 1440/900/620，不覆盖 880px 以外的断点组合；窗口尺寸之外的滚动位置
   一律为顶部（无滚动状态）。注意：`900x900` 的宽度 900 > 880，**不会**命中
   `@media (max-width: 880px)`（媒体查询用的是去掉滚动条后的布局宽度，配合
   `--hide-scrollbars` 就是 900）。它是“窄桌面”而不是 880 断点态；如果需要覆盖该断点，
   在 `config.mjs` 的 `VIEWPORTS` 里加一档（例如 `tablet-small 860x900`）即可。
5. **工作区被并发编辑**：本仓库可能同时有别的进程在改 `packages/web/src`。两次采集
   之间若源码变化，属于“重构前后对比”的正常情况，仍然逐个状态可比；但如果是**采集
   过程中**被改动，受影响状态会报 `NOT COMPARABLE`，请等编辑停止后重跑该次采集。
   判断依据就是上面那条源码指纹。

## 对比历史提交（拿旧提交当基线）

要把「改造前的完整应用」和「改造后的完整应用」逐状态对比，需要同时服务两份源码。
`git archive` 导出旧提交即可，不必动工作区、不产生 git 变更：

```bash
git archive <旧提交> | tar -x -C /tmp/zw-base
ln -sfn "$PWD/node_modules"                       /tmp/zw-base/node_modules
ln -sfn "$PWD/packages/web/node_modules"          /tmp/zw-base/packages/web/node_modules
ln -sfn "$PWD/packages/core/node_modules"         /tmp/zw-base/packages/core/node_modules

# 第二个 dev server，代理同样指向隔离 API 4278
VISUAL_WEB_ROOT=/tmp/zw-base/packages/web VISUAL_WEB_PORT=5275 \
  pnpm exec vite --config scripts/visual/vite.visual.config.ts

# 两边必须共用同一次播种，中途不要再 seed
node scripts/visual/seed.mjs
VISUAL_WEB_PORT=5275 node scripts/visual/capture.mjs --out base
node scripts/visual/capture.mjs --out current
node scripts/visual/diff.mjs base current
```

三条必须知道的约束：

1. **一次采集必须全部状态成功才会写索引**，任一状态超时该次采集整体作废（`capture` 退出码非 0
   且不写 index，`diff` 无法比对）。用 `--only` 缩小状态集重跑即可。
2. **不要把 `capture.mjs` 跑成孤儿**：两次采集同时抢同一套服务与 Chrome 会互相拖慢，
   表现为随机超时（本次实测踩到过）。启动前先确认没有残留的 `capture.mjs` 进程。
3. **旧源码不保证能被全部状态驱动到**：状态驱动器是按当时的源码写的。本次对基线提交做
   对比时，`board-queue@mobile`（找不到队列触发按钮）与 `document-review@tablet`
   （等不到文档行）在旧源码侧超时，而当前源码侧 66/66 可稳定复现。遇到这种情况用
   `--only` 排除该状态并在结论里写明被排除的部分，不要把它算成「无差异」。
4. 仓库外的 `VISUAL_WEB_ROOT` 需要 `scripts/visual/vite.visual.config.ts` 里那条
   `server.fs.allow` 白名单，否则依赖与字体落在白名单外会被 403、**静默回退到系统字体**，
   导致包围盒全面失真（已加）。

# 终端宽度 / 右侧留白问题复盘（2026-10-16）

- 现象：终端窗口拉宽后，右侧一大片空白，内容只占左边一部分。
- 范围：`packages/web/src/components/TerminalPanel.vue`、`packages/web/src/stores/terminal-prefs.ts`、`packages/core/src/application/settings-service.ts`、`packages/cli/src/server/realtime.ts`。
- 状态：`已修复` 已改并实测；`待确认` 需开着 command-code 真机抓一次才能定性。
- 本轮已提交：
  - `4206d38` 终端可自定义字体 / 字号 / 光标样式与闪烁
  - `68fd6be` 终端可设置行高（含 fit 行高换算修正）
  - `fde0111` 字体换入前测到的列数砍半（右侧留白）自愈
  - `2478d0c` 终端挂载时拉取服务端外观设置

## 一、已定位并修复的问题

### T-01 字体加载前测错单元格，列数砍半（已修复）

- 表现：终端刚打开时右侧约一半空白，之后也不自己恢复。
- 根因：`fit()` 在等宽字体就绪前运行。回退字体字形更宽，实测单元格宽约为真值 2 倍，
  算出的 `cols` 被砍半；`cols/rows` 与错误度量自洽，之后没有事件再触发 `fit`，错状态就停在画面上。
- 原实现只在「首帧 `onRender` 补一次」+「`document.fonts.ready` 补一次」；两者都可能在字体真正换入**之前**就跑完
  （页面早期字体已加载时 `fonts.ready` 早已 resolve），补不到点上。
- 修复（`fde0111`）：改为持续自愈——`onRender` 里比对实测单元格宽度，一旦变化就重新 `fit()`；
  字体换入触发 xterm 重测 → `onRender` → 补一次 `fit`。`fonts.ready` 那条改走双 rAF。
- 验证：清空缓存、仅经 API 写入 `Cascadia Mono 16px`，打开终端（全程不碰设置页）→ 16px Cascadia Mono，
  行铺满宽度（rows 863 / host 898，余 34px 为 16px×2 内边距）。

### T-02 fit 未按行高换算行数（已修复）

- 表现：调大终端行高后行数偏多、终端纵向溢出面板。
- 根因：xterm 的 `.xterm-char-measure-element` 只给「未乘行高」的字形高度，实际行高 = 字形高 × `lineHeight`；
  原 `fit()` 直接用测量元素高度算行数。
- 修复（`68fd6be`）：`fit()` 用 `rect.height × lineHeight` 求行高再算行数。
- 验证：行高 150% → 行高 17→25px，行数 19→12，屏幕 300px 落在 330px 视口内，溢出 -30；行高 200% 溢出 -24。

### T-03 终端外观只读 localStorage 缓存（已修复）

- 表现：新设备 / 清缓存后终端先按默认外观渲染，要打开一次「设置」才同步服务端偏好。
- 修复（`2478d0c`）：新增 `useTerminalPrefsStore.hydrateFromServer()`，终端挂载即拉 `/api/v1/settings`；
  进程内只拉一次（多终端共享），失败静默。已有缓存先按缓存渲染，服务端值回来再由 watch 覆盖已开终端。

## 二、待确认：拉宽后右侧空白（T-04）

- 现象：终端拉宽后，**旧的历史输出**只占左侧，右侧空白。
- 已实测排除前端问题（证据链完整）：
  1. xterm 网格已铺满卡片：拖到 900px 后行区 866px / 宿主 898px，右侧只差 16px 内边距，无空网格。
  2. 前端正确发出 `{"type":"resize","cols":111,"rows":16}`（WebSocket 帧已抓到）。
  3. 后端 `realtime.ts` 收到后调用 `pty.resize(111, 16)`。
  4. 子进程证实：终端内执行 `$Host.UI.RawUI.WindowSize.Width` 返回 `111`。
- 初步判断：链路（前端格子 → WebSocket → pty → shell）全部正确。右侧"空白"很可能是**旧 scrollback 不重排**——
  程序在终端还窄时打印的行，宽度固定，窗口变宽不会自动变宽；`clear` 或程序重画后新内容即满宽。属终端通用行为，非本项目 bug。
- 仍待确认（明天做）：用户截图里的 command-code TUI 输入框 / 底栏在宽终端下**是否只画半宽**。
  - 若「只画半宽」：说明 TUI 读到的 cols 比实际小，需在**用户开着 command-code 时**抓它进程内的
    `WindowSize.Width`（或 `COLUMNS`）与前端 `terminal.cols` 对比，才能定性并修。
  - 若「其实满宽、只是旧行不重排」：记录为终端通用行为，不改。
- 可选改善（待定）：resize 后主动往 pty 发一次重画触发（`Ctrl+L` 或让 TUI 收到 SIGWINCH 后重画），
  让旧内容立即在新宽度重排。需先确认 command-code 是否响应 SIGWINCH。

## 三、复现 / 验证方法

- 前端尺寸取证：Playwright 量 `.xterm-rows` / `.xterm-char-measure-element` / `.terminal-host` 的 `getBoundingClientRect`。
- resize 帧取证：monkeypatch `WebSocket.prototype.send`，抓含 `resize` 的帧。
- 子进程 cols 取证：终端内执行 `$Host.UI.RawUI.WindowSize.Width`（PowerShell）。
- 注意：`pnpm dev` 服务的是 CLI 构建产物 `packages/cli/dist/web`，改前端后需 `pnpm --filter zephyr-kanban build` 重新 stage；
  且 PWA service worker 会预缓存旧包，验证前需注销 SW + 清 workbox 缓存，否则量到的是旧 bundle。

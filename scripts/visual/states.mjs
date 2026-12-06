// State driver for the visual regression harness.
//
// Every state is reached through real UI interaction in a fresh browser context
// (fresh localStorage, so nothing leaks between states). A state whose setup
// cannot be performed throws, which fails the whole capture run: states are
// never silently skipped.
//
// `run` and `teardown` are serialized into the page, so they must not close over
// module scope — everything they need arrives through the `ctx` argument.

// Selectors used by the state list. They are inlined inside the serialized
// state functions below — serialized code cannot see module scope.
const CONTEXT_MENU = '.card-context-menu'

export const STATE_NAMES = [
  'board',
  'board-queue',
  'card-context-menu',
  'card-detail',
  'card-detail-review',
  'card-detail-expanded',
  'knowledge-panel',
  'document-review',
  'notifications',
  'archived-cards',
  'settings',
  'create-project',
  'directory-picker',
  'wizard-select-open',
  'worktree-manager',
  'project-git',
  'execution-launch',
  'project-review',
  'tool-launch',
  'retry-adapter',
  'worktree-picker',
  'terminal-window',
  'agent-console',
  'two-windows',
  'mobile-board',
]

/** Wait until the launch button of the tool dialog is enabled, then click it. */
export const STATES = [
  {
    name: 'board',
    title: '看板默认态',
    ready: '.board-stage',
    run: async ({ v }) => {
      await v.until(() => v.qa('.board-card').length > 0, 'board cards')
      return `cards=${v.qa('.board-card').length}`
    },
  },
  {
    name: 'board-queue',
    title: '执行队列浮窗',
    ready: '.queue-popover',
    run: async ({ v }) => {
      v.click('[aria-label="查看执行队列"]')
      await v.untilSelector('.queue-popover')
      return `popover=${v.qa('.queue-popover').length}`
    },
  },
  {
    name: 'card-context-menu',
    title: '卡片右键菜单',
    ready: CONTEXT_MENU,
    run: async ({ v }) => {
      await v.untilSelector('.board-column[data-column="ready"] .board-card[data-type="bug"]')
      v.ctxmenuSel('.board-column[data-column="ready"] .board-card[data-type="bug"]', 120, 120)
      await v.untilSelector('.card-context-menu')
      return `items=${v.qa('.card-context-menu button').length}`
    },
  },
  {
    name: 'card-detail',
    title: '卡片详情浮窗（缺陷卡）',
    url: ({ cards }) => `?card=${cards.bugReady}`,
    ready: '.ticktick-footer',
    run: async ({ v }) => {
      await v.until(() => v.qa('.detail-panel .ticktick-footer').length > 0, 'detail loaded')
      return 'bug detail'
    },
  },
  {
    name: 'card-detail-review',
    title: '待审阅卡片（只读 Markdown）',
    url: ({ cards }) => `?card=${cards.requirementReview}`,
    ready: '.review-body-doc',
    run: async ({ v }) => {
      await v.until(() => {
        const article = document.querySelector('.review-body-doc')
        return article !== null && article.innerHTML.trim().length > 0
      }, 'markdown rendered')
      return `markdown=${document.querySelector('.review-body-doc').innerHTML.length}`
    },
  },
  {
    name: 'card-detail-expanded',
    title: '卡片详情放大态',
    url: ({ cards }) => `?card=${cards.bugReady}`,
    ready: '.detail-panel.expanded',
    run: async ({ v }) => {
      await v.untilSelector('[aria-label="放大卡片详情"]')
      v.click('[aria-label="放大卡片详情"]')
      await v.untilSelector('.detail-panel.expanded')
      return 'expanded'
    },
  },
  {
    name: 'knowledge-panel',
    title: '知识库抽屉',
    ready: '.knowledge-drawer',
    run: async ({ v }) => {
      v.click('[aria-label="知识库"]')
      await v.untilSelector('.knowledge-drawer')
      return 'drawer'
    },
  },
  {
    name: 'document-review',
    title: '文档审阅面板',
    ready: '.document-review-panel',
    run: async ({ v }) => {
      v.click('[aria-label="文档审阅"]')
      await v.untilSelector('.document-review-panel')
      await v.until(() => v.qa('.document-review-panel .document-file-list li').length > 0, 'seeded document rows')
      return `files=${v.qa('.document-review-panel .document-file-list li').length}`
    },
  },
  {
    name: 'notifications',
    title: '通知面板',
    ready: '.notification-panel',
    run: async ({ v }) => {
      v.click('[aria-label="打开通知"]')
      await v.untilSelector('.notification-panel')
      return `items=${v.qa('.notification-panel li').length}`
    },
  },
  {
    name: 'archived-cards',
    title: '归档卡片弹窗',
    ready: '.archive-panel',
    run: async ({ v }) => {
      v.click('[aria-label="卡片归档"]')
      await v.untilSelector('.archive-panel')
      await v.until(() => v.qa('.archive-panel .archive-card-list li').length > 0, 'archived card rows')
      return `rows=${v.qa('.archive-panel .archive-card-list li').length}`
    },
  },
  {
    name: 'settings',
    title: '设置弹窗',
    ready: '.settings-dialog',
    run: async ({ v }) => {
      v.click('[aria-label="设置"]')
      await v.untilSelector('.settings-dialog')
      return 'settings'
    },
  },
  {
    name: 'create-project',
    title: '添加项目向导',
    ready: '.project-wizard',
    run: async ({ v }) => {
      await v.untilSelector('.add-project-card')
      v.click('.add-project-card')
      await v.untilSelector('.project-wizard')
      return 'wizard'
    },
  },
  {
    name: 'directory-picker',
    title: '目录选择器弹窗',
    ready: '.directory-picker',
    run: async ({ v }) => {
      await v.untilSelector('.add-project-card')
      v.click('.add-project-card')
      await v.untilSelector('.project-wizard')
      v.clickText('.project-wizard button', '浏览')
      await v.untilSelector('.directory-picker')
      return 'picker'
    },
  },
  {
    // 下拉弹层的坐标回归网：玻璃弹窗的 backdrop-filter 会把 position: fixed 的包含块
    // 抢到弹窗自身，列表若不换算坐标系就会整块偏移并被 overflow: hidden 裁掉。
    name: 'wizard-select-open',
    title: '接入弹窗内下拉展开',
    ready: '.app-select-list',
    run: async ({ v }) => {
      await v.untilSelector('.add-project-card')
      v.click('.add-project-card')
      await v.untilSelector('.project-wizard')
      v.click('.project-wizard .form-grid .app-select-trigger')
      await v.untilSelector('.app-select-list')
      return 'select open'
    },
  },
  {
    name: 'worktree-manager',
    title: '工作树管理弹窗',
    ready: '.worktree-manager-dialog',
    run: async ({ v }) => {
      v.click('[aria-label="工作树管理"]')
      await v.untilSelector('.worktree-manager-dialog')
      return 'worktrees'
    },
  },
  {
    name: 'project-git',
    title: '项目 Git 分支弹窗',
    ready: '.project-git-dialog',
    run: async ({ v }) => {
      await v.untilSelector('.board-column[data-column="project"] .board-card')
      v.ctxmenuSel('.board-column[data-column="project"] .board-card', 120, 120)
      await v.untilSelector('.card-context-menu')
      v.clickText('.card-context-menu button', 'Git 分支管理')
      await v.untilSelector('.project-git-dialog')
      return 'git dialog'
    },
  },
  {
    name: 'execution-launch',
    title: '开发启动授权弹窗',
    ready: '.execution-launch-dialog',
    run: async ({ v }) => {
      await v.untilSelector('.board-column[data-column="ready"] .board-card[data-type="bug"]')
      v.ctxmenuSel('.board-column[data-column="ready"] .board-card[data-type="bug"]', 120, 120)
      await v.untilSelector('.card-context-menu')
      v.clickText('.card-context-menu button', '开发中')
      await v.untilSelector('.execution-launch-dialog')
      return 'execution launch'
    },
  },
  {
    name: 'project-review',
    title: '项目 AI 审查弹窗',
    ready: '.project-review-dialog',
    run: async ({ v }) => {
      await v.untilSelector('.board-column[data-column="project"] .board-card')
      v.ctxmenuSel('.board-column[data-column="project"] .board-card', 120, 120)
      await v.untilSelector('.card-context-menu')
      v.clickText('.card-context-menu button', 'AI 审查项目')
      await v.untilSelector('.project-review-dialog')
      return 'project review'
    },
  },
  {
    name: 'tool-launch',
    title: '启动工具弹窗（终端）',
    ready: '.tool-launch-dialog',
    run: async ({ v }) => {
      await v.untilSelector('[title="在当前项目新建终端"]')
      v.click('[title="在当前项目新建终端"]')
      await v.untilSelector('.tool-launch-dialog')
      return 'tool launch'
    },
  },
  {
    name: 'retry-adapter',
    title: '换 CLI 重试弹窗',
    url: ({ cards }) => `?card=${cards.taskDev}`,
    ready: '.retry-adapter-dialog',
    run: async ({ v }) => {
      await v.until(() => v.qa('.detail-panel button').some(node => node.textContent.includes('换 CLI 重试')), 'retry button')
      v.clickText('.detail-panel button', '换 CLI 重试')
      await v.untilSelector('.retry-adapter-dialog')
      return 'retry adapter'
    },
  },
  {
    name: 'worktree-picker',
    title: '选择现有工作树弹窗',
    ready: '.worktree-picker-dialog',
    run: async ({ v }) => {
      await v.untilSelector('.board-column[data-column="ready"] .board-card[data-type="bug"]')
      v.ctxmenuSel('.board-column[data-column="ready"] .board-card[data-type="bug"]', 120, 120)
      await v.untilSelector('.card-context-menu')
      v.clickText('.card-context-menu button', '使用现有工作树')
      await v.untilSelector('.worktree-picker-dialog')
      return 'worktree picker'
    },
  },
  {
    name: 'terminal-window',
    title: '终端工具窗口',
    ready: '.terminal-panel',
    run: async ({ v }) => {
      await v.untilSelector('[title="在当前项目新建终端"]')
      v.click('[title="在当前项目新建终端"]')
      await v.untilSelector('.tool-launch-dialog')
      await v.until(() => {
        const button = v.qa('.tool-launch-dialog .dialog-actions .button-primary')[0]
        return button !== undefined && button.disabled === false
      }, 'tool launch button enabled')
      v.clickText('.tool-launch-dialog .dialog-actions .button-primary', '新建终端')
      await v.untilSelector('.terminal-panel')
      await v.until(() => !document.querySelector('.tool-launch-dialog'), 'launch dialog closed')
      return 'terminal'
    },
    teardown: async ({ v }) => {
      // Kill the PTY the server spawned for this window before the page goes away.
      const button = document.querySelector('[aria-label="关闭终端"]')
      if (button !== null) button.click()
    },
  },
  {
    name: 'agent-console',
    title: 'Agent 控制台窗口',
    ready: '.agent-panel',
    run: async ({ v }) => {
      await v.untilSelector('[title="在当前项目新建 Agent GUI"]')
      v.click('[title="在当前项目新建 Agent GUI"]')
      await v.untilSelector('.tool-launch-dialog')
      await v.until(() => {
        const button = v.qa('.tool-launch-dialog .dialog-actions .button-primary')[0]
        return button !== undefined && button.disabled === false
      }, 'tool launch button enabled')
      v.clickText('.tool-launch-dialog .dialog-actions .button-primary', '打开工作台')
      await v.untilSelector('.agent-panel')
      return 'agent console'
    },
  },
  {
    name: 'two-windows',
    title: '终端 + Agent GUI 双窗平铺',
    ready: '.terminal-panel',
    run: async ({ v }) => {
      // 两个窗口都必须走坞里的真实入口；视口不够宽时后开的窗会挤掉先开的，
      // 所以这里只断言两个面板都在 DOM 里，不断言同时可见。
      const launch = async (kind) => {
        const trigger = kind === 'terminal' ? '[title="在当前项目新建终端"]' : '[title="在当前项目新建 Agent GUI"]'
        await v.untilSelector(trigger)
        v.click(trigger)
        await v.untilSelector('.tool-launch-dialog')
        await v.until(() => {
          const button = v.qa('.tool-launch-dialog .dialog-actions .button-primary')[0]
          return button !== undefined && button.disabled === false
        }, 'tool launch button enabled')
        v.clickText('.tool-launch-dialog .dialog-actions .button-primary', kind === 'terminal' ? '新建终端' : '打开工作台')
        await v.until(() => document.querySelector('.tool-launch-dialog') === null, 'launch dialog closed')
      }
      await launch('terminal')
      await v.untilSelector('.terminal-panel')
      await launch('agent')
      await v.untilSelector('.agent-panel')
      const shown = v.qa('.tool-window:not(.minimized)')
      if (shown.length === 0) throw new Error('visual: no visible tool window after opening two')
      return `shown=${shown.length} panels=${v.qa('.tool-window').length}`
    },
    teardown: async () => {
      // Kill the PTY the server spawned for the terminal window before the page goes away.
      const button = document.querySelector('[aria-label="关闭终端"]')
      if (button !== null) button.click()
    },
  },
  {
    name: 'mobile-board',
    title: '移动端单列看板（开发中列）',
    ready: '.board-grid',
    run: async ({ v }) => {
      await v.until(() => v.qa('.mobile-column-tabs button').length > 0, 'mobile tabs')
      v.clickText('.mobile-column-tabs button', '开发中')
      await v.until(() => v.qa('.board-column.mobile-active').length === 1, 'single active column')
      return `active=${document.querySelector('.board-column.mobile-active')?.dataset.column ?? ''}`
    },
  },
]

export function stateByName(name) {
  const state = STATES.find(item => item.name === name)
  if (state === undefined) {
    throw new Error(`Unknown state "${name}". Known states: ${STATE_NAMES.join(', ')}`)
  }
  return state
}

import type { Config, GlobalSettings } from '@zephyr-kanban/core'

export type SettingsCategoryId = 'cli' | 'prompts' | 'orchestration' | 'git' | 'appearance' | 'security'

/** 兼容旧版 initialTab 命名与新版分类 ID。 */
export type SettingsInitialTab =
  | SettingsCategoryId
  | 'general'
  | 'workflow'
  | 'routing-log'
  | 'terminal'
  | 'tokens'

export interface SettingsAnchor {
  readonly id: string
  readonly label: string
}

export interface SettingsCategoryDef {
  readonly id: SettingsCategoryId
  readonly group: 1 | 2
  readonly label: string
  readonly desc: string
  readonly anchors: readonly SettingsAnchor[]
}

export interface SettingsSearchItem {
  readonly key: string
  readonly cat: SettingsCategoryId
  readonly anchorId?: string
  readonly title: string
  readonly desc: string
  readonly keywords: string
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryDef[] = [
  {
    id: 'cli',
    group: 1,
    label: 'CLI 与模型',
    desc: '独立配置每个 CLI 的模型、权限与思考强度；无需切换全局默认 CLI 即可调整任意工具。',
    anchors: [
      { id: 'sec-default-cli', label: '默认与单 CLI 配置' },
      { id: 'sec-assistant-memory', label: '助手内存保护' },
      { id: 'sec-purpose-route', label: '主控与用途路由' },
      { id: 'sec-diff-route', label: '难度档与角色覆盖' },
    ],
  },
  {
    id: 'prompts',
    group: 1,
    label: '提示词与习惯',
    desc: '统一管理系统提示词、技术栈自动模板与协同角色模板，清晰呈现注入顺序。',
    anchors: [
      { id: 'sec-prompt-auto', label: '自动注入' },
      { id: 'sec-prompt-global', label: '全局系统提示词' },
      { id: 'sec-prompt-profiles', label: '技术栈模板' },
      { id: 'sec-prompt-roles', label: '角色模板' },
    ],
  },
  {
    id: 'orchestration',
    group: 1,
    label: '编排与验收',
    desc: '收口编排总控、审批闸门、统一超时口径与自动验收环境，支持全局与项目级覆盖。',
    anchors: [
      { id: 'sec-orch-core', label: '总控与审批' },
      { id: 'sec-orch-verify', label: '批次与验收环境' },
      { id: 'sec-orch-limits', label: '时限与预算' },
    ],
  },
  {
    id: 'git',
    group: 2,
    label: 'Git 与工作树',
    desc: '统一管理分支合并策略、工作树拆分与槽位池、非隔离自动提交与提交模板。',
    anchors: [
      { id: 'sec-git-merge', label: '合并策略' },
      { id: 'sec-git-worktree', label: '工作树与槽位' },
      { id: 'sec-git-commit', label: '自动提交' },
    ],
  },
  {
    id: 'appearance',
    group: 2,
    label: '外观与终端',
    desc: '清晰区分「仅本机浏览器」与「全局同步」偏好，终端字体与光标调整实时可见。',
    anchors: [
      { id: 'sec-ui-board', label: '看板与界面' },
      { id: 'sec-ui-terminal', label: '终端外观与预览' },
    ],
  },
  {
    id: 'security',
    group: 2,
    label: '安全与令牌',
    desc: '高风险无沙箱权限总闸、局域网/移动端 API 访问令牌与当前登录会话管理。',
    anchors: [
      { id: 'sec-sec-perm', label: '权限安全闸门' },
      { id: 'sec-sec-tokens', label: 'API 访问令牌' },
    ],
  },
]

export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchItem[] = [
  { key: 'defaultAdapter', cat: 'cli', anchorId: 'sec-default-cli', title: '兜底默认 CLI Agent', desc: '未显式指定或命中路由时的默认执行器', keywords: 'cli agent adapter codex claude kimi opencode 默认' },
  { key: 'cliProfiles', cat: 'cli', anchorId: 'sec-default-cli', title: '单 CLI 模型 / 权限 / 思考强度', desc: '为 Codex、Claude、Kimi 等分别独立配置参数', keywords: '模型 model 权限 permission 思考强度 effort claude codex' },
  { key: 'assistantMemory', cat: 'cli', anchorId: 'sec-assistant-memory', title: 'AI 助手内存保护', desc: '为系统预留内存，限制单轮对话及其子进程的内存用量', keywords: 'memory ram 内存 限制 卡死 资源 预留 对话 助手' },
  { key: 'masterAdapter', cat: 'cli', anchorId: 'sec-purpose-route', title: '主控 Agent（Lead）CLI 与模型', desc: '负责拆解与分派的主控 Agent', keywords: 'master lead 主控 编排 路由' },
  { key: 'purposeRoutings', cat: 'cli', anchorId: 'sec-purpose-route', title: '用途路由表', desc: '按开发 / 返工 / 审计 / 文档等用途分配 CLI 与模型', keywords: '用途 路由 audit 审计 返工 文档 备忘' },
  { key: 'difficultyConfigs', cat: 'cli', anchorId: 'sec-diff-route', title: '难度档路由与协同角色覆盖', desc: '按轻量 / 标准 / 重型任务或协同角色分配模型与超时', keywords: '难度 light standard heavy 角色 backend frontend split' },
  { key: 'autoLoadRepoRules', cat: 'prompts', anchorId: 'sec-prompt-auto', title: '自动读取 AGENTS.md / CLAUDE.md 与运行环境', desc: '统一注入所有 CLI，自动探测 OS 与脚本', keywords: 'agents claude 规则 仓库 环境 画像 提示词' },
  { key: 'systemPrompt', cat: 'prompts', anchorId: 'sec-prompt-global', title: '全局系统提示词', desc: '所有项目默认注入的个人开发习惯', keywords: '系统 提示词 prompt 习惯 基线' },
  { key: 'promptProfiles', cat: 'prompts', anchorId: 'sec-prompt-profiles', title: '技术栈自动匹配模板', desc: '按依赖或特征文件自动注入 Vue / Prisma 等规范', keywords: '技术栈 vue nuxt prisma 模板 匹配' },
  { key: 'roleTemplates', cat: 'prompts', anchorId: 'sec-prompt-roles', title: '协同角色模板', desc: '管理 solo.execute、lead.analyze、lead.review 等版本化模板', keywords: '角色 模板 solo lead worker 提示词 变量 版本' },
  { key: 'orchestrationEnabled', cat: 'orchestration', anchorId: 'sec-orch-core', title: '启用编排模式与分诊方式', desc: '按自动分诊 / Solo / Lead 协同执行开发卡', keywords: '编排 协同 solo lead 自动分诊' },
  { key: 'approval', cat: 'orchestration', anchorId: 'sec-orch-core', title: '开发计划审批策略', desc: '按风险审批 / 始终审批 / 仅受限 CLI 及触发条件', keywords: '审批 风险 敏感路径 跨模块 并行' },
  { key: 'reviewOverview', cat: 'orchestration', anchorId: 'sec-orch-core', title: '项目审查后的知识提案', desc: '控制自动生成的概览待审阅卡', keywords: '知识库修改 自动提案 待审阅 卡片 项目概览 复审 OVERVIEW.md Initial project review' },
  { key: 'maxFiles', cat: 'orchestration', anchorId: 'sec-orch-verify', title: '单卡文件上限', desc: '限制计划内不同写入文件总数，支持卡片单独设置', keywords: '写入 范围 文件个数 过大 超限 拆分' },
  { key: 'pendingTestFiles', cat: 'orchestration', anchorId: 'sec-orch-verify', title: '待审批计划共用测试文件', desc: '共享分支串行复用普通测试，或等待原计划审批', keywords: '共享 复用 共用 测试 等待 计划 审批 冲突' },
  { key: 'testEnvironment', cat: 'orchestration', anchorId: 'sec-orch-verify', title: '批次处理与自动验收环境', desc: '批次失败行为、自动返工、测试数据准备、迁移状态与依赖安装', keywords: '验收 测试 环境 测试库 样本 数据库 MySQL Prisma Docker migrate status 检查迁移 test_database_url 依赖 缓存 自检 返工 批次 敏感路径 胶水' },
  { key: 'timeoutMinutes', cat: 'orchestration', anchorId: 'sec-orch-limits', title: '超时、并发与 Token 预算上限', desc: '统一整卡与单条命令超时、并发验收上限、日 Token 预算与日志保留', keywords: '超时 timeout 分钟 秒 预算 token 并发 内存 日志 保留' },
  { key: 'acceptancePolicy', cat: 'git', anchorId: 'sec-git-merge', title: '验收试运行方式', desc: '允许外部验证 / 仅看板启动器', keywords: '启动 试用 运行 验收 工作树' },
  { key: 'branchMerge', cat: 'git', anchorId: 'sec-git-merge', title: '独立分支合并时机、方式与清理', desc: '验收后合并 / 变基合并 / 仅快进 / 源分支清理', keywords: 'git 合并 merge rebase ff 分支' },
  { key: 'gitSplitGranularity', cat: 'git', anchorId: 'sec-git-worktree', title: '工作树拆分维度与槽位池', desc: '按任务卡 / 功能卡 / 文档拆分，控制常驻槽位与并行上限', keywords: '工作树 worktree 槽位 并行 引导 留存' },
  { key: 'gitCommitTemplate', cat: 'git', anchorId: 'sec-git-commit', title: '非隔离自动提交与 Commit 模板', desc: '自定义 {type}({scope}): {title} 并实时预览', keywords: 'commit 提交 模板 自动提交 文档路径' },
  { key: 'boardMode', cat: 'appearance', anchorId: 'sec-ui-board', title: '看板模式 / 卡片密度 / 列宽', desc: '仅本机浏览器生效的看板布局偏好', keywords: '看板 紧凑 标准 列宽 卡片 大小 外观' },
  { key: 'preferredFont', cat: 'appearance', anchorId: 'sec-ui-board', title: '界面优先字体', desc: '优先使用本机已安装字体', keywords: '字体 font 界面' },
  { key: 'terminalFontFamily', cat: 'appearance', anchorId: 'sec-ui-terminal', title: '终端字体 / 字号 / 行高 / 光标', desc: '带实时终端画面预览，兼容倍数与百分数行高', keywords: '终端 terminal 字号 行高 光标 闪烁' },
  { key: 'allowDangerousPermissionModes', cat: 'security', anchorId: 'sec-sec-perm', title: '编排允许危险权限档', desc: '控制是否允许无沙箱完全访问模式', keywords: '危险 权限 沙箱 yolo bypass 安全' },
  { key: 'tokens', cat: 'security', anchorId: 'sec-sec-tokens', title: 'API 访问令牌与登录会话', desc: '创建、复制、吊销移动端与局域网令牌或退出登录', keywords: '令牌 token api 手机 登出 退出 安全' },
]

export const PURPOSE_OPTIONS = [
  { value: 'development', label: '开发实现', hint: '拖入开发中后的编码执行' },
  { value: 'rework', label: '返工修复', hint: '评论触发的代码返工' },
  { value: 'project-audit', label: '项目审计', hint: '多模型审查的 audit 角色' },
  { value: 'audit-arbiter', label: '审查仲裁', hint: '多模型审查的 arbiter 角色' },
  { value: 'document-edit', label: '文档批改', hint: '文档审阅卡的评论批改' },
  { value: 'requirement-draft', label: '需求成文', hint: '需求讨论整理为规格' },
  { value: 'task-split', label: '拆任务', hint: '把功能拆成任务卡' },
  { value: 'memo-digest', label: '备忘整理', hint: '点击「AI 整理」时生成摘要和清单' },
] as const

export const DIFFICULTY_OPTIONS = [
  { value: 'light', label: '轻量', hint: '单文件、无验收清单、历史无返工' },
  { value: 'standard', label: '标准', hint: '多文件、有 checklist、常规返工' },
  { value: 'heavy', label: '重型', hint: '跨模块、历史返工 ≥ 1、允许拆 worker' },
] as const

export const RECOMMENDED_SYSTEM_PROMPT = [
  '- 全程使用简体中文输出（思考、排查、结论与提交说明均用中文，仅代码标识符/路径/命令保留原文）。',
  '- 修改代码前先核实仓库真实实现与调用链，禁止凭通用经验臆断。',
  '- 仅运行 package.json 中已存在的脚本做验证；除非任务明确要求，严禁擅自安装新依赖或修改 package.json/lockfile。',
  '- 改动尽量聚焦最小影响面，完成后简明列出改动文件与验证结果。',
].join('\n')

export const COLLAB_ROLE_LABELS: Readonly<Record<string, string>> = {
  split: '拆分者',
  lead: '主 Agent',
  backend: '后端',
  frontend: '前端',
  docs: '文档',
  test: '测试',
}

export function resolveInitialCategory(tab?: SettingsInitialTab): SettingsCategoryId {
  switch (tab) {
    case 'cli':
    case 'prompts':
    case 'orchestration':
    case 'git':
    case 'appearance':
    case 'security':
      return tab
    case 'workflow':
      return 'orchestration'
    case 'terminal':
      return 'appearance'
    case 'tokens':
      return 'security'
    case 'general':
    case 'routing-log':
    default:
      return 'cli'
  }
}

export interface EditablePromptProfile {
  id: string
  name: string
  enabled: boolean
  matchDepsText: string
  matchFilesText: string
  content: string
}

export interface UndoAction {
  label: string
  restore: () => Promise<void>
}

export type CollabConfigKey = keyof Config
export type GlobalSettingsKey = keyof GlobalSettings

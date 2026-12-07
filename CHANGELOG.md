# Changelog

所有值得注意的变更都将记录在此文件中。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.1.0] - 2026-12-06

### Added
- **多项目本地优先看板**：支持 `项目 / 需求池 / 待审阅 / 待开发 / 开发中 / 测试中 / 待发布 / 已上线` 全生命周期流转，SQLite 权威存储，Git Worktree 隔离开发与一键合并。
- **8 种 CLI Agent 适配**：内置 Claude Code、Codex、Command Code、Kimi Code、OpenCode、Pi、Antigravity（`agy`）与 DeepSeek Harness 桥接适配器；支持权限模式中文化、CLI 可用模型动态拉取、按 CLI 记忆默认模型与思考强度。
- **双入口交互式 AI 体验**：拆分为全局只读的 **AI 助手**（支持 `@卡片 / @文档` 引用与一键转卡）与卡片级读写的 **任务会话**（支持多窗口并排、后台运行、执行记录与项目记忆写入）。
- **多 Agent 编排运行组**：横向步骤条、交错「思考 → 输出」时间线、实时 Token/速度监控、单文件缺陷直通跳过冷启动、零耗时代码预切片与大文件符号索引、汇总阶段给出人工评判建议。
- **四层自动上下文注入**：全局系统提示词 + 技术栈自动匹配模板 + 项目 `AGENTS.md / CLAUDE.md` 自动加载 + 零耗时运行环境画像探测。
- **内置工程工作台与移动端 Web/PWA**：右侧可拖拽 Git Diff 抽屉（支持并排/上下视图与本次改动过滤）、项目知识库抽屉（`.zephyr/knowledge/`）、文档只读浏览与选区划词批注审阅、多项目悬浮 PTY 终端、待确认分类浮窗，以及面向手机浏览器的响应式底部抽屉与手势导航适配（`packages/mobile` 原生壳当前为 Experimental / WIP）。
- **安全与跨平台支持**：回环免登 + 非回环 Argon2id 口令 / HttpOnly Cookie + CSRF / Bearer Token 鉴权；原生兼容 Linux、macOS 与 Windows（ConPTY / `.cmd` shim / 进程树清理）。

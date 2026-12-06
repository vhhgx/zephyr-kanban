// 全局/需求会话绑定 CLI 适配器与底层会话 ID，支持无卡多轮续跑（adapter.resume）。
export const SESSION_AGENT_MIGRATION = `
ALTER TABLE requirement_sessions ADD COLUMN adapter_type TEXT;
ALTER TABLE requirement_sessions ADD COLUMN cli_session_id TEXT;
`

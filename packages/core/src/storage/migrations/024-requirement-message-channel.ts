// 需求会话消息区分正文与思考：思考单独落库后，重新打开会话仍能折叠显示，
// 而不是和正文混成一段。NULL 表示改造前的历史消息，按正文处理。
export const REQUIREMENT_MESSAGE_CHANNEL_MIGRATION = `
ALTER TABLE requirement_session_messages ADD COLUMN channel TEXT;
`

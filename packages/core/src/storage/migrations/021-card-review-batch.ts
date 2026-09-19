// 缺陷卡记录审查批次：复审时能把「哪张卡来自哪次交叉审查」串起来。
export const CARD_REVIEW_BATCH_MIGRATION = `
ALTER TABLE cards ADD COLUMN review_batch_id TEXT;
`

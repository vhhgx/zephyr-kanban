// 记录每次执行实际新增或修改的文件路径清单，供 Diff 抽屉精准展示「本次改动」。
export const EXECUTION_CHANGED_FILES_MIGRATION = `
ALTER TABLE executions ADD COLUMN changed_files_json TEXT;
`

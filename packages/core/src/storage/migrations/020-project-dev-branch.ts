// 项目级开发主分支：工作树基线与验收后的合并目标都读它，缺省时回退自动探测。
export const PROJECT_DEV_BRANCH_MIGRATION = `
ALTER TABLE projects ADD COLUMN dev_branch TEXT;
`

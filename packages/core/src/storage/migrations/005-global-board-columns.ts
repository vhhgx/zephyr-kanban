export const GLOBAL_BOARD_COLUMNS_MIGRATION = `
UPDATE columns SET name = '已上线' WHERE key = 'done';
INSERT OR IGNORE INTO columns (id, project_id, key, name, position, has_trigger, trigger_action_json)
SELECT project_id || ':archive', project_id, 'archive', '暂停/归档', 8, 0, NULL
FROM columns
GROUP BY project_id;
`

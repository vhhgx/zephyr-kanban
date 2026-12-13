import { VERSION_CARD_MIGRATION } from './025-version-card.js'

// Reuse the complete table definition and index set, preserving version membership.
export const SYSTEM_CARDS_MIGRATION =
  VERSION_CARD_MIGRATION.replace(
    "'memo', 'version'",
    "'memo', 'version', 'refactor', 'contract', 'integration', 'decision'",
  ).replace('review_batch_id, NULL, created_at', 'review_batch_id, version_card_id, created_at') +
  `
ALTER TABLE cards ADD COLUMN repo_scope TEXT NOT NULL DEFAULT '[]';
`

export const SYSTEM_MIGRATION = `
CREATE TABLE IF NOT EXISTS system_repos (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 name TEXT NOT NULL, path TEXT NOT NULL, dev_branch TEXT, is_primary INTEGER NOT NULL DEFAULT 0,
 UNIQUE(project_id,path)
);
CREATE UNIQUE INDEX IF NOT EXISTS primary_repo ON system_repos(project_id) WHERE is_primary=1;
CREATE TABLE IF NOT EXISTS system_modules (
 id TEXT PRIMARY KEY, repo_id TEXT NOT NULL REFERENCES system_repos(id) ON DELETE CASCADE,
 name TEXT NOT NULL, sub_path TEXT NOT NULL, role TEXT NOT NULL, owners TEXT NOT NULL DEFAULT '[]',
 adapter TEXT, model TEXT, UNIQUE(repo_id,sub_path)
);
CREATE TRIGGER IF NOT EXISTS project_default_repo AFTER INSERT ON projects BEGIN
 INSERT INTO system_repos VALUES(NEW.id,NEW.id,NEW.name,NEW.path,NEW.dev_branch,1);
 INSERT INTO system_modules(id,repo_id,name,sub_path,role) VALUES(NEW.id,NEW.id,NEW.name,'.','fullstack');
END;
CREATE TRIGGER IF NOT EXISTS sync_project_repo AFTER UPDATE OF dev_branch,path ON projects BEGIN
 UPDATE system_repos SET path=NEW.path, dev_branch=NEW.dev_branch WHERE id=NEW.id;
END;
INSERT OR IGNORE INTO system_repos SELECT id,id,name,path,dev_branch,1 FROM projects;
INSERT OR IGNORE INTO system_modules(id,repo_id,name,sub_path,role)
 SELECT id,id,name,'.','fullstack' FROM projects WHERE NOT EXISTS(SELECT 1 FROM system_modules m WHERE m.repo_id=projects.id);
`

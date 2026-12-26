-- sqlite3 -bail on an offline backup only. Keep non-default flags for the next upgrade.
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TEMP TABLE guardSidebar(ok INTEGER CHECK(ok=1));
INSERT INTO guardSidebar SELECT user_version=14
 AND NOT EXISTS(SELECT 1 FROM task_graphs WHERE status IN ('running','waiting_approval','interrupted'))
 AND NOT EXISTS(SELECT 1 FROM task_nodes WHERE status IN ('running','waiting_approval','ready','pending'))
 AND NOT EXISTS(SELECT 1 FROM agent_messages WHERE status IN ('accepted','queued','delivered'))
 FROM pragma_user_version;
DROP TABLE guardSidebar;
CREATE TABLE sidebar_v14_backup(
  id TEXT PRIMARY KEY REFERENCES task_graphs ON DELETE CASCADE,
  pinned INTEGER NOT NULL, archived INTEGER NOT NULL);
INSERT INTO sidebar_v14_backup SELECT id,pinned,archived FROM task_graphs WHERE pinned OR archived;
ALTER TABLE task_graphs DROP COLUMN archived;
ALTER TABLE task_graphs DROP COLUMN pinned;
PRAGMA user_version=13;
COMMIT;

-- sqlite3 -bail on an offline backup only. Discards decisions, history and presets.
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TEMP TABLE guard10b(ok INTEGER CHECK(ok=1));
INSERT INTO guard10b SELECT user_version=10
 AND NOT EXISTS(SELECT 1 FROM task_graphs WHERE status IN ('running','waiting_approval','interrupted'))
 AND NOT EXISTS(SELECT 1 FROM task_nodes WHERE status IN ('running','waiting_approval','ready','pending'))
 AND NOT EXISTS(SELECT 1 FROM agent_messages WHERE status IN ('accepted','queued','delivered'))
 FROM pragma_user_version;
DROP TABLE guard10b;
UPDATE role_threads SET status='invalidated', reanchor=1 WHERE graphId IN
 (SELECT id FROM task_graphs WHERE workspaceId IN (SELECT workspaceId FROM workspace_memory_meta));
ALTER TABLE role_threads DROP COLUMN memoryVersion;
DROP TABLE workspace_decisions;
DROP TABLE workspace_memory_meta;
DROP TABLE workflow_presets;
PRAGMA user_version=9;
COMMIT;

-- sqlite3 -bail on an offline backup only. Discards global playbooks and bindings.
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TEMP TABLE guard12b(ok INTEGER CHECK(ok=1));
INSERT INTO guard12b SELECT user_version=11
 AND NOT EXISTS(SELECT 1 FROM task_graphs WHERE status IN ('running','waiting_approval','interrupted'))
 AND NOT EXISTS(SELECT 1 FROM task_nodes WHERE status IN ('running','waiting_approval','ready','pending'))
 AND NOT EXISTS(SELECT 1 FROM agent_messages WHERE status IN ('accepted','queued','delivered'))
 FROM pragma_user_version;
DROP TABLE guard12b;
UPDATE role_threads SET status='invalidated', reanchor=1 WHERE graphId IN
 (SELECT id FROM task_graphs WHERE json_extract(policy,'$.playbook') IS NOT NULL);
UPDATE task_graphs SET policy=json_remove(policy,'$.playbook') WHERE json_extract(policy,'$.playbook') IS NOT NULL;
DROP TABLE workspace_playbooks;
DROP TABLE team_playbooks;
PRAGMA user_version=10;
COMMIT;

-- sqlite3 -bail on an offline backup only. Discards all webhooks and their private values.
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TEMP TABLE guardB(ok INTEGER CHECK(ok=1));
INSERT INTO guardB SELECT user_version=13
 AND NOT EXISTS(SELECT 1 FROM task_graphs WHERE status IN ('running','waiting_approval','interrupted'))
 AND NOT EXISTS(SELECT 1 FROM task_nodes WHERE status IN ('running','waiting_approval','ready','pending'))
 AND NOT EXISTS(SELECT 1 FROM agent_messages WHERE status IN ('accepted','queued','delivered'))
 FROM pragma_user_version;
DROP TABLE guardB;
DROP TABLE webhook_private;
DROP TABLE webhooks;
PRAGMA user_version=12;
COMMIT;

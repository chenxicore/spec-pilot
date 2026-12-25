-- sqlite3 -bail on an offline backup only. Discards 9B mail, participant bindings and ledger.
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TEMP TABLE phase9b_guard(ok INTEGER CHECK(ok=1));
INSERT INTO phase9b_guard SELECT user_version=8
 AND NOT EXISTS(SELECT 1 FROM task_graphs WHERE status IN ('running','waiting_approval','interrupted'))
 AND NOT EXISTS(SELECT 1 FROM task_nodes WHERE status IN ('running','waiting_approval','pending','ready'))
 AND NOT EXISTS(SELECT 1 FROM agent_messages WHERE status IN ('accepted','queued','delivered'))
 AND NOT EXISTS(SELECT 1 FROM worktrees) FROM pragma_user_version;
DROP TABLE phase9b_guard;
DROP TABLE ledger;
DROP TABLE agent_messages;
DROP TABLE participants;
ALTER TABLE role_threads DROP COLUMN ledgerSeq;
UPDATE role_threads SET status='invalidated';
UPDATE policy_rules SET rule=json_remove(rule,'$.maxDispatches') WHERE kind='desktop';
UPDATE task_graphs SET policy=json_remove(policy,'$.maxDispatches') WHERE policy IS NOT NULL;
PRAGMA user_version=7;
COMMIT;

-- Offline backup only, sqlite3 -bail. Keep history; never collapse worker sessions into direct threads.
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TEMP TABLE phase9_guard(ok INTEGER CHECK(ok=1));
INSERT INTO phase9_guard SELECT user_version=7
  AND NOT EXISTS(SELECT 1 FROM task_graphs WHERE status IN ('running','waiting_approval'))
  AND NOT EXISTS(SELECT 1 FROM task_nodes WHERE status IN ('running','waiting_approval'))
  AND NOT EXISTS(SELECT 1 FROM worktrees) FROM pragma_user_version;
DROP TABLE phase9_guard;
CREATE TABLE threads6(graphId TEXT REFERENCES task_graphs ON DELETE CASCADE,roleId TEXT REFERENCES roles,provider TEXT,model TEXT DEFAULT '',sessionId TEXT NOT NULL,lastTurnId TEXT,archiveRef TEXT,usage TEXT,status TEXT NOT NULL DEFAULT 'clean' CHECK(status IN ('clean','dirty','invalidated')),gitHead TEXT,worktreeId TEXT NOT NULL DEFAULT '',rounds INTEGER DEFAULT 0,reanchor INTEGER DEFAULT 0,PRIMARY KEY(graphId,roleId,provider,model,worktreeId));
INSERT INTO threads6 SELECT graphId,roleId,provider,model,sessionId,lastTurnId,archiveRef,usage,status,gitHead,worktreeId,rounds,reanchor FROM role_threads WHERE slot='';
UPDATE threads6 SET status='dirty';
DROP TABLE role_threads;
ALTER TABLE threads6 RENAME TO role_threads;
DROP INDEX active_writer;
ALTER TABLE task_nodes DROP COLUMN slot;
ALTER TABLE task_nodes DROP COLUMN planVersion;
ALTER TABLE task_nodes DROP COLUMN writeAccess;
ALTER TABLE task_nodes DROP COLUMN workingDir;
ALTER TABLE task_graphs DROP COLUMN lead;
ALTER TABLE task_graphs DROP COLUMN planVersion;
UPDATE policy_rules SET rule=json_set(json_remove(rule,'$.maxSteps'),'$.maxNodes',min(8,coalesce(json_extract(rule,'$.maxNodes'),8))) WHERE kind='desktop';
PRAGMA user_version=6;
COMMIT;

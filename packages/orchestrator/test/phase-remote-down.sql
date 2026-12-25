-- sqlite3 -bail on an offline backup only. Discards all device sessions and pairing codes.
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TEMP TABLE guardRemote(ok INTEGER CHECK(ok=1));
INSERT INTO guardRemote SELECT user_version=12
 AND NOT EXISTS(SELECT 1 FROM task_graphs WHERE status IN ('running','waiting_approval','interrupted'))
 AND NOT EXISTS(SELECT 1 FROM task_nodes WHERE status IN ('running','waiting_approval','ready','pending'))
 AND NOT EXISTS(SELECT 1 FROM agent_messages WHERE status IN ('accepted','queued','delivered'))
 FROM pragma_user_version;
DROP TABLE guardRemote;
DROP TABLE pairing_codes;
DROP TABLE devices;
PRAGMA user_version=11;
COMMIT;

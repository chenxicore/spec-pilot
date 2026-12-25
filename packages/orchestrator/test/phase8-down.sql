-- Offline only. Use sqlite3 -bail on a backup of an idle v6 database. Removes local credentials.
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
CREATE TEMP TABLE phase8_guard(ok INTEGER CHECK(ok=1));
INSERT INTO phase8_guard SELECT user_version=6 AND NOT EXISTS(SELECT 1 FROM task_graphs WHERE status IN ('running','waiting_approval')) FROM pragma_user_version;
DROP TABLE phase8_guard;
DELETE FROM policy_rules WHERE kind='agent' AND (id LIKE 'agent:local-%' OR id='agent:opencode');
-- Remove incompatible role defaults, not the whole workspace policy or historical nodes.
UPDATE policy_rules SET rule=json_remove(rule,'$.thinking.provider','$.thinking.model') WHERE kind='desktop' AND json_extract(rule,'$.thinking.provider') NOT IN ('antigravity','claude','codex');
UPDATE policy_rules SET rule=json_remove(rule,'$.execution.provider','$.execution.model') WHERE kind='desktop' AND json_extract(rule,'$.execution.provider') NOT IN ('antigravity','claude','codex');
UPDATE policy_rules SET rule=json_remove(rule,'$.review.provider','$.review.model') WHERE kind='desktop' AND json_extract(rule,'$.review.provider') NOT IN ('antigravity','claude','codex');
UPDATE workspaces SET config=NULL WHERE config LIKE 'local-%' OR config='opencode';
DELETE FROM role_threads WHERE provider LIKE 'local-%' OR provider='opencode';
DROP TABLE agent_private;
DROP TABLE local_agents;
PRAGMA user_version=5;
COMMIT;

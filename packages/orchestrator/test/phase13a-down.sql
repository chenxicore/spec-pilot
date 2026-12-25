-- Offline before running a pre-13A build. Back up first: removes CLI registrations (including private values).
PRAGMA foreign_keys=ON;
BEGIN IMMEDIATE;
DELETE FROM policy_rules WHERE kind='agent' AND id IN (SELECT 'agent:' || id FROM local_agents WHERE id GLOB 'cli-*');
DELETE FROM local_agents WHERE id GLOB 'cli-*';
COMMIT;

import { registerSearch, migrateSearch } from './search';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve, dirname, relative } from 'node:path';
import { homedir } from 'node:os';
import { chmodSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { localContextPathPolicy as policy } from '../../../src/services/conversation-file-context';

export function protect(path: string) {
  const legacy = join(homedir(), '.local/share/specpilot/data');
  if (policy.inside(legacy, path) || policy.inside(path, legacy) || /(^|[\\/])\.specpilot([\\/]|$)/i.test(path))
    throw Error('保留路径');
}
export function dataRoot(
  path = process.env.SPECPILOT_DESKTOP_DATA_DIR || join(homedir(), '.local/share/specpilot-desktop'),
) {
  const root = resolve(path);
  protect(root);
  let parent = root;
  while (!existsSync(parent)) parent = dirname(parent);
  protect(resolve(realpathSync.native(parent), relative(parent, root)));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return realpathSync.native(root);
}
export function transaction<T>(db: DatabaseSync, fn: () => T) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export function database(root: string) {
  const path = join(root, 'specpilot.db');
  const db = new DatabaseSync(path);
  if (process.platform !== 'win32') chmodSync(path, 0o600);
  db.exec(
    'PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL',
  );
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  if (version === 0)
    transaction(db, () =>
      db.exec(`
 CREATE TABLE workspaces(id TEXT PRIMARY KEY,path TEXT UNIQUE NOT NULL,config TEXT,created INTEGER DEFAULT(unixepoch()));
 CREATE TABLE roles(id TEXT PRIMARY KEY,name TEXT NOT NULL,provider TEXT,model TEXT,config TEXT);
 INSERT INTO roles(id,name) VALUES('direct','Agent');
 CREATE TABLE policy_rules(id TEXT PRIMARY KEY,roleId TEXT REFERENCES roles,kind TEXT,rule TEXT,enabled INTEGER DEFAULT 1);
 CREATE TABLE task_graphs(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,title TEXT,status TEXT,branch TEXT,updated INTEGER);
 CREATE TABLE task_anchors(id TEXT PRIMARY KEY,graphId TEXT REFERENCES task_graphs ON DELETE CASCADE,kind TEXT,content TEXT,locked INTEGER DEFAULT 0);
 CREATE TABLE task_nodes(id TEXT PRIMARY KEY,graphId TEXT NOT NULL REFERENCES task_graphs ON DELETE CASCADE,roleId TEXT REFERENCES roles,provider TEXT,status TEXT,prompt TEXT,reply TEXT DEFAULT '',tools TEXT DEFAULT '[]',pending TEXT,usage TEXT,error TEXT,pid INTEGER,reused INTEGER,created INTEGER,dependencies TEXT DEFAULT '[]');
 CREATE UNIQUE INDEX single_active ON task_nodes(graphId) WHERE status='running';
 CREATE TABLE worktrees(id TEXT PRIMARY KEY,graphId TEXT REFERENCES task_graphs ON DELETE CASCADE,path TEXT,branch TEXT,baseRef TEXT,status TEXT);
 CREATE TABLE role_threads(graphId TEXT REFERENCES task_graphs ON DELETE CASCADE,roleId TEXT REFERENCES roles,provider TEXT,model TEXT DEFAULT '',sessionId TEXT NOT NULL,lastTurnId TEXT,archiveRef TEXT,usage TEXT,PRIMARY KEY(graphId,roleId,provider,model));
 CREATE TABLE artifacts(id TEXT PRIMARY KEY,nodeId TEXT REFERENCES task_nodes ON DELETE CASCADE,path TEXT,kind TEXT,diff TEXT,content BLOB);
 CREATE TABLE events(seq INTEGER PRIMARY KEY,graphId TEXT REFERENCES task_graphs ON DELETE CASCADE,nodeId TEXT REFERENCES task_nodes ON DELETE CASCADE,body TEXT NOT NULL);
 PRAGMA user_version=1;`),
    );
  else if (typeof version !== 'number' || version < 1 || version > 14) throw Error('未知数据库版本');
  if (Number(version) < 2)
    transaction(db, () =>
      db.exec(`
  ALTER TABLE worktrees ADD COLUMN port INTEGER;
  ALTER TABLE worktrees ADD COLUMN handle TEXT;
  ALTER TABLE worktrees ADD COLUMN target TEXT;
  ALTER TABLE worktrees ADD COLUMN conflicts TEXT;
  ALTER TABLE worktrees ADD COLUMN resolvedBase TEXT;
  PRAGMA user_version=2;`),
    );
  if (Number(version) < 3)
    transaction(db, () =>
      db.exec(`
 INSERT INTO roles(id,name) VALUES('thinking','方案'),('execution','实施'),('review','独审');
 ALTER TABLE role_threads ADD COLUMN status TEXT NOT NULL DEFAULT 'clean' CHECK(status IN ('clean','dirty','invalidated'));
 ALTER TABLE role_threads ADD COLUMN gitHead TEXT;
 ALTER TABLE role_threads ADD COLUMN worktreeId TEXT;
 ALTER TABLE role_threads ADD COLUMN rounds INTEGER DEFAULT 0;
 ALTER TABLE role_threads ADD COLUMN reanchor INTEGER DEFAULT 0;
 ALTER TABLE task_nodes ADD COLUMN sessionId TEXT;
 ALTER TABLE task_nodes ADD COLUMN worktreeId TEXT;
 ALTER TABLE task_nodes ADD COLUMN checkpoint TEXT;
 ALTER TABLE task_nodes ADD COLUMN attempt TEXT;
 ALTER TABLE task_nodes ADD COLUMN detail TEXT;
 ALTER TABLE task_graphs ADD COLUMN policy TEXT;
 DROP INDEX single_active;
 PRAGMA user_version=3;`),
    );
  if (Number(version) < 4)
    transaction(db, () =>
      db.exec(`
  CREATE TABLE branches(graphId TEXT REFERENCES task_graphs ON DELETE CASCADE,roleId TEXT REFERENCES roles,provider TEXT,model TEXT DEFAULT '',sessionId TEXT NOT NULL,lastTurnId TEXT,archiveRef TEXT,usage TEXT,status TEXT NOT NULL DEFAULT 'clean' CHECK(status IN ('clean','dirty','invalidated')),gitHead TEXT,worktreeId TEXT NOT NULL DEFAULT '',rounds INTEGER DEFAULT 0,reanchor INTEGER DEFAULT 0,PRIMARY KEY(graphId,roleId,provider,model,worktreeId));
  INSERT INTO branches SELECT graphId,roleId,provider,model,sessionId,lastTurnId,archiveRef,usage,status,gitHead,coalesce(worktreeId,''),rounds,reanchor FROM role_threads;
  DROP TABLE role_threads;
  ALTER TABLE branches RENAME TO role_threads;
  PRAGMA user_version=4;`),
    );
  if (Number(version) < 5)
    transaction(db, () =>
      db.exec(`
 CREATE TABLE skill_settings(space TEXT REFERENCES workspaces(id) ON DELETE CASCADE,skill TEXT,enabled INTEGER NOT NULL,PRIMARY KEY(space,skill));
 CREATE TABLE mcp_servers(id TEXT PRIMARY KEY, space TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, config TEXT NOT NULL, verified TEXT, tools TEXT);
 CREATE TABLE mcp_private(id TEXT PRIMARY KEY REFERENCES mcp_servers(id) ON DELETE CASCADE, valuesJson TEXT NOT NULL);
 CREATE TABLE mcp_grants(space TEXT REFERENCES workspaces(id) ON DELETE CASCADE,server TEXT REFERENCES mcp_servers(id) ON DELETE CASCADE,PRIMARY KEY(space,server));
 PRAGMA user_version=5;`),
    );
  if (Number(version) < 6)
    transaction(db, () =>
      db.exec(`
    CREATE TABLE local_agents(id TEXT PRIMARY KEY,config TEXT NOT NULL);
    CREATE TABLE agent_private(id TEXT PRIMARY KEY REFERENCES local_agents ON DELETE CASCADE,valuesJson TEXT NOT NULL);
    PRAGMA user_version=6;`),
    );
  if (Number(version) < 7)
    transaction(db, () =>
      db.exec(`
    CREATE TABLE threads7(graphId TEXT REFERENCES task_graphs ON DELETE CASCADE,roleId TEXT REFERENCES roles,provider TEXT,model TEXT DEFAULT '',sessionId TEXT NOT NULL,lastTurnId TEXT,archiveRef TEXT,usage TEXT,status TEXT NOT NULL DEFAULT 'clean' CHECK(status IN ('clean','dirty','invalidated')),gitHead TEXT,worktreeId TEXT NOT NULL DEFAULT '',rounds INTEGER DEFAULT 0,reanchor INTEGER DEFAULT 0,slot TEXT NOT NULL DEFAULT '',configHash TEXT NOT NULL DEFAULT '',PRIMARY KEY(graphId,roleId,slot,provider,model,worktreeId));
    INSERT INTO threads7(graphId,roleId,provider,model,sessionId,lastTurnId,archiveRef,usage,status,gitHead,worktreeId,rounds,reanchor) SELECT graphId,roleId,provider,model,sessionId,lastTurnId,archiveRef,usage,status,gitHead,worktreeId,rounds,reanchor FROM role_threads;
    DROP TABLE role_threads;
    ALTER TABLE threads7 RENAME TO role_threads;
    ALTER TABLE task_nodes ADD COLUMN slot TEXT NOT NULL DEFAULT '';
    ALTER TABLE task_nodes ADD COLUMN planVersion INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE task_nodes ADD COLUMN writeAccess INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE task_nodes ADD COLUMN workingDir TEXT NOT NULL DEFAULT '';
    ALTER TABLE task_graphs ADD COLUMN lead TEXT;
    ALTER TABLE task_graphs ADD COLUMN planVersion INTEGER NOT NULL DEFAULT 1;
    UPDATE task_nodes SET writeAccess=1 WHERE roleId='execution' AND NOT EXISTS (
      SELECT 1 FROM task_graphs g WHERE g.id=task_nodes.graphId AND json_extract(g.policy,'$.execution.readOnly')=1);
    UPDATE task_nodes SET workingDir=coalesce((SELECT path FROM worktrees WHERE id=task_nodes.worktreeId),
      (SELECT path FROM workspaces w JOIN task_graphs g ON g.workspaceId=w.id WHERE g.id=task_nodes.graphId),'')
      WHERE status='running';
    CREATE UNIQUE INDEX active_writer ON task_nodes(workingDir)
      WHERE status='running' AND writeAccess=1 AND workingDir<>'';
    PRAGMA user_version=7;`),
    );
  if (Number(version) < 8)
    transaction(db, () =>
      db.exec(`
    CREATE TABLE participants(
      id TEXT PRIMARY KEY, workspaceId TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,
      graphId TEXT NOT NULL REFERENCES task_graphs ON DELETE CASCADE,
      handle TEXT NOT NULL, label TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL DEFAULT '',
      roleId TEXT NOT NULL REFERENCES roles, writeAccess INTEGER NOT NULL DEFAULT 0,
      worktreeId TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'idle'
        CHECK(status IN ('idle','queued','running','waiting','blocked','retired')),
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, UNIQUE(graphId,handle));
    CREATE TABLE agent_messages(
      id TEXT PRIMARY KEY, graphId TEXT NOT NULL REFERENCES task_graphs ON DELETE CASCADE,
      idempotencyKey TEXT NOT NULL, fromHandle TEXT NOT NULL, toHandle TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('dispatch','followup','ask','reply','handoff','user_steer','system_fact')),
      replyToId TEXT REFERENCES agent_messages, body TEXT NOT NULL CHECK(length(CAST(body AS BLOB))<=4096),
      status TEXT NOT NULL DEFAULT 'accepted' CHECK(status IN ('accepted','queued','delivered','handled','failed','expired')),
      nodeId TEXT REFERENCES task_nodes ON DELETE SET NULL, error TEXT, createdAt INTEGER NOT NULL,
      deliveredAt INTEGER, handledAt INTEGER, UNIQUE(graphId,idempotencyKey));
    CREATE INDEX idx_messages_inbox ON agent_messages(graphId,toHandle,status,createdAt);
    CREATE UNIQUE INDEX one_reply ON agent_messages(replyToId) WHERE kind='reply';
    CREATE TABLE ledger(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, graphId TEXT NOT NULL REFERENCES task_graphs ON DELETE CASCADE,
      participantHandle TEXT NOT NULL, nodeId TEXT REFERENCES task_nodes ON DELETE SET NULL, attempt TEXT,
      worktreeId TEXT NOT NULL DEFAULT '', eventType TEXT NOT NULL, baseHead TEXT NOT NULL DEFAULT '',
      checkpoint TEXT NOT NULL DEFAULT '', filesJson TEXT NOT NULL DEFAULT '[]', verdict TEXT,
      summary TEXT NOT NULL DEFAULT '' CHECK(length(summary)<=200), createdAt INTEGER NOT NULL);
    CREATE INDEX idx_ledger_graph ON ledger(graphId,seq);
    ALTER TABLE role_threads ADD COLUMN ledgerSeq INTEGER NOT NULL DEFAULT 0;
    PRAGMA user_version=8;`),
    );
  registerSearch(db);
  if (Number(version) < 9) transaction(db, () => migrateSearch(db));
  if (Number(version) < 10)
    transaction(db, () =>
      db.exec(`
    CREATE TABLE workspace_memory_meta(
      workspaceId TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
      version INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE workspace_decisions(
      id TEXT PRIMARY KEY,
      workspaceId TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,
      scopeJson TEXT NOT NULL,
      text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 300),
      reason TEXT CHECK(reason IS NULL OR length(reason)<=220),
      sourceId TEXT NOT NULL,
      sourceQuote TEXT NOT NULL CHECK(length(sourceQuote) BETWEEN 1 AND 500),
      status TEXT NOT NULL CHECK(status IN ('active','superseded','revoked')),
      replacedBy TEXT,
      revocationSourceJson TEXT,
      createdAt TEXT NOT NULL,
      invalidatedAt TEXT);
    CREATE INDEX idx_workspace_decisions ON workspace_decisions(workspaceId,status,createdAt);
    CREATE TABLE workflow_presets(
      id TEXT PRIMARY KEY,
      workspaceId TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
      configJson TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      UNIQUE(workspaceId,name));
    ALTER TABLE role_threads ADD COLUMN memoryVersion INTEGER NOT NULL DEFAULT 0;
    PRAGMA user_version=10;`),
    );
  if (Number(version) < 11)
    transaction(db, () =>
      db.exec(`
    CREATE TABLE team_playbooks(
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL CHECK(length(slug) BETWEEN 2 AND 32 AND slug GLOB '[a-z]*'
        AND slug NOT GLOB '*[^a-z0-9-]*' AND slug NOT IN ('team','review','clear')),
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
      summary TEXT NOT NULL DEFAULT '' CHECK(length(summary)<=160),
      configJson TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL);
    CREATE TABLE workspace_playbooks(
      workspaceId TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
      playbookId TEXT NOT NULL REFERENCES team_playbooks ON DELETE CASCADE,
      updatedAt INTEGER NOT NULL);
    PRAGMA user_version=11;`),
    );
  if (Number(version) < 12)
    transaction(db, () =>
      db.exec(`
    CREATE TABLE pairing_codes(
      id TEXT PRIMARY KEY,
      codeHash TEXT NOT NULL,
      scope TEXT NOT NULL CHECK(scope IN ('operator','admin')),
      expiresAt INTEGER NOT NULL,
      usedAt INTEGER,
      failures INTEGER NOT NULL DEFAULT 0,
      createdAt INTEGER NOT NULL);
    CREATE INDEX idx_pairing_codes_active ON pairing_codes(usedAt,expiresAt);
    CREATE TABLE devices(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
      scope TEXT NOT NULL CHECK(scope IN ('operator','admin')),
      tokenHash TEXT NOT NULL UNIQUE,
      createdAt INTEGER NOT NULL,
      lastSeenAt INTEGER,
      revokedAt INTEGER);
    PRAGMA user_version=12;`),
    );
  if (Number(version) < 13)
    transaction(db, () =>
      db.exec(`
    CREATE TABLE webhooks(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), eventsJson TEXT NOT NULL,
      publicTarget TEXT NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL);
    CREATE TABLE webhook_private(
      id TEXT PRIMARY KEY REFERENCES webhooks(id) ON DELETE CASCADE,
      valuesJson TEXT NOT NULL);
    PRAGMA user_version=13;`),
    );
  if (Number(version) < 14)
    transaction(db, () => {
      db.exec(`
        ALTER TABLE task_graphs ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1));
        ALTER TABLE task_graphs ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1));`);
      // Only an offline v14 downgrade leaves flags to restore.
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sidebar_v14_backup'").get())
        db.exec(`
          UPDATE task_graphs SET pinned=b.pinned, archived=b.archived
          FROM sidebar_v14_backup b WHERE task_graphs.id=b.id;
          DROP TABLE sidebar_v14_backup;`);
      db.exec('PRAGMA user_version=14');
    });
  return db;
}

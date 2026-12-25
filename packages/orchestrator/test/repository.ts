import { git } from '../src/worktree/git';
import { database, dataRoot } from '../src/db';
import { fixture } from '../../core-runtime/test/fixture';
import { randomUUID } from 'node:crypto';
// Import a fixed empty-root fixture object into a new test repo. No user identity or history.
export function seed(cwd: string, entry?: string) {
  git(cwd, ['init', '-q', '-b', 'main']);
  if (entry) git(cwd, ['add', '--', entry]);
  const tree = (entry ? git(cwd, ['write-tree']) : git(cwd, ['mktree'], Buffer.alloc(0))).toString().trim();
  const object = Buffer.from(
    'tree ' +
      tree +
      '\nauthor Fixture <fixture@localhost> 1000000000 +0000\ncommitter Fixture <fixture@localhost> 1000000000 +0000\n\nfixture\n',
  );
  const hash = git(cwd, ['hash-object', '-w', '-t', 'commit', '--stdin'], object).toString().trim();
  git(cwd, ['update-ref', 'refs/heads/main', hash]);
}
export function repository() {
  const f = fixture();
  seed(f.workingDir);
  const db = database(dataRoot(f.root));
  const graphId = randomUUID();
  db.prepare('INSERT INTO workspaces(id,path) VALUES(?,?)').run('w', f.workingDir);
  db.prepare("INSERT INTO task_graphs(id,workspaceId) VALUES(?,'w')").run(graphId);
  return { ...f, db, graphId };
}

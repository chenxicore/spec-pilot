// @vitest-environment node
import { afterEach, beforeEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { claudeArchive, prepareClaudeSession, saveClaudeSession } from "./claude-workspace-session.mjs";

const runToken = randomUUID(), sessionId = randomUUID();
const record = { runToken, run: { projectId: "project-a" }, sessionBinding: "binding-a", transport: "claude-json",
  status: "exited", result: { reason: "exit", code: 0, sessionId } };
let root: string, source: string, cwd: string, config: string, transcript: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "claude-session-test-")));
  source = join(root, runToken);
  cwd = join(root, "workspace");
  config = join(root, "scratch");
  const transcripts = join(config, "projects", "-workspace");
  for (const path of [source, cwd, transcripts]) mkdirSync(path, { recursive: true });
  writeFileSync(join(source, "record.json"), JSON.stringify(record));
  transcript = join(transcripts, sessionId + ".jsonl");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("restores only an eligible matching run to a separate private scratch", () => {
  writeFileSync(transcript, '{"type":"user","message":"hello"}\n');
  expect(saveClaudeSession(config, source, sessionId, [])).toBe(true);
  const inspect = (project = "project-a", binding = "binding-a", id = sessionId) =>
    claudeArchive(root, runToken, project, binding, id, []);
  expect(inspect("project-b")).toBeUndefined();
  expect(inspect("project-a", "binding-b")).toBeUndefined();
  expect(inspect("project-a", "binding-a", randomUUID())).toBeUndefined();
  expect(inspect()?.bytes.toString()).toBe(readFileSync(transcript, "utf8"));
  const target = join(root, randomUUID()), scratch = join(root, "fresh");
  mkdirSync(target); mkdirSync(scratch);
  const env: NodeJS.ProcessEnv = { TMPDIR: scratch };
  prepareClaudeSession({ source: runToken, id: sessionId }, target, cwd, env, record, []);
  const restored = join(scratch, "projects", "-workspace", sessionId + ".jsonl");
  expect(env.CLAUDE_CONFIG_DIR).toBe(scratch);
  expect(readFileSync(restored)).toEqual(readFileSync(transcript));
  expect(statSync(restored).mode & 0o777).toBe(0o600);
  expect(() => prepareClaudeSession({ id: sessionId }, cwd, cwd, env, record, [])).toThrow();
  writeFileSync(join(source, "record.json"), JSON.stringify({ ...record, result: { ...record.result, reason: "cancelled" } }));
  expect(inspect()).toBeUndefined();
});

it.each(["credential", "size", "symlink", "hardlink"])("skips an ineligible transcript (%s)", kind => {
  const external = join(root, "other-file");
  writeFileSync(external, "private fixture");
  if (kind === "symlink") symlinkSync(external, transcript);
  else if (kind === "hardlink") linkSync(external, transcript);
  else {
    writeFileSync(transcript, "configured-secret-sentinel");
    if (kind === "size") truncateSync(transcript, 16 * 1024 * 1024 + 1);
  }
  expect(saveClaudeSession(config, source, sessionId, ["configured-secret-sentinel"])).toBe(false);
  expect(existsSync(join(source, "claude-session.jsonl"))).toBe(false);
});

it('keeps large valid JSONL archives readable across the new control transport',()=>{
  writeFileSync(transcript,JSON.stringify({type:'assistant',message:'文🙂'.repeat(30000)})+'\n');
  expect(saveClaudeSession(config,source,sessionId,[])).toBe(true);
  writeFileSync(join(source,'record.json'),JSON.stringify({...record,transport:'claude-control'}));
  expect(claudeArchive(root,runToken,'project-a','binding-a',sessionId,[])?.bytes.toString()).toBe(readFileSync(transcript,'utf8'));
  writeFileSync(join(source,'record.json'),JSON.stringify({...record,transport:'claude-control',result:{...record.result,protocolError:'bad'}}));
  expect(claudeArchive(root,runToken,'project-a','binding-a',sessionId,[])).toBeUndefined();
});
it.each(['escaped-credential','bidi'])('rejects decoded unsafe archive content (%s)',kind=>{
  const value=kind==='bidi'?'\u202e':'sk-'+'z'.repeat(40);
  const encoded=[...value].map(c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')).join('');
  writeFileSync(transcript,'{"message":"'+encoded+'"}\n');
  expect(saveClaudeSession(config,source,sessionId,[])).toBe(false);
});

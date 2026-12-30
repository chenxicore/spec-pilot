import { z } from 'zod';
import { matchesGlob, relative, resolve, join } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import { allowed } from '../files';
import { defaultIdleMs, interactionSafe } from '@specpilot/core-runtime';
import type { DatabaseSync } from 'node:sqlite';
import { provider, model } from '../agents';
import { localAgent } from '../local-agents';
export { provider };
const card = z
  .object({
    provider: provider.optional(),
    model: model.optional(),
    effort: z.enum(['low', 'medium', 'high']).optional(),
    readOnly: z.boolean().default(false),
    prompt: z.string().max(1200).default(''),
    skills: z.string().max(250).default(''),
  })
  .strict()
  .default({});
export const checks = [
  'node --test',
  'pnpm test',
  'npm test',
  'pnpm run typecheck',
  'git diff --check',
] as const;
export const config = z
  .object({
    execution: card,
    thinking: card,
    review: card,
    advisory: z.boolean().default(false),
    managed: z.boolean().default(true),
    defaultPermission: z.enum(['workspace-write', 'managed']).optional(),
    pausePlan: z.boolean().default(false),
    riskPaths: z
      .array(z.string().regex(/^[\w*./-]{1,128}$/))
      .max(20)
      .default([]),
    failures: z.number().int().min(1).max(2).default(2),
    maxDispatches: z.number().int().min(1).max(12).default(6),
    maxSteps: z.number().int().min(1).max(12).default(6),
    maxNodes: z.number().int().min(1).max(32).default(16),
    maxReworkRounds: z.number().int().min(0).max(3).default(2),
    timeout: z.number().int().min(5).max(900).default(defaultIdleMs / 1000),
    tokenLimit: z.number().int().positive().max(10000000).default(2_000_000),
    verify: z.enum(checks).default('git diff --check'),
    preview: z.enum(['pnpm run dev', 'npm run dev']).optional(),
    bootstrap: z.boolean().default(false),
  })
  .strict()
  .transform((value) => {
    const defaultPermission = value.defaultPermission ?? (value.managed ? 'managed' : 'workspace-write');
    return { ...value, defaultPermission, managed: defaultPermission === 'managed' };
  });
export type Rules = z.infer<typeof config> & { playbook?: import('../memory/playbooks').Playbook };
export function rules(db: DatabaseSync, id: string, value?: unknown, token = '') {
  if (!db.prepare('SELECT 1 FROM workspaces WHERE id=?').get(id)) throw Error('工作区不存在');
  const k = 'desktop:' + id;
  const c = config.parse(
    value ?? JSON.parse(String(db.prepare('SELECT rule FROM policy_rules WHERE id=?').get(k)?.rule ?? '{}')),
  );
  if (value !== undefined) {
    for (const role of [c.execution, c.thinking, c.review]) if (role.provider) localAgent(db, role.provider);
    if (!interactionSafe(c, [token], 12000)) throw Error('配置含敏感内容');
    db.prepare("INSERT OR REPLACE INTO policy_rules(id,kind,rule) VALUES(?,'desktop',?)").run(
      k,
      JSON.stringify(c),
    );
  }
  return c;
}
export function risky(path: string, r: Rules) {
  return (
    /(^|\/)(auth|billing|migrations|security)\//i.test(path) || r.riskPaths.some((g) => matchesGlob(path, g))
  );
}
export function visual(path: string) {
  return /\.(html?|tsx|jsx|css|scss|vue|svelte)$/i.test(path);
}
type Approval = {
  title: string;
  kind?: string;
  name?: string;
  toolName?: string;
  tool?: string;
  tool_name?: string;
  server?: string;
  locations?: unknown;
  rawInput?: object;
};
type Fields = Record<string, unknown>;
const record = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const external = (o: Fields) =>
  Object.keys(o).some((key) => /^(?:mcp|server|externalTool)/i.test(key)) ||
  [o.title, o.kind, o.name, o.tool, o.toolName, o.tool_name].some((name) =>
    name !== undefined && (typeof name !== 'string' || /(?:^|[^\w])(?:sp_|mcp(?:__|\b|tool))/i.test(name)),
  );

export class TieredApproval {
  // Isolation controls the OS boundary, not the tier of a workspace-local action.
  constructor(private cwd: string, _isolated: boolean, private rules: Rules) {}

  private path(base: string, value: unknown, directory = false) {
    if (process.platform === 'win32' && typeof value === 'string') value = value.replaceAll('\\', '/');
    if (typeof value !== 'string' || !value.trim() || value.startsWith('~') ||
        /[\\\x00-\x1f]|(?:^|\/)\.\.(?:\/|$)|:\/\//.test(value)) return false;
    const target = resolve(base, value);
    if (target === this.cwd) return directory;
    const path = relative(this.cwd, target).replaceAll('\\', '/');
    if (!allowed(path)) return false;
    // Check each ancestor, including dangling links and missing directories of new files.
    let current = this.cwd;
    for (const part of path.split('/')) {
      current = join(current, part);
      const local = relative(this.cwd, current).replaceAll('\\', '/');
      if (risky(local, this.rules) || risky(local + '/', this.rules)) return false;
      const stat = lstatSync(current, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink() || (stat && !stat.isDirectory() && !stat.isFile())) return false;
    }
    return true;
  }

  private command(cmd: unknown, base: string) {
    // Only literal argv and && sequences. Shell expansion, redirects, wrappers and
    // unrecognized subcommands require a separate decision, even in managed mode.
    if (typeof cmd !== 'string' || !cmd.trim() || cmd.length > 3000 || /[\r\n]/.test(cmd)) return 2;
    const parts = cmd.split('&&').map((v) => v.trim());
    const standard = (part: string) => /^git (?:status|diff(?: --check)?)$/.test(part) ||
      (this.rules.managed && part === this.rules.verify);
    for (const part of parts) {
      if (!/^[\w./@ -]+$/.test(part)) return 2;
      if (standard(part)) continue;
      if (/^(?:npm|pnpm) (?:test|(?:run )?(?:build|test|lint|check|typecheck))$/.test(part) ||
          ['node --test', 'tsc --noEmit', 'pytest', 'go test', 'go test ./...'].includes(part)) continue;
      const [tool, ...args] = part.split(/ +/);
      if (!['rg', 'ls', 'cat', 'mkdir'].includes(tool)) return 2;
      for (const arg of args) {
        if (arg.startsWith('-')) {
          if (arg !== '--' && !(tool === 'rg' && /^(?:--files|--line-number|--fixed-strings|-[inFlw]+)$/.test(arg)) &&
              !(tool === 'ls' && /^-[alh]+$/.test(arg)) && !(tool === 'mkdir' && arg === '-p')) return 2;
        } else if (!this.path(base, arg, true)) return 2;
      }
    }
    return parts.length === 1 && standard(parts[0]) ? 0 : 1;
  }

  tier(call: Approval) {
    const input = call.rawInput;
    if (!record(input) || !call.title || external(call) || external(input)) return 2;
    if (['additionalPermissions', 'permissions', 'grantRoot', 'networkApprovalContext',
         'dangerouslyDisableSandbox', 'allow_unsandboxed'].some((key) => input[key] != null)) return 2;
    try {
      if (realpathSync.native(this.cwd) !== this.cwd) return 2;
      let base = this.cwd;
      if (input.cwd !== undefined) {
        if (!this.path(this.cwd, input.cwd, true)) return 2;
        base = resolve(this.cwd, input.cwd as string);
        if (!lstatSync(base).isDirectory()) return 2;
      }
      const tool = call.title.replace(/^Claude 请求调用 /, '').toLowerCase();
      const fields = ['file_path', 'notebook_path', 'path'].filter((k) => k in input);
      const locations = [call.locations, input.locations].filter((v) => v !== undefined);
      const move = (f: Fields) => [f.move_path, f.movePath].every((v) => v == null || this.path(base, v));
      const destination = 'movePath' in input || 'move_path' in input;
      if ('command' in input) {
        if (fields.length || locations.length || destination || 'changes' in input ||
            !(/^(?:codex 请求执行命令|bash|command|commandexecution|execute|run_command|shell)$/.test(tool) ||
              call.kind === 'execute')) return 2;
        return this.command(input.command, base);
      }
      if ('changes' in input) {
        if (tool !== 'codex 请求修改文件' || fields.length || locations.length || destination ||
            !Array.isArray(input.changes) || !input.changes.length) return 2;
        return input.changes.every((f) => record(f) && record(f.kind) &&
          (f.kind.type === 'add' || f.kind.type === 'update') &&
          this.path(base, f.path) && move(f) && move(f.kind)) ? 1 : 2;
      }
      const read = /^(?:read|read_file|notebookread|glob|grep|ls)$/.test(tool);
      const directory = /^(?:glob|grep|ls)$/.test(tool);
      if (!read && !/^(?:write|edit|multiedit|notebookedit|write_file|edit_file)$/.test(tool) &&
          call.kind !== 'edit') return 2;
      if (read && (destination || call.kind === 'edit')) return 2;
      if (!directory && !fields.length && !locations.length) return 2;
      if (!fields.every((k) => this.path(base, input[k], directory)) || !move(input)) return 2;
      if (!locations.every((rows) => Array.isArray(rows) && rows.length &&
          rows.every((row) => record(row) && this.path(base, row.path) && move(row)))) return 2;
      if ((tool === 'glob' && (input.pattern !== undefined || !fields.length) && !this.path(base, input.pattern)) ||
          (tool === 'grep' && input.glob !== undefined && !this.path(base, input.glob))) return 2;
      return read ? 0 : 1;
    } catch {
      // Unavailable, stale or malformed filesystem evidence is never an automatic grant.
      return 2;
    }
  }

  allow(call: Approval) {
    const n = this.tier(call);
    return n === 0 || (n === 1 && this.rules.managed);
  }
}

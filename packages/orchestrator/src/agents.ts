import { cliLaunch } from '../../../src/server/process/cli-launch.mjs';
import { cliArgs, model } from './cli-options';
import { zh } from '../../ui/src/i18n';
import { basename } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { interactionSafe, isProvider, catalogEntry, isBuiltin, verifyLocal } from '@specpilot/core-runtime';
import { customCli, localAgent } from './local-agents';
import { catalogTools } from './catalog-tools';
export { catalogTools } from './catalog-tools';
export const provider = z
  .string()
  .refine(isProvider)
  .transform((id) => {
    if (!isProvider(id)) throw Error('ACP Agent 未注册');
    return id;
  });
export { cliArgs, model } from './cli-options';
const options = z
  .object({
    enabled: z.boolean().default(true),
    runMode: z.enum(['chat', 'cli']).optional(),
    cliArgs: cliArgs.optional(),
    model: model.optional(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh']).optional(),
  })
  .strict();
export function chatEnabled(db: DatabaseSync, id: string) {
  const prefs = agent(db, id);
  return prefs.enabled && prefs.runMode !== 'cli';
}
export function agent(db: DatabaseSync, id: string, input?: unknown, secrets: string[] = []) {
  const custom = id.startsWith('cli-') ? customCli(db, id) : undefined;
  const local = id.startsWith('local-') ? localAgent(db, provider.parse(id)) : undefined;
  const entry = custom || local ? undefined : catalogEntry(id);
  const key = 'agent:' + id;
  const data = options.parse(
    input ??
      JSON.parse(
        String(
          db.prepare("SELECT rule FROM policy_rules WHERE id=? AND kind='agent'").get(key)?.rule ?? '{}',
        ),
      ),
  );
  if (data.effort === 'xhigh' && id !== 'pi') throw Error('Invalid effort');
  if (custom && Object.keys(data).some((key) => key !== 'enabled')) throw Error('Invalid CLI preference');
  if ((entry && !entry.dual && data.runMode === 'chat') || (!entry && (data.runMode || data.cliArgs)))
    throw Error('Invalid run mode');
  if (input !== undefined) {
    if (local && data.model && !local.models.includes(data.model)) throw Error('ACP 模型被拒绝');
    if (!interactionSafe(data, [...secrets, ...Object.values(local?.env ?? {})]))
      throw Error('配置含敏感内容');
    db.prepare("INSERT OR REPLACE INTO policy_rules(id,kind,rule) VALUES(?,'agent',?)").run(
      key,
      JSON.stringify(data),
    );
  }
  return data;
}

export function hostedAgent(db: DatabaseSync, id: string, secrets: string[]) {
  const prefs = agent(db, id);
  if (!prefs.enabled || (prefs.runMode ?? (isBuiltin(id) ? 'chat' : 'cli')) !== 'cli')
    throw Error('CLI disabled');
  const tools = catalogTools(db);
  if (id.startsWith('cli-')) {
    const local = customCli(db, id);
    try {
      verifyLocal(local);
    } catch {
      throw Error(zh.cliChanged);
    }
    const args = cliArgs.parse(local.argv);
    if (!tools.trusted(local.command) || !interactionSafe([local.command, args], secrets))
      throw Error('Invalid CLI options');
    return {
      file: local.command,
      args,
      path: tools.path,
      env: local.env,
      command: basename(local.command),
      sha256: local.sha256,
    };
  }
  const entry = catalogEntry(id);
  const file = tools.resolve(entry.command);
  if (!file) throw Error('CLI not installed');
  const args = [...(prefs.cliArgs ?? [])];
  if (prefs.model && !args.includes('--model') && !args.includes('-m')) args.push('--model', prefs.model);
  if (!interactionSafe([file, args], secrets)) throw Error('Invalid CLI options');
  cliLaunch(file, args); // Reject unsupported batch arguments before opening the PTY.
  return { file, args, path: tools.path, env: entry.env ?? {}, command: entry.command };
}

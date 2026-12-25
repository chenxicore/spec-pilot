import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import {
  catalogEntry,
  packageCommand,
  type CatalogTools,
  interactionSafe,
  redactAgentCallText,
  readDurableRecord,
  runDurableProcess,
  type DurableOptions,
} from '@specpilot/core-runtime';
import { drainPosixGroup } from './terminal';

type Job = {
  id: string;
  agentId: string;
  argv: string[];
  status: 'running' | 'failed' | 'cancelled' | 'done';
  log: string;
};
export class Installer {
  private job?: Job;
  private controller?: AbortController;
  private pending?: Promise<void>;
  constructor(
    private root: string,
    private tools: () => CatalogTools,
    private secrets: () => string[],
    private refresh: () => void,
  ) {}
  current() {
    return this.job ?? null;
  }
  read(id: string) {
    if (!this.job || this.job.id !== id) throw Error('Unknown install job');
    return this.job;
  }
  async cancel(id: string) {
    const job = this.read(id);
    this.controller?.abort();
    await this.pending;
    return job;
  }
  async close() {
    this.controller?.abort();
    await this.pending;
  }
  start(id: string, action: 'install' | 'update', body: unknown) {
    z.object({ confirmed: z.literal(true) })
      .strict()
      .parse(body);
    if (this.job?.status === 'running') throw Error('Installer busy');
    const tools = this.tools();
    const entry = catalogEntry(id),
      argv = packageCommand(id, action);
    if (!argv || !!tools.resolve(entry.command) !== (action === 'update')) throw Error('Action unavailable');
    const command = tools.resolve(argv[0]);
    if (!command) throw Error('npm not found');
    const job: Job = { id: randomUUID(), agentId: id, argv, status: 'running', log: '' };
    const controller = new AbortController();
    this.controller = controller;
    this.job = job;
    this.pending = this.execute(job, command, argv.slice(1), controller.signal).catch(() => {
      job.status = 'failed';
    });
    return job;
  }
  private async execute(job: Job, command: string, args: string[], signal: AbortSignal) {
    const secrets = this.secrets(),
      cwd = mkdtempSync(join(this.root, 'npm-'));
    let handle: Parameters<DurableOptions['onStart']>[0] | undefined;
    let status: Job['status'] = 'failed';
    try {
      const result = await runDurableProcess(
        {
          command,
          args,
          prepareTaskContext: () => ({ args }),
          cwd,
          signal,
          timeout: 120000,
          env: {
            PATH: this.tools().path,
            HOME: cwd,
            TMPDIR: cwd,
            ELECTRON_RUN_AS_NODE: '1',
            npm_config_userconfig: join(cwd, 'empty'),
            npm_config_cache: join(cwd, 'cache'),
            npm_config_registry: 'https://registry.npmjs.org/',
            npm_config_audit: 'false',
            npm_config_fund: 'false',
          },
        },
        {
          root: join(this.root, 'installs'),
          redactions: secrets,
          isCurrent: () => true,
          onStart: (h) => {
            handle = h;
          },
          onProgress: (_, lines) => {
            for (const { line } of lines) {
              const clean = redactAgentCallText(stripVTControlCharacters(line), secrets);
              job.log = (job.log + (interactionSafe(clean, secrets) ? clean : '[redacted]') + '\n').slice(
                -16384,
              );
            }
          },
        },
      );
      status = signal.aborted
        ? 'cancelled'
        : result.reason === 'exit' &&
            result.code === 0 &&
            this.tools().resolve(catalogEntry(job.agentId).command)
          ? 'done'
          : 'failed';
    } finally {
      if (handle) {
        const group = readDurableRecord(handle)?.taskContextProcessGroup;
        if (group) await drainPosixGroup(group);
      }
      rmSync(cwd, { recursive: true, force: true });
      this.refresh();
      job.status = status;
    }
  }
}

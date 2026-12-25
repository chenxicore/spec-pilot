export type SessionStrategy = 'once' | 'load' | 'archive';
export type Driver = 'codex-app-server' | 'claude-control' | 'acp' | 'pi-rpc';
export type AcpProfile = {
  readModes: readonly string[];
  writeModes: readonly string[];
  args: (cwd: string) => string[];
};
export type Capabilities = Record<
  | 'readOnly'
  | 'workspaceWrite'
  | 'sessionLoad'
  | 'modelSelection'
  | 'permissionRequest'
  | 'usageReporting'
  | 'warmReuse'
  | 'archiveRestore'
  | 'mcp',
  boolean
>;
export type Profile = {
  name: string;
  command: string;
  driver: Driver;
  strategy: SessionStrategy;
  matrix: Capabilities;
  acp?: AcpProfile;
};
export const profiles = {
  codex: {
    name: 'Codex',
    command: 'codex',
    driver: 'codex-app-server',
    strategy: 'load',
    matrix: {
      readOnly: true,
      workspaceWrite: true,
      sessionLoad: true,
      modelSelection: true,
      permissionRequest: true,
      usageReporting: true,
      warmReuse: true,
      archiveRestore: false,
      mcp: false,
    },
  },
  antigravity: {
    name: 'AGY',
    command: 'agy',
    driver: 'acp',
    strategy: 'archive',
    matrix: {
      readOnly: true,
      workspaceWrite: true,
      sessionLoad: true,
      modelSelection: true,
      permissionRequest: true,
      usageReporting: true,
      warmReuse: true,
      archiveRestore: true,
      mcp: true,
    },
    acp: {
      readModes: ['plan'],
      writeModes: ['default'],
      args: () => [
        'acp',
        '--stdio',
        '--sandbox',
        '--disable-telemetry',
        '--app-data-dir',
        'state',
        '--gemini-dir',
        '__SPECPILOT_AGY_CONTEXT__',
      ],
    },
  },
  claude: {
    name: 'Claude',
    command: 'claude',
    driver: 'claude-control',
    strategy: 'archive',
    matrix: {
      readOnly: true,
      workspaceWrite: true,
      sessionLoad: false,
      modelSelection: true,
      permissionRequest: true,
      usageReporting: true,
      warmReuse: false,
      archiveRestore: true,
      mcp: true,
    },
  },
  opencode: {
    name: 'OpenCode',
    command: 'opencode',
    driver: 'acp',
    strategy: 'load',
    matrix: {
      readOnly: true,
      workspaceWrite: true,
      sessionLoad: true,
      modelSelection: true,
      permissionRequest: true,
      usageReporting: true,
      warmReuse: false,
      archiveRestore: false,
      mcp: false,
    },
    acp: { readModes: ['plan'], writeModes: ['build'], args: (cwd: string) => ['acp', '--cwd', cwd] },
  },
  pi: {
    name: 'Pi',
    command: 'pi',
    driver: 'pi-rpc',
    strategy: 'archive',
    matrix: {
      readOnly: true,
      workspaceWrite: true,
      sessionLoad: true,
      modelSelection: true,
      permissionRequest: true,
      usageReporting: false,
      warmReuse: false,
      archiveRestore: true,
      mcp: false,
    },
  },
} as const satisfies Record<string, Profile>;
export type Builtin = keyof typeof profiles;
export const builtins = Object.keys(profiles) as Builtin[];
export type Provider = Builtin | `local-${string}`;
export const isBuiltin = (id: string): id is Builtin => Object.hasOwn(profiles, id);
export const isProvider = (id: string): id is Provider =>
  isBuiltin(id) || /^local-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
export type LocalAgent = {
  id: `local-${string}`;
  name: string;
  command: string;
  argv: string[];
  sha256: string;
  binding: string;
  env: Record<string, string>;
  write: boolean;
  models: string[];
  version?: string;
};
export function profile(id: Provider, local?: LocalAgent): Profile {
  if (isBuiltin(id)) return profiles[id];
  if (!local || local.id !== id || !isProvider(id)) throw Error('ACP Agent 未注册');
  return {
    name: local.name,
    command: local.command,
    driver: 'acp',
    strategy: 'once',
    matrix: {
      readOnly: true,
      workspaceWrite: local.write,
      sessionLoad: false,
      modelSelection: !!local.models.length,
      permissionRequest: true,
      usageReporting: false,
      warmReuse: false,
      archiveRestore: false,
      mcp: false,
    },
    acp: {
      readModes: ['read-only', 'readonly', 'plan'],
      writeModes: ['workspace-write', 'build', 'default'],
      args: () => local.argv,
    },
  };
}
export function selectModel(turn?: string, step?: string, role?: string, agent?: string) {
  return turn ?? step ?? role ?? agent;
}

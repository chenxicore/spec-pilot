export function workspaceWriteInvocation(command: string, args: string[], options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  network: 'provider' | 'local';
  binary?: string;
  allowWindowsBoundary?: boolean;
  privateScratchKey?: string;
}): { command: string; args: string[]; env: NodeJS.ProcessEnv; cleanup(): void };

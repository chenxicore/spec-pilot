export function claudeArchive(root: string, source: string, projectId: string, binding: string, sessionId: string, secrets: readonly string[]): { bytes: Buffer; project: string } | undefined;
export function saveClaudeSession(config: string, directory: string, id: string, secrets: readonly string[]): boolean;
export function prepareClaudeSession(options: { source?: string; id: string }, directory: string, cwd: string, env: NodeJS.ProcessEnv, record: { run: { projectId: string }; sessionBinding: string }, secrets: readonly string[]): string;

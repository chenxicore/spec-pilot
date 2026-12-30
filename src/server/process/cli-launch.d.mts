export function findExecutable(command: string, searchPath?: string): string | undefined;
export function cliLaunch(file: string, args: string[], platform?: NodeJS.Platform): {
  file: string; args: string[]; windowsVerbatimArguments: boolean;
};

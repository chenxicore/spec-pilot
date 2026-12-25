export const MASKED_SECRET = "••••••••";

export function mergeSecretMap(previous: Record<string, string> | undefined, incoming: Record<string, string> | undefined) {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming || {})) {
    result[key] = value === MASKED_SECRET && previous?.[key] ? previous[key] : value;
  }
  return result;
}

export function maskSecretMap(value?: Record<string, string>) {
  return value ? Object.fromEntries(Object.keys(value).map((key) => [key, MASKED_SECRET])) : undefined;
}

export function maskMcpServer<T extends { env?: Record<string, string>; headers?: Record<string, string> }>(server: T): T {
  return { ...server, env: maskSecretMap(server.env), headers: maskSecretMap(server.headers) } as T;
}

export function maskMcpServers<T extends { env?: Record<string, string>; headers?: Record<string, string> }>(servers: T[]) {
  return servers.map(maskMcpServer);
}

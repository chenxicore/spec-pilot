// Runs under durable supervision in a private scratch directory.
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { testMcpServer, interactionSafe, type McpServerConfig } from '@specpilot/core-runtime';
async function main() {
  const config: McpServerConfig = JSON.parse(readFileSync('server.json', 'utf8'));
  unlinkSync('server.json');
  const secrets = [...Object.values(config.env ?? {}), ...Object.values(config.headers ?? {})];
  const { tools } = await testMcpServer(config);
  const items = tools.map(({ name, risk }) => ({ name, risk }));
  if (!interactionSafe(items, secrets)) throw Error();
  writeFileSync('tools.json', JSON.stringify(items), { flag: 'wx', mode: 0o600 });
}
main().catch(() => {
  process.exitCode = 1;
});

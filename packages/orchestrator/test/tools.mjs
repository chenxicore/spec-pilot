import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
if (process.argv[2]) writeFileSync(process.argv[2], String(process.pid));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (!id) continue;
  const result =
    method === 'initialize'
      ? { protocolVersion: '2025-06-18', serverInfo: { name: 'test', version: '1' } }
      : {
          tools: [
            {
              name: process.env.FAIL_ECHO || 'lookup_local',
              annotations: { readOnlyHint: true },
              inputSchema: { type: 'object' },
            },
          ],
        };
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
}

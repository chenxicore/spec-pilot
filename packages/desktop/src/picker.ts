import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';

export async function picker(dist: string) {
  const server = createServer((req, res) => {
    const url = req.url ?? '';
    const file = url === '/' ? 'index.html' : url.slice(1);
    if (
      req.headers.host !== authority ||
      req.method !== 'GET' ||
      (url !== '/' && !/^\/assets\/[\w.-]+\.(js|css)$/.test(url))
    ) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Type',
      file.endsWith('.js')
        ? 'text/javascript'
        : file.endsWith('.css')
          ? 'text/css'
          : 'text/html; charset=utf-8',
    );
    try {
      res.end(readFileSync(join(dist, file)));
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('主机选择页启动失败');
  const authority = '127.0.0.1:' + addr.port;
  return {
    origin: 'http://' + authority,
    headers: { Authorization: '' },
    config: { port: addr.port, pid: 0, token: '' },
    async stop() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

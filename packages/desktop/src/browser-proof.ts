import { BaseWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { BrowserProof, Config } from './index';
import { Preview } from './preview';
import { z } from 'zod';
const id = z.string().uuid();
const reference = z
  .object({ workspaceId: id, graphId: id.optional(), nodeId: id.optional(), worktreeId: id.optional() })
  .strict();
const target = z.object({
  workspaceId: id,
  graphId: id,
  nodeId: id,
  checkpoint: z.string().regex(/^[0-9a-f]{40,64}$/),
  path: z.string().optional(),
  port: z.number().int().min(1024).max(65535).optional(),
});
export function browserVerifier(root: string, config: Config) {
  const origin = 'http://127.0.0.1:' + config.port;
  let busy = false;
  const post = async (name: string, body: unknown) => {
    const response = await fetch(origin + '/api/verify/browser/' + name, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw Error('Browser verification unavailable');
    return response.json();
  };
  return async (input: unknown): Promise<BrowserProof> => {
    const ref = reference.parse(input);
    if (busy) throw Error('Browser verification busy');
    busy = true;
    try {
      const resolve = async () => target.parse(await post('target', ref));
      const t = await resolve();
      if (t.port === config.port || t.port === 4317 || !!t.port === !!t.path) throw Error('Invalid preview');
      const url = t.port
        ? 'http://127.0.0.1:' + t.port + '/'
        : `${origin}/api/projects/${t.workspaceId}/conversation/runs/${t.nodeId}/files/${t.path!.split('/').map(encodeURIComponent).join('/')}`;
      const proof: BrowserProof = {
        id: randomUUID(),
        nodeId: t.nodeId,
        checkpoint: t.checkpoint,
        at: Date.now(),
        passed: true,
        views: [],
      };
      const dir = join(root, 'visual', t.nodeId, proof.id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const width of [1440, 390] as const) {
        const height = width === 1440 ? 900 : 844;
        const hidden = new BaseWindow({
          show: false,
          useContentSize: true,
          width,
          height,
          enableLargerThanScreen: true,
        });
        const failed: string[] = [],
          messages: string[] = [];
        let errors = 0,
          warnings = 0,
          platformWarnings = 0;
        const preview = new Preview(hidden, config, undefined, undefined, undefined, (wc) => {
          wc.on('console-message', ({ level, message }) => {
            if (level !== 'error' && level !== 'warning') return;
            if (level === 'error') errors++;
            else {
              warnings++;
              if (
                !t.port &&
                message ===
                  'An iframe which has both allow-scripts and allow-same-origin for its sandbox attribute can escape its sandboxing.'
              )
                platformWarnings++;
            }
            if (messages.length < 24)
              messages.push(level + ': ' + (message.length > 3500 ? '[omitted]' : message));
          });
          const net = (type: string, code: string) => {
            if (failed.length < 30) failed.push(type + ': ' + code);
          };
          wc.session.webRequest.onErrorOccurred((d) => net(d.resourceType, d.error));
          wc.session.webRequest.onCompleted((d) => {
            if (d.statusCode >= 400) net(d.resourceType, String(d.statusCode));
          });
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const capture = async () => {
            await preview.show(url, { x: 0, y: 0, width, height }, width);
            await wait(400);
            const wc = (hidden.contentView.children[0] as Electron.WebContentsView).webContents;
            const m = await wc.executeJavaScriptInIsolatedWorld(999, [
              {
                code: `({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,nonempty:!!(document.body?.innerText.trim()||document.querySelector('img,svg,canvas,video')),isolated:window.desktop===undefined&&window.require===undefined})`,
              },
            ]);
            const isolated =
              m.isolated &&
              (await wc.executeJavaScript('window.desktop===undefined&&window.require===undefined'));
            if (isolated !== true) throw Error('Isolation failure');
            const shot = await wc.capturePage(undefined, { stayHidden: true });
            if (shot.isEmpty()) throw Error('Empty capture');
            const lines = (await post('sanitize', messages)) as string[];
            if (JSON.stringify(await resolve()) !== JSON.stringify(t)) throw Error('Preview changed');
            const view = {
              ...m,
              isolated,
              overflow: m.scrollWidth > m.width,
              errors,
              warnings,
              platformWarnings,
              untrusted: true,
              console: lines,
              failed,
            };
            if (
              view.width !== width ||
              view.height !== height ||
              view.overflow ||
              !view.nonempty ||
              errors ||
              warnings > platformWarnings ||
              failed.length
            )
              proof.passed = false;
            writeFileSync(join(dir, width + '.png'), shot.resize({ width, height }).toPNG(), {
              mode: 0o600,
              flag: 'wx',
            });
            proof.views.push({ ...view, thumbnail: shot.resize({ width: 200 }).toPNG() });
          };
          await Promise.race([
            capture(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(Error('Capture timed out')), 15000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
          preview.hide();
          hidden.destroy();
        }
      }
      writeFileSync(
        join(dir, 'evidence.json'),
        JSON.stringify({ ...proof, ...ref, views: proof.views.map(({ thumbnail, ...m }) => m) }),
        { flag: 'wx', mode: 0o600 },
      );
      return proof;
    } finally {
      busy = false;
    }
  };
}

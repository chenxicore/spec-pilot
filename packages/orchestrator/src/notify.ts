import { createHmac, randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { basename } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { transaction } from './db';
import { safe } from './files';
import { isWebhookToken } from './search';
import type { Runner } from './runner';

const summaries = { waiting_approval: '等待确认', done: '任务完成', failed: '任务失败' };
const events = z.enum(['waiting_approval', 'done', 'failed']);
const schema = z
  .object({
    name: z.string().trim().min(1).max(60),
    kind: z.enum(['generic', 'feishu', 'bark', 'telegram', 'ntfy']),
    url: z.string().url().max(2048),
    secret: z.string().min(8).max(512).optional(),
    chatId: z.string().min(4).max(128).optional(),
    publicBaseUrl: z.string().url().max(512).optional(),
    enabled: z.boolean().default(true),
    events: z.array(events).min(1).max(3).default(events.options),
  })
  .strict();
type Hook = z.infer<typeof schema>;
type Event = z.infer<typeof events>;
type Notice = { event: Event; workspaceName: string; taskTitle: string; summary: string; link: string };

const privateIPs = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
  ['168.63.129.16', 32],
] as const)
  privateIPs.addSubnet(address, bits);
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
] as const)
  privateIPs.addSubnet(address, bits, 'ipv6');

export function publicIP(address: string) {
  if (isIP(address) === 4) return !privateIPs.check(address);
  return isIP(address) === 6 && globalV6.check(address, 'ipv6') && !privateIPs.check(address, 'ipv6');
}

function endpoint(raw: string, testLoopback: boolean) {
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const test =
    testLoopback && process.env.NODE_ENV !== 'production' && host === '127.0.0.1' && url.protocol === 'http:';
  if (
    url.username ||
    url.password ||
    url.hash ||
    (!test &&
      (url.protocol !== 'https:' || (isIP(host) && !publicIP(host)) || /^(.+\.)?localhost\.?$/i.test(host)))
  )
    throw Error('通知地址须为公网 HTTPS');
  return { url, host, test };
}

export function listWebhooks(db: DatabaseSync) {
  return db
    .prepare('SELECT * FROM webhooks ORDER BY createdAt')
    .all()
    .map(({ eventsJson, enabled, ...row }) => ({
      ...row,
      id: String(row.id),
      enabled: !!enabled,
      events: JSON.parse(String(eventsJson)),
    }));
}
export function removeWebhook(db: DatabaseSync, id: string) {
  return {
    removed: !!db.prepare('DELETE FROM webhooks WHERE id=?').run(z.string().uuid().parse(id)).changes,
  };
}

function format(h: Hook, payload: Notice) {
  const title = payload.workspaceName + ' · ' + payload.summary;
  const body = [payload.taskTitle, payload.link].filter(Boolean).join('\n');
  const text = title + '\n' + body;
  switch (h.kind) {
    case 'feishu': {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const sign = h.secret && createHmac('sha256', timestamp + '\n' + h.secret).digest('base64');
      return { msg_type: 'text', content: { text }, ...(sign ? { timestamp, sign } : {}) };
    }
    case 'bark':
      return { title, body, ...(payload.link ? { url: payload.link } : {}) };
    case 'telegram':
      return { chat_id: h.chatId, text, disable_web_page_preview: true };
    case 'ntfy':
      return text;
    default:
      return payload;
  }
}

async function deliver(h: Hook, payload: Notice, testLoopback: boolean, signal: AbortSignal) {
  const { url, host, test } = endpoint(h.url, testLoopback);
  const ips = await dns.lookup(host, { all: true, verbatim: true });
  if (!ips.length || ips.some((ip) => (test ? ip.address !== '127.0.0.1' : !publicIP(ip.address))))
    throw Error();
  signal.throwIfAborted();
  const result = format(h, payload);
  // Pin the checked address, preserving the HTTPS hostname for SNI and certificate checks.
  // Node request never follows redirects; reject every non-2xx including 30x.
  await new Promise<void>((resolve, reject) => {
    const ip = ips[0];
    const req = (test ? http : https)(
      url,
      {
        method: 'POST',
        agent: false,
        signal,
        family: ip.family,
        lookup: (_host, _options, callback) => callback(null, ip.address, ip.family),
        headers: {
          'Content-Type': typeof result === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
        },
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) resolve();
        else reject(Error());
        res.destroy();
      },
    );
    req.once('error', reject).end(typeof result === 'string' ? result : JSON.stringify(result));
  });
}

export function notifications(runner: Runner, testLoopback = false) {
  const db = runner.db;
  const seen = new Set<string>();
  const active = new Set<AbortController>();
  let closed = false;
  function add(input: unknown) {
    const h = schema.parse(input);
    const { url } = endpoint(h.url, testLoopback);
    if (h.kind === 'telegram' && !h.chatId) throw Error('需要 Telegram chat ID');
    const secrets = [...runner.redactions, h.url, ...[h.secret, h.chatId].filter((v): v is string => !!v)];
    if (h.publicBaseUrl) {
      const base = new URL(h.publicBaseUrl);
      if (
        base.protocol !== 'https:' ||
        base.search ||
        base.hash ||
        base.username ||
        base.password ||
        !safe(Buffer.from(base.href), secrets)
      )
        throw Error('公共链接无效');
    }
    if (!safe(Buffer.from(h.name), secrets) || h.name.includes('://')) throw Error('通知名称无效');
    if (listWebhooks(db).length >= 32) throw Error('通知配置数量已达上限');
    const id = randomUUID(),
      now = Date.now();
    const target = url.protocol + '//…' + url.hostname.split('.').slice(-2).join('.') + '/…';
    const values = {
      url: h.url,
      secret: h.secret,
      chatId: h.chatId,
      publicBaseUrl: h.publicBaseUrl,
      tokens: [...url.pathname.split('/'), ...url.searchParams.values()].filter(isWebhookToken),
    };
    transaction(db, () => {
      db.prepare('INSERT INTO webhooks VALUES(?,?,?,?,?,?,?,?)').run(
        id,
        h.name,
        h.kind,
        +h.enabled,
        JSON.stringify(h.events),
        target,
        now,
        now,
      );
      db.prepare('INSERT INTO webhook_private VALUES(?,?)').run(id, JSON.stringify(values));
    });
    return { id };
  }
  async function send(id: string, event: Event, graphId?: string) {
    if (closed || active.size >= 64) throw Error('通知服务繁忙');
    const row = db
      .prepare('SELECT kind,valuesJson FROM webhooks JOIN webhook_private USING(id) WHERE id=?')
      .get(z.string().uuid().parse(id));
    if (!row) throw Error('通知配置不存在');
    const hook: Hook = { ...JSON.parse(String(row.valuesJson)), kind: row.kind };
    const graph =
      graphId &&
      db
        .prepare(
          'SELECT w.path,g.title,EXISTS(SELECT 1 FROM task_nodes n WHERE n.graphId=g.id AND substr(n.prompt,1,length(g.title))=g.title) AS derived FROM task_graphs g JOIN workspaces w ON g.workspaceId=w.id WHERE g.id=?',
        )
        .get(graphId);
    if (graphId && !graph) return;
    // Titles can be copied from raw prompts. Omit those and anything other than short plain labels.
    const label = (s: string, fallback: string) =>
      /^[\p{L}\p{N} _-]{1,60}$/u.test(s) && safe(Buffer.from(s), runner.redactions) ? s : fallback;
    const payload: Notice = {
      event,
      workspaceName: graph ? label(basename(String(graph.path)), '工作区') : 'SpecPilot',
      taskTitle: graph ? label(graph.derived ? '' : String(graph.title ?? ''), '任务') : '测试通知',
      summary: summaries[event],
      link: graphId && hook.publicBaseUrl ? hook.publicBaseUrl + '#' + graphId : '',
    };
    if (!safe(Buffer.from(JSON.stringify(payload)), runner.redactions)) throw Error('通知内容已拦截');
    const controller = new AbortController();
    active.add(controller);
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await Promise.race([
        deliver(hook, payload, testLoopback, controller.signal),
        new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(Error()))),
      ]);
    } catch {
      throw Error('通知发送失败');
    } finally {
      clearTimeout(timer);
      active.delete(controller);
    }
  }
  function frame(seq: number, body: string) {
    if (closed || !/"type"\s*:\s*"(?:waiting_approval|done|failed)"/.test(body)) return;
    setImmediate(() => {
      if (closed) return;
      try {
        const { type, graphId } = JSON.parse(body);
        const event = events.safeParse(type);
        if (!event.success || !z.string().uuid().safeParse(graphId).success) return;
        const key = graphId + ':' + seq;
        if (seen.has(key)) return;
        seen.add(key);
        if (seen.size > 1024) seen.delete(seen.values().next().value!);
        for (const hook of listWebhooks(db)) {
          if (hook.enabled && hook.events.includes(type))
            void send(hook.id, event.data, graphId).catch(() => console.warn('Webhook 通知发送失败'));
        }
      } catch {
        console.warn('Webhook 事件处理失败');
      }
    });
  }
  runner.events.on('frame', frame);
  return {
    add,
    async test(id: string) {
      await send(id, 'done');
      return { ok: true };
    },
    close() {
      closed = true;
      runner.events.off('frame', frame);
      for (const controller of active) controller.abort();
    },
  };
}

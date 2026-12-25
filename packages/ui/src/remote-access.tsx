import { memo, useEffect, useRef, useState } from 'react';
import { Copy, Smartphone } from 'lucide-react';
import { Choice } from './choice';
import { Webhooks } from './host';
import { api, native } from './index';
import { PairQR } from './qr';
import type { PairedDeviceRow } from '../../orchestrator/src/remote-boundary';

type Status = {
  enabled: boolean;
  running: boolean;
  port: number;
  allowedHost: string;
  trustedProxies: string[];
  error?: string;
  devices: PairedDeviceRow[];
  tailscale: { installed: boolean; dnsName?: string; serveActive?: boolean; serveCommand: string };
};
type Ticket = { code: string; pairUrl: string; expiresAt: number; scope: 'admin' | 'operator' };
const path = 'remote-access';
const QR = memo(PairQR);
const role = (scope: string) => (scope === 'admin' ? '管理员' : '操作员');

function CopyValue({ value, label }: { value: string; label: string }) {
  const [note, feedback] = useState('');
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => feedback(''), 1800);
    return () => clearTimeout(timer);
  }, [note]);
  return (
    <button
      type="button"
      className="shareCopy"
      aria-label={label}
      title={label}
      onClick={(e) => {
        // Electron only allows a focused, user-initiated clipboard action.
        const doc = e.currentTarget.ownerDocument;
        if (!e.isTrusted || !doc.hasFocus()) return;
        let copied = false;
        const write = (event: ClipboardEvent) => {
          if (!event.clipboardData) return;
          event.preventDefault();
          event.clipboardData.setData('text/plain', value);
          copied = true;
        };
        doc.addEventListener('copy', write, { once: true });
        try {
          doc.execCommand('copy');
        } finally {
          doc.removeEventListener('copy', write);
        }
        feedback(copied ? '已复制' : '请手动复制');
      }}
    >
      <code>{value}</code>
      {note ? <small role="status">{note}</small> : <Copy size={15} />}
    </button>
  );
}

export function PairTicket({ ticket }: { ticket: Ticket }) {
  const [now, tick] = useState(Date.now);
  const seconds = Math.ceil((ticket.expiresAt - now) / 1000);
  const expired = seconds <= 0;
  useEffect(() => {
    if (expired) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expired]);
  if (expired) return <p>配对码已过期，请重新生成。</p>;
  return (
    <div className="pairTicket">
      <QR url={ticket.pairUrl} />
      <div>
        <small>
          {role(ticket.scope)} · 一次有效 · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}{' '}
          后过期
        </small>
        <CopyValue value={ticket.code} label="复制配对码" />
        <p>扫码打开配对页，再输入配对码。iPhone 请先在 Safari 中添加到主屏幕，再从主屏幕打开并输入。</p>
      </div>
    </div>
  );
}

export function RemoteAccess() {
  if (!native()) return null;
  return <Sharing />;
}

function Sharing() {
  const [state, set] = useState<Status>();
  const [host, domain] = useState('');
  const [port, number] = useState('4318');
  const [opening, prepare] = useState(false);
  const [scope, choose] = useState('operator');
  const [ticket, issue] = useState<Ticket>();
  const [busy, lock] = useState(false);
  const [error, warn] = useState('');
  const input = useRef<HTMLInputElement>(null);
  function load(next: Status) {
    set(next);
    domain(next.allowedHost || next.tailscale.dnsName || '');
    number(String(next.port));
    prepare(false);
  }
  useEffect(() => {
    const controller = new AbortController();
    void api<Status>(path, undefined, 'GET', controller.signal)
      .then(load)
      .catch((e) => {
        if (!controller.signal.aborted) warn(e.message);
      });
    return () => controller.abort();
  }, []);
  // Refresh the device list after a phone exchanges its code; never overwrite an edit.
  useEffect(() => {
    if (!state?.running || busy) return;
    const controller = new AbortController();
    let timer = setTimeout(poll, 2500);
    async function poll() {
      try {
        const latest = await api<Status>(path, undefined, 'GET', controller.signal);
        if (!controller.signal.aborted) set(latest);
      } catch (e) {
        if (!controller.signal.aborted) warn((e as Error).message);
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2500);
    }
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [state?.running, busy]);
  async function run(action: () => Promise<void>) {
    lock(true);
    warn('');
    try {
      await action();
    } catch (e) {
      warn((e as Error).message);
    } finally {
      lock(false);
    }
  }
  function apply(enabled: boolean) {
    if (!state) return;
    if (enabled && !host.trim()) {
      prepare(true);
      input.current?.focus();
      return;
    }
    void run(async () => {
      const next = await api<Status>(
        path,
        {
          enabled,
          allowedHost: enabled ? host.trim() : state.allowedHost,
          port: enabled ? Number(port) : state.port,
          trustedProxies: state.trustedProxies,
        },
        'PUT',
      );
      issue(undefined);
      load(next);
    });
  }
  const detected = state?.tailscale.dnsName;
  const ready = state?.tailscale.serveActive && detected === state.allowedHost;
  const changed = state && (host.trim() !== state.allowedHost || Number(port) !== state.port);
  return (
    <>
      <section className="prefCard hookSettings sharingSettings">
        <div className="shareTitle">
          <Smartphone size={20} />
          <div>
            <h3>远程访问（手机连接）</h3>
            <p data-live={!!state?.running}>
              {!state
                ? '正在读取配置…'
                : state.error
                  ? '监听未启动'
                  : state.running
                    ? '运行中 · 127.0.0.1:' + state.port
                    : opening
                      ? '请填写域名并应用'
                      : '已关闭'}
            </p>
          </div>
          <input
            type="checkbox"
            role="switch"
            aria-label="启用远程访问"
            checked={!!state?.enabled || opening}
            disabled={busy || !state}
            onChange={(e) => (opening ? prepare(false) : apply(e.target.checked))}
          />
        </div>
        {state?.error && <p role="alert">{state.error}</p>}
        {state && (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                apply(true);
              }}
            >
              <label>
                主机域名
                <input
                  ref={input}
                  required
                  name="allowedHost"
                  maxLength={253}
                  value={host}
                  disabled={busy}
                  placeholder="box.ts.net"
                  spellCheck={false}
                  onChange={(e) => domain(e.target.value)}
                />
              </label>
              <label>
                回环端口
                <input
                  required
                  name="port"
                  type="number"
                  min={1024}
                  max={65535}
                  value={port}
                  disabled={busy}
                  onChange={(e) => number(e.target.value)}
                />
              </label>
              <div className="hookActions">
                {detected && (
                  <button type="button" disabled={busy} onClick={() => domain(detected)}>
                    填入检测到的 Tailscale 域名
                  </button>
                )}
                <button className="primary" disabled={busy || (!!state.running && !changed)}>
                  {state.enabled ? '保存并应用' : '保存并启用'}
                </button>
              </div>
            </form>
            {state.running && (
              <>
                <div className="shareGuide">
                  <h4>{ready ? 'HTTPS 转发已就绪' : '设置 HTTPS 转发'}</h4>
                  <CopyValue label="复制配对地址" value={'https://' + state.allowedHost + '/pair'} />
                  {!ready && (
                    <>
                      <p>
                        {!state.tailscale.installed ? '未检测到 Tailscale。' : ''}请在本机确认 HTTPS
                        代理，或连接 Tailscale 后执行以下命令。仅信任会覆盖转发头的本机代理。
                      </p>
                      <CopyValue label="复制转发命令" value={state.tailscale.serveCommand} />
                    </>
                  )}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => issue(await api<Ticket>(path + '/pair', { scope })));
                  }}
                >
                  <div className="hookType">
                    设备权限
                    <Choice
                      label="设备权限"
                      value={scope}
                      disabled={busy}
                      change={(value) => {
                        choose(value);
                        issue(undefined);
                      }}
                      options={[
                        ['operator', '操作员（推荐，手机监工/审批）'],
                        ['admin', '管理员（完整控制）'],
                      ]}
                    />
                  </div>
                  {scope === 'admin' && <p>管理员可在主机上执行命令、管理工作区和设备。仅限可信设备。</p>}
                  <div className="hookActions">
                    <button className="primary" disabled={busy || changed}>
                      生成配对码
                    </button>
                  </div>
                </form>
                {ticket && <PairTicket key={ticket.code} ticket={ticket} />}
              </>
            )}
            {(state.running || state.devices.length > 0) && (
              <>
                <h4>已配对设备 · {state.devices.length}</h4>
                {!state.devices.length && <p>暂无已配对设备</p>}
                {state.devices.map((d) => (
                  <div className="hookRow" key={d.id}>
                    <div>
                      <strong>{d.name}</strong> · {role(d.scope)}
                      <small>最近活跃 · {new Date(d.lastSeenAt ?? d.createdAt).toLocaleString()}</small>
                    </div>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await api(path + '/devices/' + d.id, undefined, 'DELETE');
                          set(await api<Status>(path));
                        })
                      }
                    >
                      吊销
                    </button>
                  </div>
                ))}
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
      {state?.running && <Webhooks sharing />}
    </>
  );
}

import { useEffect, useState } from 'react';
import { Plus, Server } from 'lucide-react';
import type { Desktop } from '../../desktop/src/index';

type Inventory = Awaited<ReturnType<Desktop['listHosts']>>;
const role = (scope: string) => (scope === 'admin' ? '管理员' : '操作员');

export function HostPanel({ standalone = false, reason = '' }: { standalone?: boolean; reason?: string }) {
  const desktop = window.desktop!;
  const [inventory, set] = useState<Inventory>();
  const [error, warn] = useState('');
  const [status, announce] = useState('');
  const [busy, lock] = useState(false);
  const [adding, showForm] = useState(standalone);
  function report(error: Error) {
    warn(error.message.split('Error: ').at(-1) || '主机操作失败');
  }
  useEffect(() => {
    void desktop.listHosts().then(set).catch(report);
  }, []);
  async function run(action: () => Promise<void>) {
    lock(true);
    warn('');
    announce('');
    try {
      await action();
      set(await desktop.listHosts());
    } catch (e) {
      report(e as Error);
    } finally {
      lock(false);
    }
  }
  const current = inventory?.hosts.find((host) => host.id === inventory.activeHostId);
  const home = inventory?.localAvailable ? 'local' : 'picker';
  const connect = (id: string) => run(() => desktop.switchHost(id));
  return (
    <section className="prefCard hookSettings hostManager">
      <div className="shareTitle">
        <Server size={20} />
        <div>
          <h3>主机连接</h3>
          {!current && inventory?.localAvailable && <p>当前 · 本机</p>}
        </div>
        {inventory && !current && !adding && (
          <button disabled={busy} onClick={() => showForm(true)}>
            <Plus size={15} />添加常驻主机
          </button>
        )}
      </div>
      {reason && <p role="alert">{reason}</p>}
      {inventory && (
        <>
          {inventory.hosts.map((h) => (
            <div key={h.id} className="hookRow">
              <div>
                <strong>
                  {current?.id === h.id && '当前 · '}{h.name} · {role(h.scope)}
                </strong>
                <small>{h.baseUrl}</small>
              </div>
              {(!current || current.id === h.id) && (
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const result = await desktop.testHost(h.id);
                      if (!result.ok) throw Error(result.error);
                      announce(h.name + ' 已连接 · ' + role(result.scope!));
                    })
                  }
                >
                  测试
                </button>
              )}
              {current?.id === h.id ? (
                <button disabled={busy} onClick={() => connect(home)}>
                  {home === 'local' ? '切回本机' : '返回主机选择'}
                </button>
              ) : (
                <button disabled={busy} onClick={() => connect(h.id)}>
                  连接
                </button>
              )}
              {!current && (
                <button
                  className="removeHost"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await desktop.removeHost(h.id);
                      announce('已移除本地记录，吊销设备请在主机操作。');
                    })
                  }
                >
                  移除
                </button>
              )}
            </div>
          ))}
          {current ? (
            <p>返回{home === 'local' ? '本机的设置 → 远程与主机' : '主机选择页'}添加、移除或重新配对。</p>
          ) : adding && (
            <form
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const values = new FormData(form);
                void run(async () => {
                  const added = await desktop.addHost({
                    name: String(values.get('name')).trim(),
                    baseUrl: String(values.get('baseUrl')).trim(),
                    code: String(values.get('code')).trim(),
                  });
                  form.reset();
                  showForm(false);
                  announce(added.name + ' 配对成功，请点击连接。');
                });
              }}
            >
              <h4>添加常驻主机</h4>
              <label>
                名称
                <input required name="name" maxLength={80} placeholder="例如：开发主机" />
              </label>
              <label>
                主机地址
                <input required name="baseUrl" type="url" placeholder="https://box.ts.net" />
              </label>
              <label>
                配对码
                <input required type="password" name="code" maxLength={64} placeholder="一次性配对码" />
              </label>
              <p>
                在主机运行 <code>specpilot pair</code> 获取配对码。使用 Tailscale HTTPS，或通过 WSL2 / SSH
                隧道连接 <code>http://127.0.0.1:4318</code>。
              </p>
              <div className="hookActions">
                <button type="button" disabled={busy} onClick={() => { warn(''); showForm(false); }}>
                  取消
                </button>
                <button className="primary" disabled={busy}>
                  添加主机
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
    </section>
  );
}

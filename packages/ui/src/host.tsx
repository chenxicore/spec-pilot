import { useEffect, useRef, useState } from 'react';
import { Choice } from './choice';
import { api, isAdmin, native } from './index';
import type { HostProof } from '../../orchestrator/src/headless-proof';

type Preview = { path: string; html: string; truncated: boolean; skippedAssets: string[] };

export function HostDelivery({
  space,
  graph,
  node,
  tree,
}: {
  space: string;
  graph: string;
  node: string;
  tree?: string;
}) {
  const [proof, setProof] = useState<HostProof | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const [show, select] = useState<'preview' | 'proof'>();
  const [index, viewport] = useState(0);
  const [pending, busy] = useState(false);
  const [error, fail] = useState('');
  const path = 'verify/browser/proofs/' + node;
  useEffect(() => {
    if (!node) return;
    const controller = new AbortController();
    void api<{ latest: HostProof | null }>(path, undefined, 'GET', controller.signal)
      .then(({ latest }) => setProof((old) => old ?? latest))
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [path, node]);
  async function open(action: 'preview' | 'proof') {
    busy(true);
    fail('');
    select(undefined);
    try {
      if (action === 'proof') {
        setProof(
          await api<HostProof>('verify/browser/run', {
            workspaceId: space,
            graphId: graph,
            nodeId: node || undefined,
            worktreeId: tree,
          }),
        );
      } else {
        const result = await api<Preview>(
          'projects/' + space + '/conversation/runs/' + node + '/inline-preview',
        );
        const nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce;
        if (!nonce) throw Error('请刷新页面后重新预览');
        setPreview({
          ...result,
          html: result.html.replaceAll('nonce="SPECPILOT_PREVIEW_NONCE"', 'nonce="' + nonce + '"'),
        });
      }
      select(action);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      busy(false);
    }
  }
  const view = proof?.views[index];
  return (
    <section className="delivery hostDelivery">
      <div className="proofRow">
        {!tree && (
          <button
            disabled={pending}
            aria-pressed={show === 'preview'}
            onClick={() => (show === 'preview' ? select(undefined) : void open('preview'))}
          >
            安全预览
          </button>
        )}
        <button className="primary" disabled={pending} onClick={() => void open('proof')}>
          {pending ? '处理中…' : '浏览器验收'}
        </button>
        {proof && (
          <button
            disabled={pending}
            aria-pressed={show === 'proof'}
            onClick={() => select(show === 'proof' ? undefined : 'proof')}
          >
            最近验收 · {proof.passed ? '通过' : '未通过'}
          </button>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
      {preview && show === 'preview' && (
        <>
          <small>
            {preview.path} · 隔离预览{preview.truncated && ' · 已截断'}
            {!!preview.skippedAssets.length && ' · 跳过 ' + preview.skippedAssets.length + ' 个资源'}
          </small>
          <iframe
            title="安全预览"
            sandbox="allow-scripts allow-forms"
            srcDoc={preview.html}
            referrerPolicy="no-referrer"
          />
        </>
      )}
      {show === 'proof' && proof && view && (
        <>
          <div className="proofRow">
            {proof.views.map((v, i) => (
              <button key={v.width} aria-pressed={i === index} onClick={() => viewport(i)}>
                {i ? '手机' : '桌面'} {v.width}×{v.height}
              </button>
            ))}
          </div>
          <small>
            {view.overflow ? '横向溢出 ' + (view.scrollWidth - view.width) + ' px' : '无横向溢出'}
            {' · ' + view.errors + ' 错误 · ' + view.warnings + ' 警告 · ' + view.failed.length + ' 请求失败'}
            {!view.nonempty && ' · 内容为空'}
          </small>
          <img
            key={view.width}
            alt={view.width + ' 验收截图'}
            src={'/api/verify/browser/proofs/' + proof.nodeId + '/' + proof.id + '/' + view.width + '.png'}
            onError={() => fail('截图加载失败')}
          />
          {!!(view.console.length || view.failed.length) && (
            <details>
              <summary>Console · 来自原型</summary>
              {[...view.console, ...view.failed].slice(0, 8).map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  );
}

type Hook = { id: string; name: string; kind: string; publicTarget: string };
export function Webhooks({ sharing = false }: { sharing?: boolean }) {
  if (!isAdmin() || (native() && !sharing)) return null;
  return <WebhookForm />;
}
function WebhookForm() {
  const [hooks, list] = useState<Hook[]>([]);
  const [kind, choose] = useState('generic');
  const [pending, busy] = useState(false);
  const [status, report] = useState<{ text: string; error?: boolean }>();
  const form = useRef<HTMLFormElement>(null);
  async function action(op: 'add' | 'remove' | 'test' | 'list', id = '') {
    busy(true);
    report(undefined);
    try {
      if (op === 'add' && form.current) {
        const values = Object.fromEntries([...new FormData(form.current)].filter(([, v]) => v));
        await api('webhooks', { ...values, kind });
        form.current.reset();
        choose('generic');
      }
      if (op === 'remove') await api('webhooks/' + id, undefined, 'DELETE');
      if (op === 'test') {
        await api('webhooks/' + id + '/test', {});
        report({ text: '测试通知已发送' });
      } else {
        list((await api<{ webhooks: Hook[] }>('webhooks')).webhooks);
        if (op !== 'list') report({ text: op === 'add' ? '通知已添加' : '通知已移除' });
      }
    } catch (e) {
      report({ text: (e as Error).message, error: true });
    } finally {
      busy(false);
    }
  }
  useEffect(() => {
    void action('list');
  }, []);
  return (
    <section className="prefCard hookSettings">
      <h3>Webhook 通知</h3>
      <p>仅在等待确认、完成或失败时通知。地址和密钥保存在主机上。</p>
      {hooks.length > 0 && (
        <>
          <h4>已配置通知</h4>
          {hooks.map((h) => (
            <div key={h.id} className="hookRow">
              <div>
                <strong>{h.name}</strong>
                <small>{h.publicTarget}</small>
              </div>
              <button disabled={pending} onClick={() => void action('test', h.id)}>测试</button>
              <button disabled={pending} onClick={() => void action('remove', h.id)}>移除</button>
            </div>
          ))}
        </>
      )}
      <form
        ref={form}
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void action('add');
        }}
      >
        <h4>新增通知</h4>
        <div className="hookType">
          类型
          <Choice
            label="类型"
            value={kind}
            change={choose}
            disabled={pending}
            options={[
              ['generic', '通用 Webhook'],
              ['feishu', '飞书'],
              ['bark', 'Bark'],
              ['telegram', 'Telegram'],
              ['ntfy', 'ntfy'],
            ]}
          />
        </div>
        <label>
          名称
          <input name="name" maxLength={60} required />
        </label>
        <label>
          通知地址
          <input name="url" placeholder="https://" type="password" autoComplete="new-password" required />
        </label>
        {kind === 'feishu' && (
          <label>
            签名密钥（可选）
            <input name="secret" minLength={8} type="password" autoComplete="new-password" />
          </label>
        )}
        {kind === 'telegram' && (
          <label>
            Chat ID
            <input name="chatId" minLength={4} required />
          </label>
        )}
        <label>
          工作台公共地址（可选）
          <input name="publicBaseUrl" type="url" placeholder="https://" />
        </label>
        <div className="hookActions">
          {status && <span role={status.error ? 'alert' : 'status'}>{status.text}</span>}
          <button type="submit" className="primary" disabled={pending}>添加通知</button>
        </div>
      </form>
    </section>
  );
}

import { useEffect, useState, useRef } from 'react';
import { native, api } from './index';
import { tr } from './i18n';
import type { BrowserProof } from '../../desktop/src/index';
import type { gitStatus } from '../../orchestrator/src/git-delivery';
type Status = ReturnType<typeof gitStatus>;
function Thumbnail({ bytes }: { bytes: Uint8Array }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let active = true;
    void createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' })).then((image) => {
      const c = canvas.current;
      if (active && c) {
        c.width = image.width;
        c.height = image.height;
        c.getContext('2d')?.drawImage(image, 0, 0);
      }
      image.close();
    });
    return () => {
      active = false;
    };
  }, [bytes]);
  return <canvas ref={canvas} />;
}
export function Delivery({
  space,
  tree,
  node,
  graph,
  html,
  revert,
}: {
  space: string;
  tree?: string;
  node: string;
  graph: string;
  html?: string;
  revert?: () => void;
}) {
  const [status, set] = useState<Status>(),
    [pending, wait] = useState(false),
    [error, fail] = useState(''),
    [paths, pick] = useState<string[]>([]),
    [message, edit] = useState(''),
    [confirm, ask] = useState(false),
    [proof, report] = useState<BrowserProof>(),
    [receipt, save] = useState('');
  const url = 'workspaces/' + space + '/git',
    suffix = tree ? '?treeId=' + tree : '';
  const action = async (fn: () => Promise<void>) => {
    if (pending) return;
    wait(true);
    fail('');
    try {
      await fn();
    } catch (e) {
      fail((e as Error).message);
      ask(false);
    } finally {
      wait(false);
    }
  };
  const load = async () => {
    pick([]);
    ask(false);
    set(await api<Status>(url + suffix));
  };
  const send = (kind: string, files: string[]) =>
    action(async () => {
      if (!status) return;
      const result = await api<{ hash?: string }>(url + '/' + kind + suffix, {
        paths: files,
        revision: status.revision,
        ...(kind === 'commit' ? { message, confirmed: true } : {}),
      });
      if (result.hash) {
        save(result.hash.slice(0, 10));
        edit('');
      }
      await load();
    });
  const group = (label: string, items: string[], staged = false) => {
    if (!items.length) return null;
    const selected = items.filter((p) => paths.includes(label + p));
    return (
      <div className="gitGroup">
        <div>
          <strong>
            {label} · {items.length}
          </strong>
          <button
            disabled={pending || !selected.length}
            onClick={() => send(staged ? 'unstage' : 'stage', selected)}
          >
            {staged ? tr('gitUnstage') : tr('gitStage')}
          </button>
        </div>
        {items.map((p) => (
          <label key={p}>
            <input
              type="checkbox"
              checked={paths.includes(label + p)}
              disabled={pending}
              onChange={(e) =>
                pick(e.target.checked ? [...paths, label + p] : paths.filter((x) => x !== label + p))
              }
            />
            {p}
          </label>
        ))}
      </div>
    );
  };
  return (
    <section className="delivery">
      <div className="proofRow">
        {native('nativePreview') && (html || tree) && (
          <button
            disabled={pending}
            onClick={() =>
              action(async () => {
                if (!window.desktop) return;
                report(undefined);
                report(
                  await window.desktop.verifyBrowser({
                    workspaceId: space,
                    graphId: graph,
                    nodeId: html || node || undefined,
                    worktreeId: html ? undefined : tree,
                  }),
                );
              })
            }
          >
            {tr('runProof')}
          </button>
        )}
        {revert && (
          <button disabled={pending} onClick={revert}>
            {tr('revertOnly')}
          </button>
        )}
        {pending && <small>{tr('loading')}</small>}
      </div>
      {error && <small role="alert">{error}</small>}
      {proof && (
        <details open className="proofResult">
          <summary>
            {proof.passed ? tr('proofPass') : tr('proofWarn')} · {proof.checkpoint.slice(0, 8)}
          </summary>
          <div>
            {proof.views.map((v) => (
              <section key={v.width}>
                <Thumbnail bytes={v.thumbnail} />
                <small>
                  {v.width} × {v.height} · {v.overflow ? tr('proofOverflow') : '✓'} · {v.errors} E /{' '}
                  {v.warnings} W
                </small>
              </section>
            ))}
          </div>
          {proof.views.some((v) => v.console.length || v.failed.length) && (
            <details open={!proof.passed}>
              <summary>{tr('untrustedLog')}</summary>
              <small>
                {[...new Set(proof.views.flatMap((v) => [...v.console, ...v.failed]))]
                  .slice(0, 6)
                  .join(' · ')}
              </small>
            </details>
          )}
        </details>
      )}
      <details
        className="gitDelivery"
        onToggle={(e) => {
          if (e.currentTarget.open) void action(load);
        }}
      >
        <summary>
          Git · {tr('gitDelivery')}
          {receipt && ' · ' + receipt}
        </summary>
        {status === null && <small>{tr('gitMissing')}</small>}
        {status && (
          <>
            <button onClick={() => action(load)} disabled={pending}>
              {tr('gitRefresh')}
            </button>
            {status.blocked && <small>{tr('gitBlocked')}</small>}
            {group(tr('gitStaged'), status.staged, true)}
            {group(tr('gitUnstaged'), status.unstaged)}
            {group(tr('gitUntracked'), status.untracked)}
            {!!status.staged.length && (
              <>
                <input
                  type="text"
                  aria-label={tr('gitMessage')}
                  placeholder={tr('gitMessage')}
                  value={message}
                  disabled={pending}
                  onChange={(e) => {
                    edit(e.target.value);
                    ask(false);
                  }}
                />
                {confirm && (
                  <p>
                    {tr('gitOnly')} · {status.staged.join(' · ')}
                  </p>
                )}
                <button
                  ref={(element) => {
                    if (confirm) element?.scrollIntoView({ block: 'nearest' });
                  }}
                  className="primary"
                  disabled={pending || !message.trim() || status.blockedIndex}
                  onClick={() => (confirm ? send('commit', status.staged) : ask(true))}
                >
                  {confirm ? tr('gitConfirm') : tr('gitCommit')}
                </button>
              </>
            )}
            <details open>
              <summary>{tr('gitHistory')}</summary>
              {status.history.map((h) => (
                <div className="gitEntry" key={h.id}>
                  <code>{h.id}</code> {h.title} <small>{new Date(h.at * 1000).toLocaleDateString()}</small>
                </div>
              ))}
            </details>
          </>
        )}
      </details>
    </section>
  );
}

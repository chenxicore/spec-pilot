import type { Terminal as XTerm, ITheme } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import type { ProviderInfo } from './agents';
import { tr } from './i18n';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { api } from './index';

export function terminalAgents(data: ProviderInfo[], workspace: boolean, coordinated: boolean) {
  return workspace && !coordinated
    ? data.filter((a) => a.enabled && a.executable && a.runMode === 'cli')
    : [];
}

const lightTheme: ITheme = {
  background: '#ffffff',
  foreground: '#1f2328',
  cursor: '#1f2328',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(59, 130, 246, 0.22)',
  black: '#1f2328',
  red: '#cf222e',
  green: '#1a7f37',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#116329',
  brightYellow: '#633c01',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f',
};

const darkTheme: ITheme = {
  background: '#0d0f12',
  foreground: '#eceff4',
  cursor: '#eceff4',
  cursorAccent: '#0d0f12',
  selectionBackground: 'rgba(96, 165, 250, 0.28)',
  black: '#1e232a',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#d8dee9',
  brightBlack: '#64748b',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#f8fafc',
};

function isDarkMode() {
  const scheme = document.documentElement.style.colorScheme;
  if (scheme === 'dark') return true;
  if (scheme === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

export type HostedSession = {
  id: string;
  cwd: string;
  branch?: string;
  graphId?: string;
  treeId?: string;
  command?: string;
};
export function TerminalDrawer({
  agentId,
  isolation,
  onSession,
  ref,
  workspaceId,
  graphId,
  treeId,
  focused,
  close,
}: {
  agentId?: string;
  isolation?: string;
  onSession?: (info: HostedSession) => void;
  ref: Ref<{ stop: () => Promise<void> }>;
  workspaceId?: string;
  graphId?: string;
  treeId?: string;
  focused: boolean;
  close: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const xterm = useRef<XTerm | undefined>(undefined);
  const fitRef = useRef<FitAddon | undefined>(undefined);
  const [error, warn] = useState('');
  const [cwd, setCwd] = useState('');
  const session = useRef<Promise<string> | undefined>(undefined);
  const suspend = useRef(() => {});
  const [closing, lock] = useState(false);
  const scopedGraph = treeId || agentId ? graphId : undefined;

  useEffect(() => {
    if (!focused) return;
    requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
      } catch {}
      xterm.current?.focus();
    });
  }, [focused]);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let active = true;
    let observer: ResizeObserver | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let streamAbort: AbortController | undefined;
    let termUrl = '';
    let sendChain = Promise.resolve();
    let lastSize = '';
    let schemeObserver: MutationObserver | undefined;
    let media: MediaQueryList | undefined;
    let syncTheme: (() => void) | undefined;
    let dataSub: { dispose(): void } | undefined;
    let term: XTerm | undefined;

    warn('');
    setCwd('');

    const fail = (e: Error) => {
      if (active) warn(e.message);
    };

    const payload = workspaceId ? { workspaceId, graphId: scopedGraph, treeId, agentId, isolation } : {};
    const pending = api<HostedSession>('terminal', payload).then((info) => {
      const { id, cwd: dir } = info;
      if (active) onSession?.(info);
      if (active && dir) setCwd(dir);
      return 'terminal/' + id;
    });
    session.current = pending;

    const queueSend = (body: unknown) => {
      if (!active) return;
      sendChain = sendChain
        .then(() => pending)
        .then(async (url) => {
          if (active) await api(url, body);
        })
        .catch((e) => {
          fail(e as Error);
        });
    };

    void Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')])
      .then(([xMod, fitMod]) => {
        if (!active) return;
        const XTermCtor =
          xMod.Terminal ?? (xMod as unknown as { default: { Terminal: typeof XTerm } }).default.Terminal;
        const FitCtor =
          fitMod.FitAddon ??
          (fitMod as unknown as { default: { FitAddon: typeof FitAddon } }).default.FitAddon;
        const instance = new XTermCtor({
          cursorBlink: true,
          cursorStyle: 'bar',
          fontFamily: "ui-monospace, 'SF Mono', Menlo, Monaco, 'Cascadia Mono', Consolas, monospace",
          fontSize: 13,
          lineHeight: 1.45,
          scrollback: 5000,
          theme: isDarkMode() ? darkTheme : lightTheme,
        });
        const fit = new FitCtor();
        instance.loadAddon(fit);
        instance.open(container);
        term = instance;
        xterm.current = instance;
        fitRef.current = fit;

        if (instance.textarea) {
          instance.textarea.setAttribute('aria-label', tr('terminalInput'));
          instance.textarea.setAttribute('spellcheck', 'false');
        }

        syncTheme = () => {
          instance.options.theme = isDarkMode() ? darkTheme : lightTheme;
        };
        schemeObserver = new MutationObserver(syncTheme);
        schemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
        media = window.matchMedia?.('(prefers-color-scheme: dark)');
        media?.addEventListener('change', syncTheme);

        // Let workbench shortcuts bubble while keeping terminal control keys native.
        instance.attachCustomKeyEventHandler((event) => {
          if (event.type !== 'keydown') return true;
          const mod = event.metaKey || event.ctrlKey;
          const k = event.key.toLowerCase();
          if (event.metaKey && !event.ctrlKey && !event.altKey) {
            if (['k', ',', 'b', '\\', 'j', 'n'].includes(k)) return false;
            if (k === 'c' && instance.hasSelection()) {
              void navigator.clipboard.writeText(instance.getSelection()).catch(() => {});
              instance.clearSelection();
              return false;
            }
            if (k === 'l') {
              instance.clear();
              return false;
            }
          }
          if (mod && !event.altKey && (k === '\\' || (k === 'j' && !event.shiftKey))) return false;
          return true;
        });

        dataSub = instance.onData((data) => {
          if (data) queueSend({ data });
        });

        const syncSize = () => {
          if (!active || !container.clientWidth || !container.clientHeight) return;
          try {
            fit.fit();
          } catch {
            return;
          }
          const cols = Math.max(10, Math.min(500, instance.cols));
          const rows = Math.max(2, Math.min(200, instance.rows));
          const key = `${cols}x${rows}`;
          if (termUrl && key !== lastSize) {
            lastSize = key;
            api(termUrl, { rows, cols }).catch(fail);
          }
        };

        return pending.then((url) => {
          if (!active) return;
          termUrl = url;
          syncSize();
          instance.focus();
          observer = new ResizeObserver(syncSize);
          observer.observe(container);

          let after = 0;
          const connect = async () => {
            while (active) {
              streamAbort = new AbortController();
              try {
                const res = await fetch('/api/' + url + '/stream?after=' + after, {
                  signal: streamAbort.signal,
                });
                if (!res.ok || !res.body) throw Error(tr('sessionEnded'));
                reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buf = '';
                while (active) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  buf += decoder.decode(value, { stream: true });
                  let sep;
                  while ((sep = buf.indexOf('\n\n')) !== -1) {
                    const frame = buf.slice(0, sep);
                    buf = buf.slice(sep + 2);
                    const line = frame
                      .split('\n')
                      .find((l) => l.startsWith('data: '))
                      ?.slice(6);
                    if (!line) continue;
                    const msg = JSON.parse(line) as { seq?: number; data?: string; ended?: boolean };
                    if (typeof msg.seq === 'number') after = msg.seq;
                    if (msg.data) instance.write(msg.data);
                    if (msg.ended) {
                      observer?.disconnect();
                      termUrl = '';
                      instance.options.disableStdin = true;
                      if (active) warn(tr('sessionEnded'));
                      return;
                    }
                  }
                }
              } catch {
                if (!active || streamAbort.signal.aborted) return;
                await new Promise((r) => setTimeout(r, 300));
              }
            }
          };
          void connect();
        });
      })
      .catch(fail);

    suspend.current = () => {
      active = false;
      streamAbort?.abort();
      void reader?.cancel().catch(() => {});
      observer?.disconnect();
    };

    const leave = () =>
      void pending.then((url) => fetch('/api/' + url, { method: 'DELETE', keepalive: true })).catch(fail);
    window.addEventListener('pagehide', leave);

    return () => {
      window.removeEventListener('pagehide', leave);
      schemeObserver?.disconnect();
      if (syncTheme) media?.removeEventListener('change', syncTheme);
      dataSub?.dispose();
      suspend.current();
      xterm.current = undefined;
      fitRef.current = undefined;
      term?.dispose();
      if (session.current === pending) void pending.then((url) => api(url, undefined, 'DELETE')).catch(fail);
    };
  }, [workspaceId, scopedGraph, treeId, agentId, isolation]);

  async function stop() {
    if (closing) return;
    suspend.current();
    lock(true);
    const url = await session.current?.catch(() => undefined);
    try {
      if (url) await api(url, undefined, 'DELETE');
      session.current = undefined;
      close();
    } catch (e) {
      warn((e as Error).message);
      lock(false);
    }
  }

  useImperativeHandle(ref, () => ({ stop }));

  return (
    <section
      className="shell"
      aria-label={tr('embeddedTerminal')}
      title={cwd || undefined}
      onMouseDown={() => xterm.current?.focus()}
    >
      {error && (
        <div className="shellBanner" role="status">
          {error}
        </div>
      )}
      <div className="xtermHost" ref={host} role="log" />
    </section>
  );
}

import { tr, message } from './i18n';
import type { Desktop } from '../../desktop/src/index';
// The Electron smoke harness narrows this optional browser capability to required.
interface BrowserCapabilities { desktop?: Desktop }
declare global {
  interface Window extends BrowserCapabilities {}
}
export type AuthSession = {
  mode: 'remote' | 'local';
  scope: 'operator' | 'admin';
  deviceId: string;
  csrfToken: string | null;
  capabilities: { localActions: boolean; nativePreview: boolean; nativePicker: boolean };
};
let session: AuthSession | undefined;
export function setSession(next?: AuthSession) {
  session = next;
}
// The CSRF key rotates on daemon restart; never replay an interrupted write.
export async function refreshSession() {
  const current = session;
  if (!current || current.mode !== 'remote') return;
  const next = await api<AuthSession>('auth/me', undefined, 'GET', AbortSignal.timeout(15000));
  if (session !== current) return;
  if (next.mode !== 'remote' || next.deviceId !== current.deviceId || next.scope !== current.scope ||
      (current.csrfToken === null ? next.csrfToken !== null : !next.csrfToken))
    throw Object.assign(Error('设备会话已变更'), { status: 401 });
  setSession(next);
}
export function isAdmin() {
  return session ? session.scope === 'admin' : typeof window === 'undefined' || !!window.desktop;
}
export function native(capability: keyof AuthSession['capabilities'] = 'localActions') {
  return (typeof window === 'undefined' || !!window.desktop) && (!session || (session.mode === 'local' && session.capabilities[capability]));
}

export type Space = { id: string; path: string };
export type GraphPatch = { title?: string; pinned?: boolean; archived?: boolean };
export type Graph = {
  pinned?: number;
  archived?: number;
  updated?: number;
  lead?: string;
  planVersion?: number;
  policy?: string;
  id: string;
  workspaceId: string;
  title: string;
  status: string;
};
export type Turn = {
  slot?: string;
  attempt?: string;
  planVersion?: number;
  writeAccess?: number;
  id: string;
  graphId: string;
  roleId?: 'execution' | 'thinking' | 'review';
  detail?: string;
  checkpoint?: string;
  worktreeId?: string;
  sessionId?: string | null;
  provider: string;
  status: string;
  prompt: string;
  reply: string;
  tools: string;
  pending: string | null;
  error: string | null;
  usage: string | null;
};
export type Artifact = { id: string; nodeId: string; path: string; kind: string };
export type Mail = {
  id: string;
  graphId: string;
  kind: string;
  body?: string;
  fromHandle: string;
  toHandle: string;
  replyToId?: string;
  nodeId?: string;
  status: string;
};
export type Participant = {
  graphId: string;
  handle: string;
  status: string;
  provider: string;
  label: string;
};
export type State = {
  messages?: Mail[];
  participants?: Participant[];
  trees?: {
    id: string;
    graphId: string;
    port: number;
    branch: string;
    conflicts?: string;
    previewRunning?: number;
  }[];
  workspaces: Space[];
  nodes: Turn[];
  graphs: Graph[];
  artifacts: Artifact[];
  seq: number;
};
import { profiles, builtins } from '../../core-runtime/src/profiles';
export const names: Record<string, string> = {
  ...Object.fromEntries(builtins.map((id) => [id, profiles[id].name])),
  get auto() {
    return tr('auto');
  },
};
export const statuses: Record<string, string> = {
  get running() {
    return tr('running');
  },
  get passed() {
    return tr('passed');
  },
  get rejected() {
    return tr('rejected');
  },
  get waiting_approval() {
    return tr('needsApproval');
  },
  get skipped() {
    return tr('skip');
  },
  get ready() {
    return tr('ready');
  },
  get pending() {
    return tr('actionNeeded');
  },
  get failed() {
    return tr('failed');
  },
  get done() {
    return tr('completed');
  },
  get cancelled() {
    return tr('stopped');
  },
  get interrupted() {
    return tr('interrupted');
  },
};
export async function api<T>(
  path: string,
  body?: unknown,
  method = body ? 'POST' : 'GET',
  signal?: AbortSignal,
): Promise<T> {
  const current = session;
  const csrf = current?.csrfToken;
  const r = await fetch('/api/' + path, {
    method,
    signal,
    headers: {
      ...(csrf && !/^(GET|HEAD)$/i.test(method) ? { 'X-SpecPilot-CSRF': csrf } : {}),
      'Content-Type': 'application/json',
      'Accept-Language': globalThis.document?.documentElement.lang ?? 'zh-CN',
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    if (r.status === 401 && current && current === session) window.dispatchEvent(new Event('session-expired'));
    const text = message((await r.json().catch(() => ({}))).error) || tr('actionFailedRefreshAndRetry');
    throw Object.assign(Error(text), { status: r.status });
  }
  return r.json();
}
export function upload(file: File) {
  return new Promise<{ name: string; data: string }>((ok, fail) => {
    const reader = new FileReader();
    reader.onerror = () => fail(Error(tr('attachmentReadFailed')));
    reader.onload = () => ok({ name: file.name, data: String(reader.result).split(',')[1] });
    reader.readAsDataURL(file);
  });
}

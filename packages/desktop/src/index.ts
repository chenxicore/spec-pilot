import { containsCredentialMarker } from '../../../src/server/process/credential-markers.mjs';

export const panelLimits = { left: [210, 390], right: [300, 900] } as const;
export type Preferences = {
  favorites?: import('../../ui/src/model-families').Favorite[];
  leftWidth: number;
  rightWidth: number;
  sendKey: 'enter' | 'mod';
  editor: 'auto' | 'antigravity' | 'cursor' | 'code';
  closeMode: 'tray' | 'quit';
  theme: 'system' | 'light' | 'dark';
  language: 'zh-CN' | 'en-US';
};
export type Config = { port: number; pid: number; token: string };
export type Bounds = { x: number; y: number; width: number; height: number };
export type Viewport = 'auto' | 1440 | 390;
export type Notice = { graphId: string; title: string; body: string };
export type PickResult = {
  context: { selector: string; dom: string; styles: Record<string, string> };
  png: string;
};
export type BrowserProof = {
  id: string;
  nodeId: string;
  checkpoint: string;
  at: number;
  passed: boolean;
  views: {
    width: number;
    height: number;
    overflow: boolean;
    nonempty: boolean;
    isolated: boolean;
    errors: number;
    warnings: number;
    console: string[];
    failed: string[];
    thumbnail: Uint8Array;
  }[];
};
export type PublicHost = {
  id: string;
  name: string;
  baseUrl: string;
  scope: 'operator' | 'admin';
  createdAt?: number;
  lastConnectedAt?: number;
};
export type AppUpdateInfo = import('./updater').AppUpdateInfo;
export type AppUpdateInstallResult = import('./updater').AppUpdateInstallResult;
export type Desktop = {
  checkAppUpdate(): Promise<AppUpdateInfo>;
  installAppUpdate(version: string): Promise<AppUpdateInstallResult>;
  openReleasePage(version?: string): Promise<void>;
  listHosts(): Promise<{ activeHostId: string; localAvailable: boolean; hosts: PublicHost[] }>;
  addHost(input: { name: string; baseUrl: string; code: string }): Promise<PublicHost>;
  testHost(id: string): Promise<{ ok: boolean; scope?: PublicHost['scope']; error?: string }>;
  switchHost(id: string): Promise<void>;
  removeHost(id: string): Promise<void>;
  verifyBrowser(ref: {
    workspaceId: string;
    graphId?: string;
    nodeId?: string;
    worktreeId?: string;
  }): Promise<BrowserProof>;
  getBridgeConfig(
    update?: Preferences,
  ): Promise<
    Config &
      Preferences & {
        appVersion: string;
        trayText: string;
        inset?: number;
        hostMode: 'local' | 'remote' | 'picker';
        activeHost: { id: string; name: string; baseUrl?: string };
      }
  >;
  pickSkillSource(): Promise<string | undefined>;
  openSkillInEditor(key: string): Promise<void>;
  pickWorkspaceDirectory(): Promise<string | undefined>;
  openInFinder(path: string): Promise<void>;
  openInTerminal(path: string): Promise<void>;
  openInEditor(path: string | { space: string; path: string; treeId?: string }): Promise<void>;
  setPreviewTarget(
    url: string,
    bounds: Bounds,
    viewport: Viewport,
    action?: PreviewAction,
    tab?: string,
  ): Promise<PickResult | undefined>;
  hidePreview(mode?: 'suspend', tab?: string): Promise<void>;
  showNotification(payload: Notice): Promise<void>;
};
export type PreviewAction = 'pick' | 'cancel' | 'back' | 'forward' | 'reload' | 'navigate';
export function hasCredentials(url: URL) {
  return !!(
    url.username ||
    url.password ||
    containsCredentialMarker(url.href) ||
    [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1).split('?').at(-1)).keys()].some(
      (key) =>
        /^(?:password|passwd|token|(?:access|refresh|id)[_-]?token|api[_-]?key|authorization|(?:client[_-]?)?secret)$/i.test(
          key,
        ),
    )
  );
}
const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
const domain = /^[^:/?#\s]+\.[^:/?#\s]+(?::\d+)?(?:[/?#]|$)/;
export function looksLikeAddress(raw: string, fileMatch = false) {
  return /^[a-z][a-z\d+.-]*:|^\/\//i.test(raw) || localHost.test(raw) || (!fileMatch && domain.test(raw));
}

// Only user input gets scheme completion. Chromium events must already be absolute.
export function browserAddress(input: string, port: number) {
  const raw = input.trim();
  const local = localHost.test(raw);
  const absolute = /^https?:\/\//i.test(raw);
  if (!absolute && !local && !domain.test(raw)) throw Error('Invalid browser address');
  return target(absolute ? raw : (local ? 'http://' : 'https://') + raw, port, false).href;
}

function reserved(url: URL, port: number) {
  const effective = Number(url.port || (['https:', 'wss:'].includes(url.protocol) ? 443 : 80));
  return effective === port || effective === 4317 || /(?:^|\.)preview\.localhost\.*$/i.test(url.hostname);
}

// Vite authenticates its own same-origin HMR socket with a short-lived nonce.
// This applies only to socket handshakes, never a typed URL, redirect or frame.
export function localHmrSocket(value: string, page: string, port: number) {
  try {
    const socket = new URL(value);
    if (
      !['localhost', '127.0.0.1', '[::1]'].includes(socket.hostname) ||
      !['ws:', 'wss:'].includes(socket.protocol) ||
      !/^\?token=[A-Za-z0-9_-]{12}$/.test(socket.search)
    )
      return false;
    socket.search = '';
    return (
      browserRequestAllowed(socket.href, port, true) &&
      socket.origin.replace(/^ws/, 'http') === new URL(page).origin
    );
  } catch {
    return false;
  }
}

// Apply to every request, not just user navigations. Reserve ports on all hosts,
// including aliases, IPv6 and redirects; a guest must never become a signed view.
export function browserRequestAllowed(value: string, port: number, resource = false): boolean {
  try {
    const url = new URL(value);
    if (resource && url.protocol === 'data:') return true;
    if (resource && url.protocol === 'blob:')
      return url.origin === 'null' || browserRequestAllowed(url.origin, port);
    if (!['http:', 'https:'].includes(url.protocol) && !(resource && ['ws:', 'wss:'].includes(url.protocol)))
      return false;
    const authority = /^[a-z]+:\/\/([^/?#]+)/i.exec(value)?.[1];
    if (!authority || authority.includes('@') || /[\x00-\x20\\]/.test(value)) return false;
    if (url.hostname === '127.0.0.1' && !/^127\.0\.0\.1(?::\d+)?$/.test(authority)) return false;
    return !reserved(url, port) && !hasCredentials(url);
  } catch {
    return false;
  }
}

export function target(value: string, port: number, allowSigned = true) {
  const url = new URL(value);
  if (browserRequestAllowed(value, port)) return url;
  if (
    !allowSigned ||
    port === 4317 ||
    Number(url.port) !== port ||
    !value.startsWith('http://127.0.0.1:' + port + '/') ||
    /[\x00-\x20\\]/.test(value) ||
    hasCredentials(url) ||
    url.search ||
    url.hash ||
    !/^\/api\/projects\/[a-f0-9-]{36}\/conversation\/runs\/[a-f0-9-]{36}\/files\/.+\.html?$/i.test(
      url.pathname,
    )
  )
    throw Error('Invalid preview target');
  return url;
}

export function evidenceRequestAllowed(raw: string, origin: string, port: number, method: string) {
  try {
    const dest = new URL(raw);
    return (
      ['GET', 'HEAD'].includes(method) &&
      dest.origin === origin &&
      dest.hostname === '127.0.0.1' &&
      dest.protocol === 'http:' &&
      browserRequestAllowed(raw, port)
    );
  } catch {
    return false;
  }
}
export function signedRequestAllowed(value: string, origin: string, method: string) {
  try {
    const u = new URL(value);
    return (
      (method === 'GET' || method === 'HEAD') &&
      u.protocol === 'http:' &&
      u.origin === origin &&
      !hasCredentials(u)
    );
  } catch {
    return false;
  }
}

export function layout(b: Bounds, viewport: Viewport) {
  if (
    !['auto', 1440, 390].includes(viewport) ||
    ![b.x, b.y, b.width, b.height].every((v) => Number.isFinite(v) && v >= 0 && v <= 32000) ||
    b.width < 1 ||
    b.height < 1
  )
    throw Error('预览尺寸无效');
  if (viewport === 'auto') {
    const width = Math.max(1, Math.round(b.width));
    const height = Math.max(1, Math.round(b.height));
    return {
      bounds: { x: Math.round(b.x), y: Math.round(b.y), width, height },
      size: { width, height },
      scale: 1,
    };
  }
  const size = { width: viewport, height: viewport === 1440 ? 900 : 844 };
  const scale = Math.min(b.width / size.width, b.height / size.height, 1);
  const width = Math.round(scale * size.width),
    height = Math.round(scale * size.height);
  return {
    size,
    scale,
    bounds: {
      width,
      height,
      x: Math.round(b.x + (b.width - width) / 2),
      y: Math.round(b.y + (b.height - height) / 2),
    },
  };
}

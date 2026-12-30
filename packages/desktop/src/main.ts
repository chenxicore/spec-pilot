import { z } from 'zod';
import { isFavorite, type Favorite } from '../../ui/src/model-families';
import { tr, setLanguage } from '../../ui/src/i18n';
import { publish } from '../../orchestrator/src/discovery';
import {
  app,
  BaseWindow,
  BrowserWindow,
  WebContentsView,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  safeStorage,
  shell,
  Tray,
} from 'electron';
import { join } from 'node:path';
import { lstatSync, readFileSync, renameSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { openEditor, observe } from './integration';
import { localContextPathPolicy } from '../../../src/services/conversation-file-context';
import { dataRoot } from '../../orchestrator/src/db';
import { confirmWindowsHost, hostStore } from './hosts';
import { picker } from './picker';
import { host } from './host';
import { Preview } from './preview';
import { browserVerifier } from './browser-proof';
import {
  checkLatestRelease,
  downloadVerifiedUpdate,
  releasePageUrl,
  type AppUpdateInstallResult,
} from './updater';
import { panelLimits, type Preferences, type Notice, type Viewport } from './index';

if (process.platform !== 'win32') process.umask(0o077);
const thinPackage =
  app.isPackaged &&
  JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')).name === 'specpilot-thin';
const appVersion = (() => {
  for (const rel of ['../package.json', '../../../package.json']) {
    try {
      const v = JSON.parse(readFileSync(join(__dirname, rel), 'utf8')).version;
      if (typeof v === 'string' && /^\d+\.\d+\.\d+/.test(v)) return v;
    } catch {
      /* Try next candidate. */
    }
  }
  return app.getVersion();
})();
app.setName('SpecPilot');
const root = dataRoot();
const prefsFile = join(root, 'appearance.json');
const appearance = z
  .object({
    favorites: z.array(z.custom<Favorite>(isFavorite)).max(100).optional(),
    theme: z.enum(['system', 'dark', 'light']).default('system'),
    language: z.enum(['zh-CN', 'en-US']).default('zh-CN'),
    leftWidth: z.number().int().min(panelLimits.left[0]).max(panelLimits.left[1]).default(256),
    rightWidth: z.number().int().min(panelLimits.right[0]).max(panelLimits.right[1]).default(530),
    editor: z.enum(['auto', 'antigravity', 'cursor', 'code']).default('auto'),
    closeMode: z.enum(['tray', 'quit']).default('tray'),
    sendKey: z.enum(['enter', 'mod']).default('enter'),
  })
  .strict();
function checkPrefs(value: unknown): Preferences {
  return appearance.parse(value);
}
let prefs = checkPrefs({});
try {
  prefs = checkPrefs(JSON.parse(readFileSync(prefsFile, 'utf8')));
} catch {
  /* Use defaults on first launch or damaged preferences. */
}
setLanguage(prefs.language);
app.setPath('userData', root);
app.setPath('sessionData', root);
app.setAppLogsPath(join(root, 'logs'));
app.commandLine.appendSwitch(
  'host-resolver-rules',
  'MAP *.preview.localhost 127.0.0.1, MAP localhost 127.0.0.1',
);
app.commandLine.appendSwitch('dns-prefetch-disable');
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
let tray: Tray,
  stopping = false,
  ended = false;
if (!app.requestSingleInstanceLock()) app.exit(0);
else
  void launch().catch((error) => {
    console.error(error);
    app.quit();
  });

async function launch() {
  const ready = app.whenReady();
  const thin = process.argv.includes('--thin') || thinPackage;
  if (!thin && process.platform === 'win32') {
    await ready;
    const confirmed = await confirmWindowsHost(root, async () => {
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        message: 'Windows 本地主机没有 OS 文件系统沙箱',
        detail: '仅打开可信项目。Agent、终端和验证命令可能以你的账户权限读写工作区外的文件并访问网络。只读审核依赖 Agent 的只读模式及工具权限控制。可用 --thin 仅连接远程主机。',
        buttons: ['继续使用本机', '退出'], defaultId: 1, cancelId: 1,
      });
      return response === 0;
    });
    if (!confirmed) return app.quit();
  }
  const local = thin ? undefined : await host(root, app.isPackaged);
  const bridge = local ?? (await picker(join(__dirname, app.isPackaged ? '../ui/dist' : '../../ui/dist')));
  const { config, origin, headers } = bridge;
  const store = hostStore(root, safeStorage);
  const home = {
    kind: thin ? ('picker' as const) : ('local' as const),
    id: thin ? 'picker' : 'local',
    name: thin ? '选择主机' : '本机',
    origin,
    authHeader: headers.Authorization,
  };
  let active: typeof home | ReturnType<typeof store.target> = home;
  let observer = new AbortController();
  let switching = false;
  let removePointer: (() => void) | undefined;
  process.once('SIGTERM', () => app.quit());
  app.on('before-quit', (event) => {
    if (ended) return;
    event.preventDefault();
    if (stopping) return;
    stopping = true;
    observer.abort();
    removePointer?.();
    void bridge
      .stop()
      .then(() => {
        ended = true;
        app.quit();
      })
      .catch((err) => {
        console.error(err);
        dialog.showErrorBox(tr('exitUnconfirmed'), tr('bridgeErrorCheckRunningTasks'));
      });
  });
  local?.exited.then(() => {
    removePointer?.();
    if (!stopping) dialog.showErrorBox(tr('bridgeError'), tr('workbenchDisconnectedRestartTheApp'));
  });
  await ready;
  const appIcon = nativeImage.createFromPath(join(__dirname, '../assets/SpecPilot.png'));
  if (appIcon.isEmpty()) throw Error('Missing or invalid SpecPilot.png');
  if (process.platform === 'darwin') app.dock?.setIcon(appIcon);
  nativeTheme.themeSource = prefs.theme;
  const background = () => (nativeTheme.shouldUseDarkColors ? '#0d0f12' : '#ffffff');
  const win = new BrowserWindow({
    icon: appIcon,
    width: 1380,
    height: 900,
    minWidth: 360,
    minHeight: 540,
    backgroundColor: background(),
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 17, y: 19 } }
      : {}),
    show: false,
    title: 'SpecPilot',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      sandbox: true,
      contextIsolation: true,
    },
  });
  nativeTheme.on('updated', () => {
    if (!win.isDestroyed()) win.setBackgroundColor(background());
  });
  const wc = win.webContents;
  const inset = () => (process.platform === 'darwin' && !win.isFullScreen() ? 78 : 12);
  const syncInset = () => {
    if (!wc.isDestroyed()) wc.send('window-inset', inset());
  };
  win.on('enter-full-screen', syncInset);
  win.on('leave-full-screen', syncInset);
  // Only the trusted workbench can open this empty, same-origin React portal.
  // It sits above the guest as a sibling: no composer DOM or IPC in a website.
  let capsule: WebContentsView | undefined;
  let capsuleHeight = 0;
  function positionCapsule() {
    if (!capsule || capsule.webContents.isDestroyed()) return;
    if (!capsuleHeight) return capsule.setVisible(false);
    const { width, height } = win.getContentBounds();
    const w = Math.min(604, width);
    const h = Math.min(height - 100, capsuleHeight);
    capsule.setBounds({ x: Math.round((width - w) / 2), y: height - h, width: w, height: h });
    capsule.setVisible(true);
  }
  win.on('resize', positionCapsule);
  ipcMain.on('capsule-size', (event, height: unknown) => {
    if (
      event.sender !== wc ||
      event.senderFrame !== wc.mainFrame ||
      new URL(wc.getURL()).origin !== origin ||
      active.kind !== 'local' ||
      !capsule
    )
      return;
    const size = z.number().int().min(0).max(720).safeParse(height);
    if (!size.success) return;
    capsuleHeight = size.data;
    positionCapsule();
  });
  function closeCapsule() {
    const view = capsule;
    if (!view) return;
    capsule = undefined;
    win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
  wc.setWindowOpenHandler(({ url, frameName }) => {
    if (
      url !== 'about:blank' ||
      frameName !== 'specpilot-capsule' ||
      new URL(wc.getURL()).origin !== origin ||
      active.kind !== 'local' ||
      capsule
    )
      return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        show: false,
        transparent: true,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          transparent: true,
          devTools: false,
        },
      },
      createWindow(options) {
        const view = new WebContentsView(options);
        const child = view.webContents;
        child.setWindowOpenHandler(() => ({ action: 'deny' }));
        child.on('will-frame-navigate', (event) => event.preventDefault());
        child.on('will-redirect', (event) => event.preventDefault());
        child.on('content-bounds-updated', (event) => event.preventDefault());
        child.once('destroyed', () => {
          if (capsule === view) {
            capsule = undefined;
            if (!win.isDestroyed()) win.contentView.removeChildView(view);
          }
        });
        view.setVisible(false);
        view.setBackgroundColor('#00000000');
        capsule = view;
        capsuleHeight = 0;
        view.setBounds({ x: 0, y: 0, width: Math.min(604, win.getContentBounds().width), height: 80 });
        win.contentView.addChildView(view);
        return child;
      },
    };
  });
  const previews = new Map<string, Preview>();
  let foreground: string | undefined;
  function disposeViews() {
    closeCapsule();
    for (const view of previews.values()) view.hide();
    previews.clear();
    foreground = undefined;
  }
  win.on('close', () => {
    if (stopping) disposeViews();
  });
  wc.on('did-start-navigation', ({ isSameDocument, isMainFrame }) => {
    if (isMainFrame && !isSameDocument) disposeViews();
  });
  wc.on('will-navigate', (event) => event.preventDefault());
  wc.session.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  wc.on('will-redirect', (event) => event.preventDefault());
  wc.on('will-prevent-unload', (event) => event.preventDefault());
  wc.session.webRequest.onBeforeRequest((d, cb) => {
    if (d.url === 'about:srcdoc' && d.resourceType === 'subFrame') return cb({});
    if (d.url === 'about:blank' && d.resourceType === 'mainFrame' && switching) return cb({});
    const url = new URL(d.url);
    cb({
      cancel:
        !['http:', 'https:'].includes(url.protocol) ||
        url.origin !== active.origin ||
        !!url.username ||
        !!url.password,
    });
  });
  wc.session.webRequest.onBeforeSendHeaders((d, cb) => {
    if (new URL(d.url).origin !== active.origin || d.webContentsId !== wc.id) return cb({ cancel: true });
    for (const key of Object.keys(d.requestHeaders))
      if (/^(authorization|cookie)$/i.test(key)) delete d.requestHeaders[key];
    if (active.authHeader) d.requestHeaders.Authorization = active.authHeader;
    cb({ requestHeaders: d.requestHeaders });
  });
  const focus = () => {
    if (stopping || win.isDestroyed()) return;
    win.show();
    win.focus();
  };
  app.on('activate', focus);
  app.on('second-instance', focus);
  win.on('closed', () => {
    app.off('activate', focus);
    app.off('second-instance', focus);
  });
  win.on('close', (ev) => {
    if (!stopping) {
      ev.preventDefault();
      if (prefs.closeMode === 'quit') app.quit();
      else win.hide();
    }
  });
  const notify = ({ title, body, graphId }: Notice) => {
    if (!Notification.isSupported() || !/^[-\da-f]{36}$/.test(graphId)) return;
    const source = observer.signal;
    const n = new Notification({ title: title.slice(0, 64), body: body.slice(0, 160) });
    n.on('click', () => {
      if (source.aborted || stopping || win.isDestroyed() || wc.isDestroyed()) return;
      focus();
      void wc.executeJavaScript('location.hash=' + JSON.stringify(graphId));
    });
    n.show();
  };
  const request = async (path: string) => (await fetch(origin + '/api/' + path, { headers })).json();
  async function checked(path: string) {
    const spaces: { path: string }[] = await request('workspaces');
    if (!spaces.some((w) => w.path === path) || realpathSync(path) !== path)
      throw Error(tr('workspaceNotRegistered'));
    return path;
  }
  async function switchHost(id: string) {
    if (switching) throw Error('正在切换主机');
    switching = true;
    try {
      if (id !== home.id) {
        const status = await store.testRemoteHost(id);
        if (!status.ok) throw Error(status.error);
      }
      const next = id === home.id ? home : store.target(id);
      disposeViews();
      observer.abort();
      // Destroy the outgoing document before changing the request authority.
      try {
        await win.loadURL('about:blank');
        await wc.session.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] });
        active = next;
        watchHost();
        await win.loadURL(active.origin + '/');
      } catch {
        observer.abort();
        active = home;
        watchHost();
        await win.loadURL(home.origin + '/');
        void dialog.showMessageBox(win, { message: '主机页面加载失败，已返回本机。' });
      }
    } finally {
      switching = false;
    }
  }
  let updateInFlight: Promise<AppUpdateInstallResult> | undefined;
  const handlers = {
    'app-update-check': () => checkLatestRelease({ currentVersion: appVersion }),
    'app-update-install': async (version: unknown): Promise<AppUpdateInstallResult> => {
      if (typeof version !== 'string' || !version.trim()) throw Error('版本号无效');
      if (updateInFlight) return updateInFlight;
      updateInFlight = (async (): Promise<AppUpdateInstallResult> => {
        const downloaded = await downloadVerifiedUpdate({ version });
        if (process.platform === 'win32') {
          const child = spawn(downloaded.file, [], { detached: true, stdio: 'ignore' });
          child.unref();
          return {
            ok: true,
            version: downloaded.version,
            path: downloaded.file,
            sha256: downloaded.sha256,
            action: 'installer',
          };
        }
        if (process.platform === 'darwin') {
          const err = await shell.openPath(downloaded.file);
          if (err) throw Error(err);
          return {
            ok: true,
            version: downloaded.version,
            path: downloaded.file,
            sha256: downloaded.sha256,
            action: 'dmg',
          };
        }
        await shell.openExternal(releasePageUrl(downloaded.version));
        return { ok: true, version: downloaded.version, action: 'release' };
      })();
      try {
        return await updateInFlight;
      } finally {
        updateInFlight = undefined;
      }
    },
    'app-update-open': async (version?: unknown) => {
      const target = releasePageUrl(typeof version === 'string' && version.trim() ? version : undefined);
      await shell.openExternal(target);
    },
    hosts: () => ({ activeHostId: active.id, localAvailable: !thin, hosts: store.listHosts() }),
    'host-add': store.pairRemoteHost,
    'host-test': store.testRemoteHost,
    'host-switch': switchHost,
    'host-remove': (id: string) => {
      if (active.id === id || switching) throw Error('请先切换主机');
      store.removeHost(id);
    },
    'verify-browser': browserVerifier(root, config),
    config: (update?: Preferences) => {
      if (update !== undefined) {
        if (active.kind !== 'local') throw Error('仅本机可用');
        const next = checkPrefs(update);
        writeFileSync(prefsFile + '.tmp', JSON.stringify(next), { mode: 0o600 });
        renameSync(prefsFile + '.tmp', prefsFile);
        prefs = next;
        setLanguage(next.language);
        nativeTheme.themeSource = next.theme;
        win.setBackgroundColor(background());
        refreshMenu();
      }
      return {
        port: Number(new URL(active.origin).port),
        pid: active.kind === 'local' ? config.pid : 0,
        token: '',
        ...prefs,
        favorites: active.kind === 'local' ? prefs.favorites : undefined,
        appVersion,
        trayText,
        inset: inset(),
        hostMode: active.kind,
        activeHost: {
          id: active.id,
          name: active.name,
          baseUrl: active.kind === 'remote' ? active.origin : undefined,
        },
      };
    },
    pick: async () =>
      (
        await dialog.showOpenDialog(win, {
          properties:
            process.platform === 'darwin' ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
        })
      ).filePaths[0],
    'pick-skill': async () => {
      let properties: Electron.OpenDialogOptions['properties'] = [
        'openDirectory',
        'openFile',
        'noResolveAliases',
      ];
      // Windows and Linux cannot select both files and folders in one native dialog.
      if (process.platform !== 'darwin') {
        const { response } = await dialog.showMessageBox(win, {
          message: tr('skillPicker'),
          buttons: [tr('skillFolder'), tr('skillFile'), tr('cancel')],
          cancelId: 2,
        });
        if (response === 2) return;
        properties = [response === 0 ? 'openDirectory' : 'openFile'];
      }
      const result = await dialog.showOpenDialog(win, {
        title: tr('skillPicker'),
        properties,
        filters: [{ name: 'SKILL.md', extensions: ['md'] }],
      });
      return result.canceled ? undefined : result.filePaths[0];
    },
    'skill-editor': async (value: unknown) => {
      const key = z
        .string()
        .regex(/^personal:[a-z0-9][a-z0-9-]{0,63}$/)
        .safeParse(value);
      if (!key.success) throw Error(tr('skillReadOnly'));
      const base = join(root, 'skills');
      const file = join(base, key.data.slice('personal:'.length), 'SKILL.md');
      // Require a readable, credential-filtered catalog entry. No renderer-supplied file path.
      const result = await fetch(origin + '/api/skills/global/' + key.data, { headers });
      await result.body?.cancel();
      if (
        !result.ok ||
        !localContextPathPolicy.inside(base, file) ||
        realpathSync(file) !== file ||
        !lstatSync(file).isFile()
      )
        throw Error(tr('editorFileRejected'));
      await openEditor(file, undefined, process.platform, prefs.editor);
    },
    finder: async (p: string) => shell.showItemInFolder(await checked(p)),
    editor: async (p: unknown) => {
      if (typeof p === 'string')
        return openEditor(await checked(p), undefined, process.platform, prefs.editor);
      const { space, path, treeId } = z
        .object({
          space: z.string().uuid(),
          treeId: z.string().uuid().optional(),
          path: z.string().min(1).max(4096),
        })
        .strict()
        .parse(p);
      const spaces: { id: string; path: string }[] = await request('workspaces');
      const workspace = spaces.find((w) => w.id === space);
      if (!workspace) throw Error(tr('workspaceNotRegistered'));
      // Delegate ownership, traversal, link and credential checks to the same Bridge file reader.
      const params = new URLSearchParams({ path });
      if (treeId) params.set('treeId', treeId);
      const response = await fetch(`${origin}/api/workspaces/${space}/file?${params}`, { headers });
      await response.body?.cancel();
      const dir = treeId ? join(root, 'trees', treeId) : workspace.path;
      const absolute = join(dir, path);
      if (!response.ok || !absolute.startsWith(dir + '/') || realpathSync(absolute) !== absolute)
        throw Error(tr('editorFileRejected'));
      await openEditor(absolute, undefined, process.platform, prefs.editor);
    },
    terminal: async (p: string) => {
      const cwd = p === '' ? app.getPath('home') : await checked(p);
      if (process.platform === 'darwin') await promisify(execFile)('open', ['-a', 'Terminal', cwd]);
      else if (process.platform === 'win32')
        await promisify(execFile)('cmd.exe', ['/c', 'start', '', '/D', cwd, 'cmd.exe']);
      else await promisify(execFile)('x-terminal-emulator', [], { cwd });
    },
    preview: (
      url: string,
      bounds: Electron.Rectangle,
      size: Viewport,
      action?: Parameters<Preview['show']>[3],
      id?: string,
    ) => {
      const tab = id === undefined ? 'default' : z.string().uuid().parse(id);
      if (action && foreground !== tab) throw Error(tr('previewFailedToLoad'));
      if (foreground && foreground !== tab) previews.get(foreground)?.suspend();
      foreground = tab;
      if (!previews.has(tab))
        previews.set(
          tab,
          new Preview(
            win,
            config,
            (url, title) => {
              if (!wc.isDestroyed()) wc.send('preview-location', { tab, url, title });
            },
            (terminal) => {
              if (foreground !== tab) return;
              wc.focus();
              wc.send(terminal ? 'preview-terminal' : 'preview-toggle');
            },
            () => {
              if (foreground !== tab || !capsule) return false;
              wc.focus();
              wc.send('exit-focus-view');
              return true;
            },
          ),
        );
      return previews.get(tab)!.show(url, bounds, size, action);
    },
    hide: (mode?: unknown, tab = 'default') => {
      if (foreground === tab) foreground = undefined;
      const view = previews.get(tab);
      if (mode === 'suspend') view?.suspend();
      else {
        view?.hide();
        previews.delete(tab);
      }
    },
    notice: notify,
  };
  for (const [key, fn] of Object.entries(handlers))
    ipcMain.handle(key, (event, ...args) => {
      if (
        event.sender !== wc ||
        event.senderFrame !== wc.mainFrame ||
        event.senderFrame.origin !== active.origin ||
        new URL(wc.getURL()).origin !== active.origin
      )
        throw Error(tr('invalidIPCOrigin'));
      if (
        active.kind !== 'local' &&
        !['config', 'hosts', 'host-switch', 'host-test', 'app-update-check', 'app-update-install', 'app-update-open'].includes(key) &&
        !(active.kind === 'picker' && ['host-add', 'host-remove'].includes(key))
      )
        throw Error('仅本机可用');
      if (active.kind === 'remote' && key === 'host-test' && args[0] !== active.id)
        throw Error('请返回本机管理连接');
      return Reflect.apply(fn, null, args);
    });
  const icon = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  );
  tray = new Tray(icon);
  let trayText = '',
    counts: [number, number] = [0, 0];
  function refreshMenu() {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: tr('showSpecPilot'), click: focus },
        { label: tr('quit'), click: () => app.quit() },
      ]),
    );
    badge(...counts);
  }
  tray.on('click', focus);
  const badge = (active: number, pending: number) => {
    counts = [active, pending];
    trayText = tr('runningLabel') + active + tr('pending') + pending;
    tray.setToolTip(trayText);
    if (process.platform === 'darwin') tray.setTitle('SP ' + active + ' / ' + pending);
    app.dock?.setBadge(pending ? String(pending) : '');
  };
  refreshMenu();
  function watchHost() {
    observer = new AbortController();
    const { signal } = observer;
    const current = active;
    badge(0, 0);
    if (current.kind === 'picker') return;
    const get = (path: string) =>
      fetch(current.origin + '/api/' + path, {
        headers: { Authorization: current.authHeader },
        signal,
        redirect: 'error',
      });
    void observe({
      state: async () => {
        const response = await get('state');
        if (!response.ok) {
          await response.body?.cancel();
          throw Error('主机离线');
        }
        return response.json();
      },
      connect: (after) => get('events?after=' + after),
      stopped: () => stopping || signal.aborted,
      offline: () => {
        if (!signal.aborted) tray.setToolTip(tr('notificationsDisconnectedReconnecting'));
      },
      visual: (node, space, path) => {
        if (signal.aborted || current.kind !== 'local') return;
        void (async () => {
          if (!/^[a-f0-9-]{36}$/.test(node)) return;
          const dir = join(root, 'visual', node);
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          const url =
            origin +
            '/api/projects/' +
            space +
            '/conversation/runs/' +
            node +
            '/files/' +
            path.split('/').map(encodeURIComponent).join('/');
          for (const width of [1440, 390] as const) {
            const height = width === 1440 ? 900 : 844;
            const hidden = new BaseWindow({
              show: false,
              useContentSize: true,
              width,
              height,
              enableLargerThanScreen: true,
            });
            const capture = new Preview(hidden, config);
            try {
              await capture.show(url, { x: 0, y: 0, width, height }, width);
              const view = hidden.contentView.children[0] as Electron.WebContentsView;
              const wc = view.webContents;
              const metrics = await wc.executeJavaScript(
                'new Promise(resolve=>setTimeout(()=>resolve([innerWidth,innerHeight,document.documentElement.scrollWidth,!!document.body?.childElementCount||!!document.body?.innerText.trim()]),200))',
              );
              const shot = await wc.capturePage(undefined, { stayHidden: true });
              if (shot.isEmpty()) throw Error(tr('emptyCapture'));
              writeFileSync(join(dir, width + '.png'), shot.toPNG());
              writeFileSync(join(dir, width + '.json'), JSON.stringify(metrics));
              if (metrics[0] !== width || metrics[1] !== height || metrics[2] > width || !metrics[3])
                notify({
                  graphId: '',
                  title: tr('visualCheck'),
                  body: width + tr('viewportOverflowOrUnexpectedContent'),
                });
            } finally {
              capture.hide();
              hidden.destroy();
            }
          }
        })().catch(() =>
          notify({ graphId: '', title: tr('visualCheckFailed'), body: tr('checkThePreviewAndScreenshots') }),
        );
      },
      badge: (running, pending) => {
        if (!signal.aborted) badge(running, pending);
      },
      notify: (notice) => {
        if (!signal.aborted) notify(notice);
      },
    });
  }
  watchHost();
  local?.onOpen((path) => {
    if (stopping || active.kind !== 'local' || switching) return;
    focus();
    wc.send('workspace-open', path);
  });
  await win.loadURL(origin + '/');
  if (!thin && !stopping) removePointer = publish(root, config);
  win.show();
  // Silent background check once after startup (never blocks launch or alerts on offline).
  if (!process.env.SPECPILOT_NO_AUTO_UPDATE && !process.env.CI) {
    setTimeout(() => {
      if (stopping || win.isDestroyed()) return;
      void checkLatestRelease({ currentVersion: appVersion })
        .then((info) => {
          if (info.updateAvailable && !stopping && !win.isDestroyed())
            wc.send('app-update-available', info);
        })
        .catch(() => {});
    }, 4000).unref();
  }
}

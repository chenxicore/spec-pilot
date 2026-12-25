import { interactionSafe } from '../../../src/server/process/workspace-interaction.mjs';
import { inspect, cancelPick } from './preview-inspector';
import { WebContentsView, type BaseWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import {
  target,
  hasCredentials,
  browserRequestAllowed,
  localHmrSocket,
  signedRequestAllowed,
  evidenceRequestAllowed,
  layout,
  type Config,
  type Bounds,
  type Viewport,
  type PreviewAction,
} from './index';
export class Preview {
  private view?: WebContentsView;
  private current = '';
  private emulation?: Parameters<Electron.WebContents['enableDeviceEmulation']>[0];
  private version = 0;
  constructor(
    private win: BaseWindow,
    private config: Config,
    private location?: (url: string, title: string) => void,
    private toggle?: (terminal: boolean) => void,
    private exitFocus?: () => boolean,
    private audit?: (wc: Electron.WebContents) => void,
  ) {}
  suspend() {
    // Invalidate pending signature requests so a late load cannot cover settings.
    this.version++;
    if (!this.view) return;
    this.view.setVisible(false);
    void cancelPick(this.view.webContents).catch(() => {});
  }
  hide() {
    this.version++;
    if (this.view) {
      this.win.contentView.removeChildView(this.view);
      this.view.webContents.close();
      this.view = undefined;
      this.current = '';
      this.emulation = undefined;
    }
  }
  private applyViewport(view: WebContentsView) {
    if (this.emulation) view.webContents.enableDeviceEmulation(this.emulation);
    else view.webContents.disableDeviceEmulation();
  }
  async show(value: string, b: Bounds, viewport: Viewport, action?: PreviewAction) {
    const { bounds, size, scale } = layout(b, viewport);
    const { width, height } = this.win.getContentBounds();
    if (bounds.x + bounds.width > width + 1 || bounds.y + bounds.height > height + 1)
      throw Error('预览区域越界');
    if (action === 'navigate') {
      const next = target(value, this.config.port, false);
      const wc = this.view?.webContents;
      if (!wc || !browserRequestAllowed(this.current, this.config.port)) throw Error('Not a browser tab');
      await wc.loadURL(next.href);
      return;
    }
    if (action) {
      if (value !== this.current || !this.view) throw Error('预览已切换');
      const wc = this.view.webContents;
      if (action === 'reload') {
        wc.reload();
        return;
      }
      if (action === 'back' || action === 'forward') {
        const h = wc.navigationHistory;
        if (action === 'back' && h.canGoBack()) h.goBack();
        if (action === 'forward' && h.canGoForward()) h.goForward();
        return;
      }
      if (action === 'cancel') {
        await cancelPick(wc);
        return;
      }
      if (action !== 'pick') throw Error('无效操作');
      const version = this.version;
      const result = await inspect(this.view, this.emulation?.scale ?? 1, this.config.token);
      if (version === this.version) return result;
      return;
    }
    const { port, token } = this.config;
    let url = target(value, port);
    if (this.current !== value) this.hide();
    const version = ++this.version;
    let loadFailed = false;
    if (!this.view) {
      const signed = Number(url.port) === port;
      if (signed) {
        const response = await fetch(url, {
          redirect: 'manual',
          headers: {
            Authorization: 'Bearer ' + token,
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Site': 'none',
          },
        });
        if (response.status !== 307) throw Error('预览签名失败');
        url = new URL(response.headers.get('location')!);
        if (
          url.protocol !== 'http:' ||
          hasCredentials(url) ||
          !/^[0-9a-f]{40}\.preview\.localhost$/.test(url.hostname) ||
          Number(url.port) !== port
        )
          throw Error('预览源无效');
      }
      if (version !== this.version) return;
      const view = (this.view = new WebContentsView({
        webPreferences: {
          partition: 'preview-' + randomUUID(),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          devTools: false,
        },
      }));
      this.current = value;
      const wc = view.webContents,
        s = wc.session;
      s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
      s.setPermissionCheckHandler(() => false);
      s.on('will-download', (e) => e.preventDefault());
      if (signed) {
        const permit = (d: { url: string; method: string }) =>
          signedRequestAllowed(d.url, url.origin, d.method);
        s.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !permit(d) }));
        s.webRequest.onBeforeSendHeaders((d, cb) => {
          if (!permit(d)) return cb({ cancel: true });
          d.requestHeaders.Authorization = 'Bearer ' + token;
          cb({ requestHeaders: d.requestHeaders });
        });
      } else {
        // Chromium does not expose the negotiated WebSocket subprotocol here.
        // Only the local document that just loaded Vite's client may use its HMR nonce.
        let viteOrigin = '';
        wc.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
          if (isMainFrame && !isSameDocument) viteOrigin = '';
        });
        s.webRequest.onCompleted((d) => {
          if (d.resourceType !== 'script' || d.statusCode !== 200 || wc.isDestroyed()) return;
          const client = new URL(d.url);
          if (client.pathname.endsWith('/@vite/client') && wc.getURL().startsWith(client.origin + '/'))
            viteOrigin = client.origin;
        });
        s.webRequest.onBeforeRequest((d, cb) =>
          cb({
            cancel:
              !browserRequestAllowed(d.url, port, d.resourceType !== 'mainFrame') &&
              !(d.resourceType === 'webSocket' && viteOrigin && localHmrSocket(d.url, viteOrigin, port)),
          }),
        );
        // Respect the site's own CSP and Chromium CORS. Do not let an alternate
        // transport endpoint silently change the port after URL validation.
        s.webRequest.onHeadersReceived((d, cb) => {
          const headers = d.responseHeaders ?? {};
          for (const key of Object.keys(headers))
            if (/^(?:report-to|reporting-endpoints|nel|alt-svc)$/i.test(key)) delete headers[key];
          cb({ responseHeaders: headers });
        });
        const changed = () => {
          if (this.view !== view || wc.isDestroyed()) return;
          const href = wc.getURL();
          if (!browserRequestAllowed(href, port)) return;
          const title = wc.getTitle().trim();
          this.location?.(href, interactionSafe(title, [token], 2048) ? title.slice(0, 180) : '');
        };
        wc.on('did-navigate', changed);
        wc.on('did-navigate-in-page', changed);
        wc.on('did-finish-load', changed);
        wc.on('page-title-updated', changed);
      }
      if (this.audit) {
        this.audit(wc);
        // Replace the general browser allowlist with an exact-origin GET-only policy.
        s.webRequest.onBeforeRequest((d, cb) => {
          const permit = signed
            ? signedRequestAllowed(d.url, url.origin, d.method)
            : evidenceRequestAllowed(d.url, url.origin, port, d.method);
          cb({ cancel: !permit });
        });
      }
      wc.on('before-input-event', (e, input) => {
        if (input.type === 'keyDown' && input.key === 'Escape' && !input.isAutoRepeat && this.exitFocus?.()) {
          e.preventDefault();
          return;
        }
        if (
          input.type === 'keyDown' &&
          (input.meta || input.control) &&
          (input.key === '\\' || input.key.toLowerCase() === 'j') &&
          !input.isAutoRepeat
        ) {
          e.preventDefault();
          this.toggle?.(input.key.toLowerCase() === 'j');
        }
      });
      // Chromium may replace the render frame and clear emulation on reload or navigation.
      wc.on('did-finish-load', () => {
        if (this.view === view) this.applyViewport(view);
      });
      wc.setWindowOpenHandler(({ url: next }) => {
        if (!this.audit && !signed && view.getVisible() && browserRequestAllowed(next, port)) {
          // Never create an unguarded BrowserWindow. Use this partition and history.
          setImmediate(() => {
            if (this.view === view && view.getVisible() && !wc.isDestroyed())
              void wc.loadURL(next).catch(() => {});
          });
        }
        return { action: 'deny' };
      });
      wc.on('will-frame-navigate', (e) => {
        if (this.audit || signed || !browserRequestAllowed(e.url, port, !e.isMainFrame)) e.preventDefault();
      });
      wc.on('will-redirect', (e) => {
        if (this.audit || signed || !browserRequestAllowed(e.url, port, !e.isMainFrame)) e.preventDefault();
      });
      // Do not flash a pending view above another tab before loadURL settles.
      view.setVisible(false);
      this.win.contentView.addChildView(view, 0);
      view.setBounds(bounds);
      try {
        await wc.loadURL(url.href);
      } catch (error) {
        if (version !== this.version) return;
        if (signed) {
          this.hide();
          throw error;
        }
        // Keep the isolated browser usable for retry/back or a different address.
        loadFailed = true;
      }
    }
    if (version !== this.version) return;
    this.view.setBounds(bounds);
    this.emulation =
      viewport === 'auto'
        ? undefined
        : {
            screenPosition: 'desktop',
            screenSize: size,
            viewSize: size,
            viewPosition: { x: 0, y: 0 },
            deviceScaleFactor: 0,
            scale,
          };
    this.applyViewport(this.view);
    this.view.setVisible(true);
    if (loadFailed) throw Error('Browser load failed');
  }
}

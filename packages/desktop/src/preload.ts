import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Desktop } from './index';
let local = false;
const api: Desktop = {
  checkAppUpdate: () => ipcRenderer.invoke('app-update-check'),
  installAppUpdate: (version) => ipcRenderer.invoke('app-update-install', version),
  openReleasePage: (version) => ipcRenderer.invoke('app-update-open', version),
  listHosts: () => ipcRenderer.invoke('hosts'),
  addHost: (input) => ipcRenderer.invoke('host-add', input),
  testHost: (id) => ipcRenderer.invoke('host-test', id),
  switchHost: (id) => ipcRenderer.invoke('host-switch', id),
  removeHost: (id) => ipcRenderer.invoke('host-remove', id),
  verifyBrowser: (ref) => ipcRenderer.invoke('verify-browser', ref),
  getBridgeConfig: async (update) => {
    const config = await ipcRenderer.invoke('config', update);
    local = config.hostMode === 'local';
    return config;
  },
  pickSkillSource: () => ipcRenderer.invoke('pick-skill'),
  openSkillInEditor: (key) => ipcRenderer.invoke('skill-editor', key),
  pickWorkspaceDirectory: () => ipcRenderer.invoke('pick'),
  openInFinder: (path) => ipcRenderer.invoke('finder', path),
  openInEditor: (path) => ipcRenderer.invoke('editor', path),
  openInTerminal: (path) => ipcRenderer.invoke('terminal', path),
  setPreviewTarget: (url, bounds, viewport, action, tab) =>
    ipcRenderer.invoke('preview', url, bounds, viewport, action, tab),
  hidePreview: (mode, tab) => ipcRenderer.invoke('hide', mode, tab),
  showNotification: (payload) => ipcRenderer.invoke('notice', payload),
};
contextBridge.exposeInMainWorld('desktop', api);
ipcRenderer.on('preview-terminal', () => window.dispatchEvent(new CustomEvent('preview-terminal')));
ipcRenderer.on('preview-location', (_, detail: { tab: string; url: string; title: string }) =>
  window.dispatchEvent(new CustomEvent('preview-location', { detail })),
);
ipcRenderer.on('preview-toggle', () => window.dispatchEvent(new CustomEvent('preview-toggle')));
window.addEventListener(
  'drop',
  (e) => {
    const items = [...(e.dataTransfer?.items ?? [])];
    const folder = items.find((i) => i.webkitGetAsEntry()?.isDirectory)?.getAsFile();
    if (!folder) return;
    e.preventDefault();
    if (!local) return;
    const path = webUtils.getPathForFile(folder);
    if (path) window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path }));
  },
  true,
);

ipcRenderer.on('workspace-open', (_event, path) => {
  if (typeof path === 'string') window.dispatchEvent(new CustomEvent('workspace-drop', { detail: path }));
});

// Geometry only. No text, attachments or credentials cross this channel.
window.addEventListener('capsule-size', (event) => {
  const height = (event as CustomEvent<unknown>).detail;
  if (typeof height === 'number' && Number.isInteger(height)) ipcRenderer.send('capsule-size', height);
});
ipcRenderer.on('exit-focus-view', () => window.dispatchEvent(new Event('exit-focus-view')));
ipcRenderer.on('window-inset', (_event, inset: unknown) => {
  if (typeof inset === 'number' && Number.isFinite(inset) && inset >= 0 && inset <= 120)
    document.documentElement.style.setProperty('--inset', inset + 'px');
});
ipcRenderer.on('app-update-available', (_event, info: unknown) => {
  if (info && typeof info === 'object')
    window.dispatchEvent(new CustomEvent('app-update-available', { detail: info }));
});

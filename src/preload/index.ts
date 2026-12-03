import { contextBridge, ipcRenderer, webUtils } from 'electron';

const api = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch: Record<string, unknown>) => ipcRenderer.invoke('settings:set', patch),
  },
  account: () => ipcRenderer.invoke('account:get'),
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    create: (name: string) => ipcRenderer.invoke('projects:create', name),
    get: (slug: string) => ipcRenderer.invoke('projects:get', slug),
    rename: (slug: string, name: string) => ipcRenderer.invoke('projects:rename', slug, name),
    newSession: (slug: string) => ipcRenderer.invoke('projects:newSession', slug),
    reveal: (slug: string) => ipcRenderer.invoke('projects:reveal', slug),
    openFolder: () => ipcRenderer.invoke('projects:openFolder'),
    unlink: (slug: string) => ipcRenderer.invoke('projects:unlink', slug),
  },
  agent: {
    send: (slug: string, text: string, attachments: string[]) => ipcRenderer.invoke('agent:send', slug, text, attachments),
    stop: (slug: string) => ipcRenderer.invoke('agent:stop', slug),
    permission: (slug: string, requestId: string, ok: boolean) => ipcRenderer.invoke('agent:permission', slug, requestId, ok),
    onEvent: (cb: (e: unknown) => void) => {
      const l = (_e: unknown, p: unknown) => cb(p);
      ipcRenderer.on('agent:event', l);
      return () => { ipcRenderer.removeListener('agent:event', l); };
    },
  },
  files: {
    pick: () => ipcRenderer.invoke('files:pick'),
    reveal: (path: string) => ipcRenderer.invoke('files:reveal', path),
    list: (slug: string, sub?: string) => ipcRenderer.invoke('files:list', slug, sub),
    open: (path: string) => ipcRenderer.invoke('files:open', path),
    pathOf: (f: File) => webUtils.getPathForFile(f),
  },
  openUrl: (url: string) => ipcRenderer.invoke('url:open', url),
};

contextBridge.exposeInMainWorld('desk', api);
export type DeskApi = typeof api;

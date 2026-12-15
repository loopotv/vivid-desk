import { contextBridge, ipcRenderer, webUtils } from 'electron';

const api = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch: Record<string, unknown>, slug?: string) => ipcRenderer.invoke('settings:set', patch, slug),
    checkKey: (kind: 'vivid' | 'anthropic', key: string) => ipcRenderer.invoke('settings:checkKey', kind, key) as Promise<{ ok: boolean; invalid?: boolean; info?: string; error?: string }>,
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
    hasLayout: (slug: string) => ipcRenderer.invoke('projects:hasLayout', slug) as Promise<boolean>,
    applyLayout: (slug: string) => ipcRenderer.invoke('projects:applyLayout', slug) as Promise<string[]>,
    discardIfEmpty: (slug: string) => ipcRenderer.invoke('projects:discardIfEmpty', slug) as Promise<boolean>,
    prune: (keep?: string) => ipcRenderer.invoke('projects:prune', keep) as Promise<number>,
  },
  agent: {
    send: (slug: string, text: string, attachments: string[]) => ipcRenderer.invoke('agent:send', slug, text, attachments),
    stop: (slug: string) => ipcRenderer.invoke('agent:stop', slug),
    permission: (slug: string, requestId: string, ok: boolean, scope?: 'once' | 'turn') => ipcRenderer.invoke('agent:permission', slug, requestId, ok, scope),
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
    promote: (slug: string, path: string) => ipcRenderer.invoke('files:promote', slug, path) as Promise<string>,
    trash: (slug: string, path: string) => ipcRenderer.invoke('files:trash', slug, path),
    move: (slug: string, from: string, toDir: string) => ipcRenderer.invoke('files:move', slug, from, toDir) as Promise<string>,
    watch: (slug: string | null) => ipcRenderer.invoke('files:watch', slug),
    onChanged: (cb: (slug: string) => void) => {
      const l = (_e: unknown, slug: string) => cb(slug);
      ipcRenderer.on('files:changed', l);
      return () => { ipcRenderer.removeListener('files:changed', l); };
    },
    /** The path of a file the user dropped; main may read it from now on (a File made in script has no path). */
    pathOf: (f: File) => { const p = webUtils.getPathForFile(f); if (p) ipcRenderer.sendSync('files:grant', p); return p; },
    clipPaths: () => ipcRenderer.sendSync('files:clipPaths') as string[],
    attachBytes: (slug: string | null, name: string, bytes: Uint8Array) => ipcRenderer.invoke('files:attachBytes', slug, name, bytes) as Promise<string>,
    images: (slug: string) => ipcRenderer.invoke('files:images', slug) as Promise<Array<{ path: string; name: string; rel: string; mtime: number; size: number }>>,
    save: (slug: string, sub: 'grafiche' | 'segni', name: string, bytes: Uint8Array) => ipcRenderer.invoke('files:save', slug, sub, name, bytes) as Promise<string>,
    share: (src: { path?: string; url?: string }) => ipcRenderer.invoke('files:share', src) as Promise<'menu' | 'copied' | 'shown'>,
    copy: (src: { path?: string; url?: string }) => ipcRenderer.invoke('files:copy', src) as Promise<boolean>,
  },
  results: {
    retry: (slug: string, key: string) => ipcRenderer.invoke('results:retry', slug, key),
  },
  media: {
    bytes: (src: { path?: string; url?: string }) => ipcRenderer.invoke('media:bytes', src) as Promise<{ bytes: Uint8Array; type: string }>,
  },
  /** Only for the hidden render window (render.html). */
  render: {
    progress: (pct: number) => ipcRenderer.send('render:progress', pct),
    save: (bytes: Uint8Array) => ipcRenderer.invoke('render:save', bytes) as Promise<void>,
    /** A HyperFrames graphic being encoded: frame i as BGRA (premultiplied), then the MP4 bytes. */
    graphicFrame: (i: number) => ipcRenderer.invoke('graphic:frame', i) as Promise<Uint8Array>,
    graphicSave: (bytes: Uint8Array) => ipcRenderer.invoke('graphic:save', bytes) as Promise<void>,
  },
  openUrl: (url: string) => ipcRenderer.invoke('url:open', url),
  copyText: (text: string): Promise<boolean> => ipcRenderer.invoke('text:copy', text),
  /** Set after the window was reopened because its renderer died. */
  notice: () => ipcRenderer.invoke('desk:notice') as Promise<string | null>,
  platform: process.platform as string,
  /** True in a sandboxed renderer (0.7.0): the smoke test checks it. */
  sandboxed: !!(process as unknown as { sandboxed?: boolean }).sandboxed,
  sep: process.platform === 'win32' ? '\\' : '/',
};

contextBridge.exposeInMainWorld('desk', api);
export type DeskApi = typeof api;

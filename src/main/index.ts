import { app, BrowserWindow, dialog, ipcMain, nativeImage, net, Notification, protocol, shell } from 'electron';
import { statSync, watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerPermission, approvePendingSpend, isBusy, pendingPermissions, send, stop, type AgentEvent } from './agent';
import { createProject, listProjects, openFolder, projectDir, readProject, saveProject, unlinkFolder, type Project } from './projects';
import { getSettings, getVividKey, listModels, setSettings, type SettingsPatch } from './settings';
import { isInside, listDir } from './local-tools';
import { applyLayout, hasLayout, moveInto, promote } from './layout';

const here = fileURLToPath(new URL('.', import.meta.url));
let win: BrowserWindow | null = null;

/** Projects held in memory while open, so a running turn and the UI share one copy. */
const open = new Map<string, Project>();
function getProject(slug: string): Project {
  let p = open.get(slug);
  if (!p) { p = readProject(slug) ?? undefined; if (!p) throw new Error(`Progetto ${slug} non trovato`); open.set(slug, p); }
  return p;
}

const emit = (e: AgentEvent) => {
  win?.webContents.send('agent:event', e);
  if (e.type === 'permission') notifyApproval(e.slug, e.reason, e.tool);
};

/**
 * A turn waiting for "Procedi" waits forever: when the window is in the background
 * the user has to know. Clicking the notification brings the window up on that project.
 */
function notifyApproval(slug: string, reason: string, tool: string) {
  if (!win || (win.isFocused() && !win.isMinimized())) return;
  if (process.platform === 'darwin') app.dock?.bounce('critical');
  else win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const name = open.get(slug)?.name ?? slug;
  const n = new Notification({ title: `${name}: serve la tua conferma`, body: `${reason}: ${tool.replace(/^vivid_/, '')}. Il lavoro è fermo finché non rispondi.` });
  n.on('click', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    win.webContents.send('agent:event', { type: 'open', slug });
  });
  n.show();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 640,
    backgroundColor: '#050706',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } } : { autoHideMenuBar: true }),
    webPreferences: { preload: join(here, '../preload/index.cjs'), sandbox: false, contextIsolation: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(here, '../renderer/index.html'));
  win.on('closed', () => { win = null; });
}

ipcMain.handle('settings:get', async () => ({ ...getSettings(), models: await listModels() }));
ipcMain.handle('settings:set', async (_e, patch: SettingsPatch) => {
  const s = setSettings(patch);
  if (patch.confirmSpend === false) approvePendingSpend();
  return { ...s, models: await listModels() };
});
ipcMain.handle('account:get', async () => {
  const key = getVividKey();
  if (!key) return null;
  try {
    const r = await fetch(`${getSettings().apiUrl}/api/me`, { headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return { error: `HTTP ${r.status}` };
    const j = (await r.json()) as { data?: { name?: string; email?: string; plan?: string; credits?: number } };
    return { name: j.data?.name, email: j.data?.email, plan: j.data?.plan, credits: j.data?.credits };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle('projects:list', () => listProjects().map((p) => ({ ...p, busy: isBusy(p.slug), waiting: pendingPermissions(p.slug).length > 0 })));
ipcMain.handle('projects:create', (_e, name: string) => { const p = createProject(name); open.set(p.slug, p); return { ...p, folder: projectDir(p.slug) }; });
ipcMain.handle('projects:get', (_e, slug: string) => ({ ...getProject(slug), busy: isBusy(slug), perms: pendingPermissions(slug), folder: projectDir(slug) }));
ipcMain.handle('projects:rename', (_e, slug: string, name: string) => { const p = getProject(slug); p.name = name; saveProject(p); return p; });
ipcMain.handle('projects:newSession', (_e, slug: string) => {
  const p = getProject(slug);
  if (isBusy(slug)) throw new Error('Aspetta che finisca il turno');
  p.sessionId = undefined; p.items = []; saveProject(p);
  return p;
});
ipcMain.handle('projects:reveal', (_e, slug: string) => shell.openPath(projectDir(slug)));
ipcMain.handle('projects:openFolder', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Apri' });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = openFolder(r.filePaths[0]);
  open.set(p.slug, p);
  return p;
});
ipcMain.handle('projects:unlink', (_e, slug: string) => { if (isBusy(slug)) throw new Error('Aspetta che finisca il turno'); unlinkFolder(slug); open.delete(slug); });
ipcMain.handle('files:list', (_e, slug: string, sub?: string) => listDir(sub ?? projectDir(slug)));
ipcMain.handle('files:open', (_e, path: string) => shell.openPath(path));
ipcMain.handle('projects:hasLayout', (_e, slug: string) => hasLayout(projectDir(slug)));
ipcMain.handle('projects:applyLayout', (_e, slug: string) => applyLayout(projectDir(slug), getProject(slug).name));
/** "Definitivo": 05-lavorazione → 06-definitivi; returns the new path. */
ipcMain.handle('files:promote', (_e, slug: string, path: string) => { const p = getProject(slug); const to = promote(p, projectDir(slug), path); saveProject(p); return to; });
ipcMain.handle('files:move', (_e, slug: string, from: string, toDir: string) => {
  const p = getProject(slug); const to = moveInto(p, projectDir(slug), normalize(from), normalize(toDir)); saveProject(p); return to;
});
ipcMain.handle('files:trash', async (_e, slug: string, path: string) => {
  if (!isInside(projectDir(slug), path) || path === projectDir(slug)) throw new Error('Fuori dalla cartella del progetto');
  await shell.trashItem(path);
});

/** One watcher on the open project's folder: the file panel refreshes by itself. */
let watcher: { slug: string; w: FSWatcher; t?: NodeJS.Timeout } | null = null;
ipcMain.handle('files:watch', (_e, slug: string | null) => {
  if (watcher?.slug === slug) return;
  watcher?.w.close(); watcher = null;
  if (!slug) return;
  try {
    const w = watch(projectDir(slug), { recursive: true }, (_ev, name) => {
      if (!name || String(name).endsWith('.vivid-desk.json') || /(^|\/)\.|\.(tmp|part|crdownload)$/.test(String(name))) return;
      if (!watcher) return;
      clearTimeout(watcher.t);
      watcher.t = setTimeout(() => win?.webContents.send('files:changed', slug), 350);
    });
    watcher = { slug, w };
  } catch { /* folder gone */ }
});

ipcMain.handle('agent:send', (_e, slug: string, text: string, attachments: string[]) => {
  void send(getProject(slug), text, attachments, emit);
});
ipcMain.handle('agent:stop', (_e, slug: string) => stop(slug));
ipcMain.handle('agent:permission', (_e, slug: string, requestId: string, ok: boolean) => answerPermission(slug, requestId, ok));

ipcMain.handle('files:pick', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Media', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a', 'pdf', 'txt', 'json'] }] });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('files:reveal', (_e, path: string) => shell.showItemInFolder(path));
ipcMain.handle('url:open', (_e, url: string) => shell.openExternal(url));

/** Test hook: VDESK_TEST_PROMPT=<text> [VDESK_SHOT=<png>] runs one turn in a fresh project, logs events, screenshots, quits. */
async function selfTest(prompt: string) {
  const { writeFileSync } = await import('node:fs');
  await new Promise((r) => win!.webContents.once('did-finish-load', () => r(null)));
  const p = process.env.VDESK_TEST_DIR ? openFolder(process.env.VDESK_TEST_DIR) : createProject('Test automatico');
  open.set(p.slug, p);
  if (process.env.VDESK_TEST_LAYOUT) applyLayout(projectDir(p.slug), p.name);
  win!.webContents.executeJavaScript(`localStorage.setItem('lastProject', ${JSON.stringify(p.slug)}); location.reload()`);
  await new Promise((r) => setTimeout(r, 1500));
  const t0 = Date.now();
  if (prompt !== '-') await send(p, prompt, (process.env.VDESK_TEST_ATTACH ?? '').split(',').filter(Boolean), (e) => {
    emit(e);
    if (e.type === 'item') console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] item ${e.item.kind}`, JSON.stringify(e.item).slice(0, 300));
    if (e.type === 'permission') {
      const ok = (process.env.VDESK_TEST_ALLOW ?? '').split(',').includes(e.reason);
      console.log('permission', e.tool, e.reason, ok ? 'ALLOW' : 'DENY');
      answerPermission(p.slug, e.requestId, ok);
    }
  });
  if (process.env.VDESK_TEST_PROMPT2) {
    await send(p, process.env.VDESK_TEST_PROMPT2, [], (e) => {
      emit(e);
      if (e.type === 'item') console.log(`[2nd] item ${e.item.kind}`, JSON.stringify(e.item).slice(0, 300));
      if (e.type === 'permission') answerPermission(p.slug, e.requestId, (process.env.VDESK_TEST_ALLOW ?? '').split(',').includes(e.reason));
    });
  }
  await new Promise((r) => setTimeout(r, 4000));
  if (process.env.VDESK_SHOT_FILES) { await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.tabs button')][1]?.click(); setTimeout(() => document.querySelector('.fname')?.click(), 300); setTimeout(() => document.querySelectorAll('.fname')[1]?.click(), 900)`); await new Promise((r) => setTimeout(r, 1500)); }
  if (process.env.VDESK_SHOT_JS) {
    // Steps separated by ";;", 1.2 s apart (click a tab, a folder, a file…).
    for (const step of process.env.VDESK_SHOT_JS.split(';;')) { await win!.webContents.executeJavaScript(step).catch((e) => console.log('shot js', e)); await new Promise((r) => setTimeout(r, 1200)); }
    await new Promise((r) => setTimeout(r, Number(process.env.VDESK_SHOT_WAIT ?? 0)));
  }
  if (process.env.VDESK_SHOT) writeFileSync(process.env.VDESK_SHOT, (await win!.webContents.capturePage()).toPNG());
  app.quit();
}

app.setName('VIVID Desk');
// Local files of the project (file panel previews): vdesk-file:///abs/path
// vdesk-thumb://local/abs/path?s=360: QuickLook thumbnails (images and videos alike), cached by mtime.
protocol.registerSchemesAsPrivileged([
  { scheme: 'vdesk-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: 'vdesk-thumb', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
const thumbs = new Map<string, Buffer>();
/** URL path → file path: "/Users/x/a.png" on macOS, "/C:/x/a.png" → "C:/x/a.png" on Windows. */
const urlPath = (u: URL) => { const p = decodeURIComponent(u.pathname); return /^\/[A-Za-z]:/.test(p) ? normalize(p.slice(1)) : p; }; // backslashes for Windows' native APIs
void app.whenReady().then(() => {
  protocol.handle('vdesk-file', async (req) => {
    try { return await net.fetch(pathToFileURL(urlPath(new URL(req.url))).toString()); }
    catch { return new Response(null, { status: 404 }); }
  });
  protocol.handle('vdesk-thumb', async (req) => {
    const u = new URL(req.url);
    const path = urlPath(u);
    const size = Math.min(Math.max(Number(u.searchParams.get('s')) || 360, 64), 1024);
    try {
      const key = `${path}|${statSync(path).mtimeMs}|${size}`;
      let buf = thumbs.get(key);
      if (!buf) {
        // Shell thumbnail first (QuickLook / Windows Explorer, also covers video); images fall back to a plain resize.
        let img: Electron.NativeImage | null = null;
        try { img = await nativeImage.createThumbnailFromPath(path, { width: size, height: size }); } catch { /* no shell thumbnail */ }
        if (!img || img.isEmpty()) {
          // From the bytes: createFromPath comes back empty on Windows for some paths.
          const bytes = await readFile(path);
          const full = nativeImage.createFromBuffer(bytes);
          if (full.isEmpty()) {
            // Last resort for images the decoder refuses: the file itself, the <img> scales it.
            const mime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' } as Record<string, string>)[path.split('.').pop()!.toLowerCase()];
            if (!mime) throw new Error('no thumbnail');
            return new Response(new Uint8Array(bytes), { headers: { 'content-type': mime, 'cache-control': 'max-age=3600' } });
          }
          const { width, height } = full.getSize();
          img = width >= height ? full.resize({ width: Math.min(size, width) }) : full.resize({ height: Math.min(size, height) });
        }
        buf = img.toJPEG(80);
        if (thumbs.size > 800) thumbs.delete(thumbs.keys().next().value!);
        thumbs.set(key, buf);
      }
      return new Response(new Uint8Array(buf), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=3600' } });
    } catch (e) {
      return new Response(e instanceof Error ? e.message : String(e), { status: 404 });
    }
  });
  createWindow();
  if (process.env.VDESK_TEST_PROMPT) void selfTest(process.env.VDESK_TEST_PROMPT);
  else if (process.env.VDESK_SMOKE) void import('./smoke').then((m) => m.smoke(win!, process.env.VDESK_SMOKE!));
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (!win) createWindow(); });

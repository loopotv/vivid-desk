import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, Notification, protocol, session, shell, ShareMenu } from 'electron';
import { pruneBackups } from './safety';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerPermission, approvePendingSpend, isBusy, markInterrupted, pendingPermissions, retryDownload, send, stop, type AgentEvent } from './agent';
import { createProject, jobTotal, listProjects, newSession, openFolder, projectDir, readProject, saveProject, saveProjectKeepDate, unlinkFolder, type Project } from './projects';
import { checkKey, getSettings, getVividKey, listModels, setSettings, type SettingsPatch } from './settings';
import { isInside, listDir } from './local-tools';
import { sniffImage } from './media';
import { fileResponse } from './file-response';
import { isDefaultName, titleFrom } from '../shared/title';
import { applyLayout, hasLayout, isUntouchedLayout, moveInto, promote, saveOwnFile } from './layout';
import { allowed, externalUrl, grant, grantProject, mustAllow, runsCode } from './access';
import { PAGE_CSP } from '../shared/csp';

const here = fileURLToPath(new URL('.', import.meta.url));
let win: BrowserWindow | null = null;

/** Projects held in memory while open, so a running turn and the UI share one copy. */
const open = new Map<string, Project>();
function getProject(slug: string): Project {
  let p = open.get(slug);
  if (!p) { p = readProject(slug) ?? undefined; if (!p) throw new Error(`Progetto ${slug} non trovato`); markInterrupted(p); grantProject(p); open.set(slug, p); }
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

/** Desk's own log: userData/logs/desk.log (renderer crashes, with the memory of each process). */
function deskLog(msg: string) {
  try {
    const dir = join(app.getPath('userData'), 'logs');
    mkdirSync(dir, { recursive: true });
    const mem = app.getAppMetrics().map((m) => `${m.type}:${Math.round(m.memory.workingSetSize / 1024)}MB`).join(' ');
    appendFileSync(join(dir, 'desk.log'), `${new Date().toISOString()} ${app.getVersion()} ${msg} | ${mem}\n`);
  } catch { /* no log, no harm */ }
}
const goneAt: number[] = [];
let goneNotice: string | null = null;
function onRendererGone(d: Electron.RenderProcessGoneDetails) {
  deskLog(`renderer chiuso: ${d.reason} (exit ${d.exitCode})`);
  if (d.reason === 'clean-exit' || !win || win.isDestroyed()) return;
  if (process.env.VDESK_STRESS) return; // the stress test wants to see it die
  const now = Date.now();
  while (goneAt.length && now - goneAt[0] > 120_000) goneAt.shift();
  goneAt.push(now);
  if (goneAt.length > 3) {
    void dialog.showMessageBox(win, { type: 'error', message: 'La finestra di Desk continua a chiudersi', detail: `Si è chiusa ${goneAt.length} volte in due minuti (${d.reason}). Il lavoro in corso è salvato nel progetto: chiudi e riapri Desk. Il motivo è in ${join(app.getPath('userData'), 'logs', 'desk.log')}.` });
    return;
  }
  goneNotice = d.reason === 'oom' ? 'La finestra di Desk aveva finito la memoria ed è stata riaperta.' : `La finestra di Desk si era chiusa (${d.reason}) ed è stata riaperta.`;
  win.webContents.reload();
}
/** The window asks once it is up: a notice to show after it was reopened. */
ipcMain.handle('desk:notice', () => { const n = goneNotice; goneNotice = null; return n; });

/** The app's own page: the dev server, or index.html of the build. */
function isAppUrl(url: string): boolean {
  if (process.env.ELECTRON_RENDERER_URL) return url.startsWith(process.env.ELECTRON_RENDERER_URL);
  try { return new URL(url).protocol === 'file:' && fileURLToPath(url) === join(here, '../renderer/index.html'); } catch { return false; }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 640,
    backgroundColor: '#050706',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } } : { autoHideMenuBar: true }),
    webPreferences: { preload: join(here, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true },
  });
  // New windows: never inside Desk; web links go to the browser, anything else (file:, custom schemes) nowhere.
  win.webContents.setWindowOpenHandler(({ url }) => { const ok = externalUrl(url); if (ok) void shell.openExternal(ok); return { action: 'deny' }; });
  // The window never leaves the app's own page (a dropped file or a link would replace Desk with it).
  win.webContents.on('will-navigate', (e, url) => {
    if (isAppUrl(url)) return;
    e.preventDefault();
    const ok = externalUrl(url); if (ok) void shell.openExternal(ok);
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  // 15/12/2026: the window's renderer died after a long turn and stayed blank while the turn went on.
  // Now the reason goes to logs/desk.log and the window reloads (the turn and the project live in main).
  win.webContents.on('render-process-gone', (_e, d) => onRendererGone(d));
  win.webContents.on('unresponsive', () => deskLog('finestra non risponde'));
  win.webContents.on('responsive', () => deskLog('finestra di nuovo reattiva'));
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(here, '../renderer/index.html'));
  win.on('closed', () => { win = null; });
}

ipcMain.handle('settings:get', async () => { const models = await listModels(); return { ...getSettings(), models }; });
/** slug: the project whose chat switched Automatica on; only its waiting spend goes ahead. */
ipcMain.handle('settings:set', async (_e, patch: SettingsPatch, slug?: string) => {
  const s = setSettings(patch);
  if (patch.confirmSpend === false && slug) approvePendingSpend(slug);
  const models = await listModels();
  return { ...s, ...getSettings(), models };
});
ipcMain.handle('settings:checkKey', (_e, kind: 'vivid' | 'anthropic', key: string) => checkKey(kind, key));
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
/** What the window gets for an open project: the same shape from get and from newSession. */
const projectView = (slug: string) => { const p = getProject(slug); return { ...p, jobTotal: jobTotal(p), busy: isBusy(slug), perms: pendingPermissions(slug), folder: projectDir(slug) }; };
ipcMain.handle('projects:get', (_e, slug: string) => projectView(slug));
ipcMain.handle('projects:rename', (_e, slug: string, name: string) => { const p = getProject(slug); p.name = name; saveProject(p); return p; });
ipcMain.handle('projects:newSession', (_e, slug: string) => {
  if (isBusy(slug)) throw new Error('Aspetta che finisca il turno');
  newSession(getProject(slug));
  // With folder: 0.6.4 returned the bare project and the File panel went blank.
  return projectView(slug);
});
ipcMain.handle('projects:reveal', (_e, slug: string) => shell.openPath(projectDir(slug)));
ipcMain.handle('projects:openFolder', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Apri' });
  if (r.canceled || !r.filePaths[0]) return null;
  let p: Project;
  try { p = openFolder(r.filePaths[0]); } catch (err) {
    await dialog.showMessageBox(win!, { type: 'error', message: 'Non riesco ad aprire questo progetto', detail: err instanceof Error ? err.message : String(err) });
    return null;
  }
  open.set(p.slug, p);
  return p;
});
ipcMain.handle('projects:unlink', (_e, slug: string) => { if (isBusy(slug)) throw new Error('Aspetta che finisca il turno'); unlinkFolder(slug); open.delete(slug); });
ipcMain.handle('files:list', (_e, slug: string, sub?: string) => listDir(sub === undefined ? projectDir(slug) : mustAllow(sub)));
/** A document opens in its app; a script or an app is shown in its folder instead (see access.ts). */
ipcMain.handle('files:open', (_e, path: string) => {
  const p = mustAllow(path);
  if (runsCode(p)) { shell.showItemInFolder(p); return ''; }
  return shell.openPath(p);
});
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
  // Only files the user handed over: a path typed into the call would send any file to the model.
  const refused = (attachments ?? []).filter((a) => !allowed(a));
  if (refused.length) throw new Error(`Allegato fuori dai progetti di Desk: ${refused[0]}`);
  void send(getProject(slug), text, attachments ?? [], emit);
});
ipcMain.handle('agent:stop', (_e, slug: string) => stop(slug));
ipcMain.handle('agent:permission', (_e, slug: string, requestId: string, ok: boolean, scope?: 'once' | 'turn') => answerPermission(slug, requestId, ok, scope));
/** "Riprova download": the same asset again, into 05-lavorazione. Returns the project as projects:get does. */
ipcMain.handle('results:retry', async (_e, slug: string, key: string) => { await retryDownload(getProject(slug), key, emit); return projectView(slug); });

ipcMain.handle('files:pick', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Media', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a', 'pdf', 'txt', 'json'] }] });
  if (r.canceled) return [];
  grant(...r.filePaths);
  return r.filePaths;
});
ipcMain.handle('files:reveal', (_e, path: string) => shell.showItemInFolder(mustAllow(path)));
/** From the preload only, for a file the user dropped (webUtils gives a path only for a real dropped file). */
ipcMain.on('files:grant', (e, path: string) => { if (path) grant(path); e.returnValue = true; });

/**
 * Files copied in Finder / Explorer: the clipboard holds their paths, not their bytes.
 * Read synchronously so the paste handler can still decide whether to block the text paste.
 */
function clipboardPaths(): string[] {
  const out: string[] = [];
  try {
    if (process.platform === 'darwin') {
      const plist = clipboard.readBuffer('NSFilenamesPboardType').toString('utf8');
      for (const m of plist.matchAll(/<string>([^<]+)<\/string>/g)) out.push(m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
      if (!out.length) {
        const url = clipboard.read('public.file-url');
        if (url.startsWith('file://')) out.push(fileURLToPath(url));
      }
    } else if (process.platform === 'win32') {
      const raw = clipboard.readBuffer('FileNameW').toString('utf16le').replace(/\0+$/, '');
      if (raw) out.push(raw);
    }
  } catch { /* nothing usable */ }
  const ok = out.filter((p) => existsSync(p));
  grant(...ok);
  return ok;
}
ipcMain.on('files:clipPaths', (e) => { e.returnValue = clipboardPaths(); });

/**
 * An image with no file behind it (a screenshot pasted, a picture dragged from a browser):
 * saved inside the project, under allegati/, or in the app's own folder before the project exists.
 */
ipcMain.handle('files:attachBytes', (_e, slug: string | null, name: string, bytes: Uint8Array) => {
  if (bytes.byteLength > 200 * 1024 * 1024) throw new Error('File troppo grande');
  const dir = slug ? projectDir(slug) : join(app.getPath('userData'), 'allegati');
  const saved = saveOwnFile(dir, slug ? 'allegati' : '', name, bytes);
  grant(saved);
  return saved;
});

/* ---------- image tools: compare, marks for the retouch, text on images, share ---------- */

/** A picture the renderer works on: a file of the project, or a VIVID result not downloaded yet. */
type Src = { path?: string; url?: string };
async function bytesOf(src: Src): Promise<{ bytes: Buffer; type: string }> {
  if (src.path) {
    const bytes = await readFile(mustAllow(src.path));
    return { bytes, type: sniffImage(bytes) ?? 'application/octet-stream' };
  }
  if (!src.url || !/^https?:\/\//.test(src.url)) throw new Error('Nessun file');
  const api = getSettings().apiUrl; const key = getVividKey();
  const r = await fetch(src.url, { headers: src.url.startsWith(api) && key ? { 'X-API-Key': key } : {}, signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`Download ${r.status}`);
  const bytes = Buffer.from(await r.arrayBuffer());
  return { bytes, type: sniffImage(bytes) ?? (r.headers.get('content-type') ?? '').split(';')[0] };
}
/** A local path for sharing: the file itself, or a temporary copy of a remote result. */
async function localCopy(src: Src): Promise<string> {
  if (src.path) return mustAllow(src.path);
  const { bytes, type } = await bytesOf(src);
  const ext = ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'video/mp4': '.mp4', 'audio/mpeg': '.mp3' } as Record<string, string>)[type] ?? (extname(new URL(src.url!).pathname) || '.bin');
  const dir = mkdtempSync(join(app.getPath('temp'), 'vivid-share-'));
  const p = join(dir, `vivid${ext}`);
  writeFileSync(p, bytes);
  return p;
}

ipcMain.handle('media:bytes', async (_e, src: Src) => { const { bytes, type } = await bytesOf(src); return { bytes: new Uint8Array(bytes), type }; });

/** Every image of the project, newest first (compare picker). */
ipcMain.handle('files:images', (_e, slug: string) => {
  const root = projectDir(slug);
  const out: { path: string; name: string; rel: string; mtime: number; size: number }[] = [];
  const stack = [root];
  while (stack.length && out.length < 600) {
    const d = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) { stack.push(p); continue; }
      if (!/\.(png|jpe?g|webp|gif|avif|heic)$/i.test(e.name)) continue;
      try { const st = statSync(p); out.push({ path: p, name: e.name, rel: relative(root, p).split(sep).join('/'), mtime: st.mtimeMs, size: st.size }); } catch { /* gone */ }
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
});

/** Saves what an image tool made (graphic, marked copy, mask) inside the project; returns the path. */
ipcMain.handle('files:save', (_e, slug: string, sub: 'grafiche' | 'segni', name: string, bytes: Uint8Array) => {
  if (sub !== 'grafiche' && sub !== 'segni') throw new Error('Cartella non ammessa');
  return saveOwnFile(projectDir(slug), sub, name, bytes);
});

/** macOS: the system share sheet (Messaggi, AirDrop, Mail, WhatsApp…). Elsewhere: copy to the clipboard and show the file. */
ipcMain.handle('files:share', async (_e, src: Src) => {
  const p = await localCopy(src);
  if (process.platform === 'darwin') {
    new ShareMenu({ filePaths: [p] }).popup({ window: win ?? undefined });
    return 'menu';
  }
  const img = nativeImage.createFromBuffer(await readFile(p));
  if (!img.isEmpty()) clipboard.writeImage(img);
  shell.showItemInFolder(p);
  return img.isEmpty() ? 'shown' : 'copied';
});
// "Copia" on a text box of the chat: through main, so it works without the window having focus.
ipcMain.handle('text:copy', (_e, text: unknown) => { clipboard.writeText(String(text ?? '').slice(0, 1_000_000)); return true; });
ipcMain.handle('files:copy', async (_e, src: Src) => {
  const { bytes } = await bytesOf(src);
  const img = nativeImage.createFromBuffer(bytes);
  if (img.isEmpty()) throw new Error('Formato non copiabile');
  clipboard.writeImage(img);
  return true;
});

/**
 * A project made and never used goes (to the Trash, recoverable): no message, and its
 * folder holds only the untouched layout. Opened folders are never removed, only forgotten
 * when they are empty of chat.
 */
async function discardIfEmpty(slug: string): Promise<boolean> {
  if (isBusy(slug)) return false;
  const p = open.get(slug) ?? readProject(slug);
  // A project after "Nuova chat" has no items but has a past: it is not empty.
  if (!p || p.items.length > 0 || p.chats || p.pastMedia?.length) return false;
  if (p.dir) return false;
  const dir = projectDir(slug);
  if (!existsSync(dir) || !isUntouchedLayout(dir, p.name)) return false;
  await shell.trashItem(dir);
  open.delete(slug);
  return true;
}
ipcMain.handle('projects:discardIfEmpty', (_e, slug: string) => discardIfEmpty(slug));
/**
 * Startup: clear the empty projects left behind by older versions, and give the
 * used ones still called "Progetto 04 dic" the name of their first message.
 */
ipcMain.handle('projects:prune', async (_e, keep?: string) => {
  let n = 0;
  for (const s of listProjects()) {
    if (s.slug !== keep && (await discardIfEmpty(s.slug).catch(() => false))) { n++; continue; }
    if (s.dir || !isDefaultName(s.name) || isBusy(s.slug)) continue;
    const p = open.get(s.slug) ?? readProject(s.slug);
    const first = p?.items.find((x) => x.kind === 'user');
    if (p && first?.kind === 'user' && first.text.trim()) { p.name = titleFrom(first.text); p.updatedAt = s.updatedAt; saveProjectKeepDate(p); }
  }
  return n;
});
ipcMain.handle('url:open', (_e, url: string) => { const ok = externalUrl(url); if (!ok) throw new Error('Link non ammesso'); return shell.openExternal(ok); });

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
    // A step "SHOT:<png>" captures the window at that point.
    for (const step of process.env.VDESK_SHOT_JS.split(';;')) {
      if (step.startsWith('SHOT:')) { writeFileSync(step.slice(5).trim(), (await win!.webContents.capturePage()).toPNG()); continue; }
      await win!.webContents.executeJavaScript(step).catch((e) => console.log('shot js', e)); await new Promise((r) => setTimeout(r, 1200));
    }
    await new Promise((r) => setTimeout(r, Number(process.env.VDESK_SHOT_WAIT ?? 0)));
  }
  if (process.env.VDESK_SHOT) writeFileSync(process.env.VDESK_SHOT, (await win!.webContents.capturePage()).toPNG());
  app.quit();
}

app.setName('VIVID Desk');
// Tests and audits: a separate profile (settings, keys, linked folders), never the user's own.
if (process.env.VDESK_USER_DATA) app.setPath('userData', process.env.VDESK_USER_DATA);
// Local files of the project (file panel previews): vdesk-file:///abs/path
// vdesk-thumb://local/abs/path?s=360: QuickLook thumbnails (images and videos alike), cached by mtime.
protocol.registerSchemesAsPrivileged([
  { scheme: 'vdesk-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: 'vdesk-thumb', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
const thumbs = new Map<string, Buffer>();
const IMAGE_FILE = /\.(png|jpe?g|webp|gif|avif|heic|heif|bmp|tiff?)$/i;
/** URL path → file path: "/Users/x/a.png" on macOS, "/C:/x/a.png" → "C:/x/a.png" on Windows. */
const urlPath = (u: URL) => { const p = decodeURIComponent(u.pathname); return /^\/[A-Za-z]:/.test(p) ? normalize(p.slice(1)) : p; }; // backslashes for Windows' native APIs
void app.whenReady().then(() => {
  // Safety copies (safety.ts) older than a week go.
  try { pruneBackups(); } catch (e) { console.error('[safety] prune', e); }
  // Packaged builds take the icon from build/icon.icns; in development the Dock would show Electron's.
  if (!app.isPackaged && process.platform === 'darwin') app.dock?.setIcon(join(app.getAppPath(), 'build', 'icon.png'));
  protocol.handle('vdesk-file', async (req) => {
    try {
      // Range requests (seeking in <video>) and CORS (canvas stays untainted): see file-response.ts.
      const path = urlPath(new URL(req.url));
      if (!allowed(path)) return new Response(null, { status: 403 });
      const r = await fileResponse(path, req.headers.get('range'));
      // An HTML preview (previz, a page the model wrote): local files and its libraries, no network to send to.
      if (/\.html?$/i.test(path)) r.headers.set('content-security-policy', PAGE_CSP);
      return r;
    } catch { return new Response(null, { status: 404 }); }
  });
  protocol.handle('vdesk-thumb', async (req) => {
    const u = new URL(req.url);
    const path = urlPath(u);
    const size = Math.min(Math.max(Number(u.searchParams.get('s')) || 360, 64), 1024);
    if (!allowed(path)) return new Response(null, { status: 403 });
    try {
      const key = `${path}|${statSync(path).mtimeMs}|${size}`;
      let buf = thumbs.get(key);
      if (!buf) {
        // Images: decode the bytes first. QuickLook trusts the extension, so a PNG saved as
        // .jpg comes back as the generic "JPEG" icon instead of a picture. Videos and the
        // formats the decoder refuses (HEIC, AVIF…) go to the shell thumbnail.
        const isImage = IMAGE_FILE.test(path);
        const bytes = isImage ? await readFile(path) : null;
        let img: Electron.NativeImage | null = null;
        if (bytes) {
          const full = nativeImage.createFromBuffer(bytes);
          if (!full.isEmpty()) {
            const { width, height } = full.getSize();
            img = width >= height ? full.resize({ width: Math.min(size, width), quality: 'good' }) : full.resize({ height: Math.min(size, height), quality: 'good' });
          }
        }
        if (!img) {
          try { img = await nativeImage.createThumbnailFromPath(path, { width: size, height: size }); } catch { /* no shell thumbnail */ }
        }
        if (!img || img.isEmpty()) {
          // Last resort for images: the file itself with its real type, the <img> scales it.
          const mime = bytes && sniffImage(bytes);
          if (!bytes || !mime) throw new Error('no thumbnail');
          return new Response(new Uint8Array(bytes), { headers: { 'content-type': mime, 'cache-control': 'max-age=3600' } });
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
  // Permissions a page can ask for: none but writing to the clipboard and fullscreen video.
  // (Camera, microphone, location, notifications from the page, MIDI, USB: always no.)
  const PERMITTED = new Set(['clipboard-sanitized-write', 'fullscreen']);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(PERMITTED.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => PERMITTED.has(permission));
  createWindow();
  if (process.env.VDESK_TEST_PROMPT) void selfTest(process.env.VDESK_TEST_PROMPT);
  else if (process.env.VDESK_SMOKE) void import('./smoke').then((m) => m.smoke(win!, process.env.VDESK_SMOKE!));
  else if (process.env.VDESK_STRESS) void import('./stress').then((m) => m.stress(win!, process.env.VDESK_STRESS!, (e) => win?.webContents.send('agent:event', e)));
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
// Every window (the hidden render ones too): no webviews, no pop-ups.
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  wc.setWindowOpenHandler(({ url }) => { const ok = externalUrl(url); if (ok) void shell.openExternal(ok); return { action: 'deny' }; });
});
app.on('activate', () => { if (!win) createWindow(); });

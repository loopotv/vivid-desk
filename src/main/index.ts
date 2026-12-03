import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerPermission, isBusy, send, stop, type AgentEvent } from './agent';
import { createProject, listProjects, openFolder, projectDir, readProject, saveProject, unlinkFolder, type Project } from './projects';
import { getSettings, getVividKey, listModels, setSettings, type SettingsPatch } from './settings';
import { listDir } from './local-tools';

const here = fileURLToPath(new URL('.', import.meta.url));
let win: BrowserWindow | null = null;

/** Projects held in memory while open, so a running turn and the UI share one copy. */
const open = new Map<string, Project>();
function getProject(slug: string): Project {
  let p = open.get(slug);
  if (!p) { p = readProject(slug) ?? undefined; if (!p) throw new Error(`Progetto ${slug} non trovato`); open.set(slug, p); }
  return p;
}

const emit = (e: AgentEvent) => win?.webContents.send('agent:event', e);

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 640,
    backgroundColor: '#050706',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: { preload: join(here, '../preload/index.cjs'), sandbox: false, contextIsolation: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(here, '../renderer/index.html'));
  win.on('closed', () => { win = null; });
}

ipcMain.handle('settings:get', async () => ({ ...getSettings(), models: await listModels() }));
ipcMain.handle('settings:set', async (_e, patch: SettingsPatch) => ({ ...setSettings(patch), models: await listModels() }));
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

ipcMain.handle('projects:list', () => listProjects());
ipcMain.handle('projects:create', (_e, name: string) => { const p = createProject(name); open.set(p.slug, p); return p; });
ipcMain.handle('projects:get', (_e, slug: string) => ({ ...getProject(slug), busy: isBusy(slug) }));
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
  win!.webContents.executeJavaScript(`localStorage.setItem('lastProject', ${JSON.stringify(p.slug)}); location.reload()`);
  await new Promise((r) => setTimeout(r, 1500));
  const t0 = Date.now();
  await send(p, prompt, (process.env.VDESK_TEST_ATTACH ?? '').split(',').filter(Boolean), (e) => {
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
  if (process.env.VDESK_SHOT) writeFileSync(process.env.VDESK_SHOT, (await win!.webContents.capturePage()).toPNG());
  app.quit();
}

app.setName('VIVID Desk');
// Local files of the project (file panel previews): vdesk-file:///abs/path
protocol.registerSchemesAsPrivileged([{ scheme: 'vdesk-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
void app.whenReady().then(() => {
  protocol.handle('vdesk-file', (req) => net.fetch(pathToFileURL(decodeURIComponent(new URL(req.url).pathname)).toString()));
  createWindow();
  if (process.env.VDESK_TEST_PROMPT) void selfTest(process.env.VDESK_TEST_PROMPT);
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (!win) createWindow(); });

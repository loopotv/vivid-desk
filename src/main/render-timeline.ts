// Renders a timeline project (vivid-editor-core ProjectFile v2) to MP4 on this computer, offline:
// a hidden window runs vivid-render, the vividai.tv editor's own renderer, on local files.
import type { BeatAnalysis } from 'vivid-editor-core/types/beat';
import { BrowserWindow, ipcMain } from 'electron';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { grant } from './access';

const here = dirname(fileURLToPath(import.meta.url));
const jobs = new Map<number, { out: string; onProgress?: (pct: number) => void }>();
let wired = false;

function wire() {
  if (wired) return;
  wired = true;
  ipcMain.on('render:progress', (e, pct: number) => jobs.get(e.sender.id)?.onProgress?.(pct));
  ipcMain.handle('render:save', async (e, bytes: Uint8Array) => {
    const job = jobs.get(e.sender.id);
    if (!job) throw new Error('Nessun render in corso per questa finestra.');
    await mkdir(dirname(job.out), { recursive: true });
    await writeFile(job.out, bytes);
  });
}

export interface RenderResult { path: string; durationMs: number; width: number; height: number; size: number; ms: number }

/** Asset paths may be relative to the project file: make them absolute for the renderer. */
export async function readTimeline(projectPath: string): Promise<Record<string, unknown> & { assets?: Array<Record<string, unknown>> }> {
  const project = JSON.parse(await readFile(projectPath, 'utf8'));
  for (const a of project.assets ?? []) if (typeof a.localPath === 'string' && !isAbsolute(a.localPath)) a.localPath = resolve(dirname(projectPath), a.localPath);
  return project;
}

export interface Probe { path: string; mediaType: 'video' | 'image' | 'audio'; durationMs: number; width?: number; height?: number; error?: string }

/** A hidden window on render.html, for one job. */
async function renderWindow(): Promise<BrowserWindow> {
  const w = new BrowserWindow({
    show: false, width: 640, height: 360, paintWhenInitiallyHidden: true,
    // No throttling: the window is never shown and the render loop must run at full speed.
    webPreferences: { preload: join(here, '../preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  if (process.env.ELECTRON_RENDERER_URL) await w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/render.html`);
  else await w.loadFile(join(here, '../renderer/render.html'));
  return w;
}

/** Duration, kind and size of local media files, measured by Chromium (no ffprobe). */
export async function probeMedia(paths: string[]): Promise<Probe[]> {
  if (!paths.length) return [];
  grant(...paths); // the render window reads them through vdesk-file://
  const w = await renderWindow();
  try { return await w.webContents.executeJavaScript(`window.vdeskProbe(${JSON.stringify(paths)})`) as Probe[]; }
  finally { if (!w.isDestroyed()) w.destroy(); }
}

/** Beat grid + transient peaks of a local audio file, computed offline in the render window. */
export async function analyzeAudio(path: string, name: string, maxSeconds?: number): Promise<BeatAnalysis> {
  grant(path);
  const w = await renderWindow();
  try { return await w.webContents.executeJavaScript(`window.vdeskAnalyze(${JSON.stringify(path)}, ${JSON.stringify(name)}, ${maxSeconds ?? 'undefined'})`) as BeatAnalysis; }
  finally { if (!w.isDestroyed()) w.destroy(); }
}

export async function renderTimeline(projectPath: string, outPath: string, opts: { onProgress?: (pct: number) => void; signal?: AbortSignal } = {}): Promise<RenderResult> {
  wire();
  const project = await readTimeline(projectPath);
  grant(...(project.assets ?? []).map((a) => (typeof a.localPath === 'string' ? a.localPath : undefined)));
  const w = await renderWindow();
  const id = w.webContents.id;
  jobs.set(id, { out: outPath, onProgress: opts.onProgress });
  const abort = () => { if (!w.isDestroyed()) w.destroy(); };
  opts.signal?.addEventListener('abort', abort);
  try {
    const t0 = Date.now();
    const r = await w.webContents.executeJavaScript(
      `window.vdeskRender(${JSON.stringify(project)}).then((r) => ({ ok: true, r }), (e) => ({ ok: false, error: String(e && e.message || e) }))`, true,
    ) as { ok: true; r: { durationMs: number; width: number; height: number } } | { ok: false; error: string };
    if (!r.ok) throw new Error(r.error);
    const { size } = await stat(outPath);
    return { path: outPath, ...r.r, size, ms: Date.now() - t0 };
  } catch (e) {
    if (opts.signal?.aborted) throw new Error('Render interrotto.');
    throw e;
  } finally {
    jobs.delete(id);
    opts.signal?.removeEventListener('abort', abort);
    if (!w.isDestroyed()) w.destroy();
  }
}

/** RGB at a few points of a local video frame (smoke test). */
export async function samplePixels(path: string, timeS: number, points: Array<[number, number]>): Promise<number[][]> {
  const w = await renderWindow();
  try { return await w.webContents.executeJavaScript(`window.vdeskSample(${JSON.stringify(path)}, ${timeS}, ${JSON.stringify(points)})`) as number[][]; }
  finally { if (!w.isDestroyed()) w.destroy(); }
}

/** 'webgl' or 'cpu': how the render window unpacks alpha-packed overlays (diagnostics). */
export async function alphaBackend(): Promise<string> {
  const w = await renderWindow();
  try { return await w.webContents.executeJavaScript('window.vdeskAlphaBackend()') as string; }
  finally { if (!w.isDestroyed()) w.destroy(); }
}

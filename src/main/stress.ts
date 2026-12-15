// Stress test of the window (0.7.1, renderer crash of 15/12/2026): a long turn simulated without
// the model and without credits, on an existing project, while the renderer's memory is sampled.
// VDESK_STRESS=<report.json> VDESK_STRESS_PROJECT=<slug> [VDESK_STRESS_MINUTES=10]
// The project must be in VDESK_PROJECTS_DIR (copy a real one there: never run this on your own folder).
import { app, type BrowserWindow } from 'electron';
import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectDir, readProject } from './projects';

interface Sample { t: number; workingSetMB: number; privateMB?: number; jsHeapMB: number; nodes: number; imgs: number; videos: number; regions?: number; vmMB?: number }

/** Region count and virtual size of a process (macOS vmmap): the crash report showed 256 538 regions. */
function vm(pid: number): { regions?: number; vmMB?: number } {
  if (process.platform !== 'darwin') return {};
  try {
    const out = execFileSync('vmmap', ['-summary', String(pid)], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
    const total = out.match(/^TOTAL\s+([\d.]+)([KMGT])\s+(\d+)/m);
    if (!total) return {};
    const mult: Record<string, number> = { K: 1 / 1024, M: 1, G: 1024, T: 1024 * 1024 };
    return { regions: Number(total[3]), vmMB: Math.round(Number(total[1]) * mult[total[2]]) };
  } catch { return {}; }
}

export async function stress(win: BrowserWindow, out: string, emit: (e: unknown) => void) {
  await new Promise((r) => win.webContents.once('did-finish-load', () => r(null)));
  const slug = process.env.VDESK_STRESS_PROJECT!;
  const minutes = Number(process.env.VDESK_STRESS_MINUTES ?? 10);
  const p = readProject(slug);
  if (!p) { console.error(`stress: progetto ${slug} non trovato`); app.exit(2); return; }
  await win.webContents.executeJavaScript(`localStorage.setItem('lastProject', ${JSON.stringify(slug)}); location.reload()`);
  await new Promise((r) => win.webContents.once('did-finish-load', () => r(null)));
  await new Promise((r) => setTimeout(r, 2000));
  // Diagnosis: extra CSS to switch parts of the UI off (e.g. '.orb{display:none}').
  if (process.env.VDESK_STRESS_CSS) await win.webContents.insertCSS(process.env.VDESK_STRESS_CSS);

  const dir = projectDir(slug);
  const imgDir = join(dir, '05-lavorazione', 'immagini');
  const images = readdirSync(imgDir).filter((f) => /\.(png|jpe?g)$/i.test(f)).map((f) => join(imgDir, f));
  const samples: Sample[] = [];
  const t0 = Date.now();
  const sample = async (withVm: boolean) => {
    const pid = win.webContents.getOSProcessId();
    const m = app.getAppMetrics().find((x) => x.pid === pid);
    const page = JSON.parse(await win.webContents.executeJavaScript(`JSON.stringify({ heap: performance.memory ? performance.memory.usedJSHeapSize : 0, nodes: document.getElementsByTagName('*').length, imgs: document.images.length, videos: document.querySelectorAll('video').length })`) as string) as { heap: number; nodes: number; imgs: number; videos: number };
    const s: Sample = { t: Math.round((Date.now() - t0) / 1000), workingSetMB: Math.round((m?.memory.workingSetSize ?? 0) / 1024), privateMB: m?.memory.privateBytes ? Math.round(m.memory.privateBytes / 1024) : undefined, jsHeapMB: Math.round(page.heap / 1048576), nodes: page.nodes, imgs: page.imgs, videos: page.videos, ...(withVm ? vm(pid) : {}) };
    samples.push(s);
    console.log(`stress ${JSON.stringify(s)}`);
    writeFileSync(out, JSON.stringify({ slug, minutes, sandbox: process.env.VDESK_STRESS_LABEL ?? '', samples }, null, 2));
  };

  // VDESK_STRESS_MODE: idle = project open, nothing happens; busy = only "working" on; full (default) = a whole turn.
  const mode = process.env.VDESK_STRESS_MODE ?? 'full';
  let n = 0;
  await sample(true);
  if (mode !== 'full') {
    if (mode === 'busy') emit({ type: 'busy', slug, busy: true });
    while (Date.now() - t0 < minutes * 60_000) { await new Promise((r) => setTimeout(r, 5000)); await sample(false); }
    app.exit(0); return;
  }
  // A turn as the Claude engine streams it: text deltas, tools that run and finish, a generation every ~20 s.
  emit({ type: 'busy', slug, busy: true });
  while (Date.now() - t0 < minutes * 60_000) {
    if (win.isDestroyed() || win.webContents.isCrashed()) { console.log('stress: renderer gone'); break; }
    n++;
    const text = { kind: 'text', id: randomUUID(), text: '' };
    emit({ type: 'item', slug, item: text });
    for (let i = 0; i < 25; i++) { emit({ type: 'delta', slug, id: text.id, text: `parola ${i} del passo ${n}. ` }); await new Promise((r) => setTimeout(r, 40)); }
    const tool = { kind: 'tool', id: randomUUID(), name: n % 3 ? 'Read' : 'vivid_generate_image', input: { prompt: `fotogramma ${n}` }, status: 'running' };
    emit({ type: 'item', slug, item: tool });
    await new Promise((r) => setTimeout(r, 400));
    const media = n % 3 ? undefined : [{ url: '', kind: 'image', path: images[n % images.length], tool: 'vivid_generate_image', assetId: `stress-${n}` }];
    emit({ type: 'item', slug, item: { ...tool, status: 'done', output: `ok ${n}`, ...(media && { media }) } });
    // A file written in the project: the File panel refreshes, as the folder watcher makes it.
    if (n % 2 === 0) win.webContents.send('files:changed', slug);
    emit({ type: 'cost', slug, costUsd: n * 0.01, credits: 0, jobCredits: n });
    if (n % 10 === 0) await sample(n % 30 === 0);
  }
  emit({ type: 'busy', slug, busy: false });
  if (!win.isDestroyed() && !win.webContents.isCrashed()) await sample(true);
  console.log(`stress fatto: ${n} passi in ${Math.round((Date.now() - t0) / 1000)} s`);
  app.exit(0);
}

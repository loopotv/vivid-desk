// HyperFrames graphics, offline: a composition (HTML + GSAP, the HyperFrames format) is
// stepped frame by frame in a hidden transparent window and encoded, with its alpha, into a
// plain H.264 MP4 the timeline can use: colour and alpha matte side by side ("alpha-packed",
// see vivid-render alpha-packed.ts), because Chromium's WebCodecs cannot encode alpha.
import { app, BrowserWindow, ipcMain, type NativeImage } from 'electron';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export type AlphaPacking = 'below' | 'right';
export interface GraphicResult {
  path: string; width: number; height: number; durationMs: number; fps: number; frames: number;
  packing: AlphaPacking; size: number; ms: number;
}

/** Where the bundled runtime lives: resources/hyperframes, packaged or in the repo. */
function hyperframesDir(): string {
  const packed = join(process.resourcesPath ?? '', 'hyperframes');
  if (existsSync(packed)) return packed;
  return join(app.getAppPath(), 'resources', 'hyperframes');
}

/** The files a composition loads by relative path: assets/gsap.min.js and assets/hyperframe.runtime.iife.js. */
export async function ensureRuntime(compDir: string): Promise<void> {
  const assets = join(compDir, 'assets');
  await mkdir(assets, { recursive: true });
  const files: Array<[string, string]> = [
    [require.resolve('gsap/dist/gsap.min.js'), 'gsap.min.js'],
    [join(hyperframesDir(), 'hyperframe.runtime.iife.js'), 'hyperframe.runtime.iife.js'],
  ];
  for (const [from, name] of files) if (!existsSync(join(assets, name))) await copyFile(from, join(assets, name));
}

/** Size of the composition: data-width / data-height on the element with data-composition-id. */
export function compositionSize(html: string): { width: number; height: number } | null {
  const tag = html.match(/<[^>]*data-composition-id=[^>]*>/i)?.[0];
  if (!tag) return null;
  const width = Number(tag.match(/data-width="(\d+)"/i)?.[1]);
  const height = Number(tag.match(/data-height="(\d+)"/i)?.[1]);
  return width > 0 && height > 0 ? { width, height } : null;
}

const packingFor = (w: number, h: number): AlphaPacking => (h > w ? 'right' : 'below');

interface Job { capture: BrowserWindow; width: number; height: number; fps: number; out: string; onProgress?: (pct: number) => void; frames: number }
const jobs = new Map<number, Job>();
let wired = false;

function wire() {
  if (wired) return;
  wired = true;
  // One frame of the composition at i / fps: seek the paused timeline, let it paint, capture with alpha.
  ipcMain.handle('graphic:frame', async (e, i: number) => {
    const job = jobs.get(e.sender.id);
    if (!job) throw new Error('Nessuna grafica in corso per questa finestra.');
    const wc = job.capture.webContents;
    await wc.executeJavaScript(`(async () => { await window.__player.renderSeek(${i / job.fps}); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
    const bitmap = await captureFrame(job.capture, job.width, job.height);
    job.onProgress?.(Math.round((100 * (i + 1)) / job.frames));
    return bitmap;
  });
  ipcMain.handle('graphic:save', async (e, bytes: Uint8Array) => {
    const job = jobs.get(e.sender.id);
    if (!job) throw new Error('Nessuna grafica in corso per questa finestra.');
    await mkdir(dirname(job.out), { recursive: true });
    await writeFile(job.out, bytes);
  });
}

// Last frame each offscreen window painted, numbered so a capture waits for one painted after its seek.
const paints = new WeakMap<BrowserWindow, { seq: number; img: NativeImage | null; wait: Array<() => void> }>();
function trackPaints(win: BrowserWindow) {
  const st = { seq: 0, img: null as NativeImage | null, wait: [] as Array<() => void> };
  paints.set(win, st);
  win.webContents.setFrameRate(60);
  win.webContents.on('paint', (_e, _dirty, image) => {
    st.seq++; st.img = image;
    for (const w of st.wait.splice(0)) w();
  });
}
function paintSeq(win: BrowserWindow): number { return paints.get(win)?.seq ?? 0; }
async function nextPaint(win: BrowserWindow, after: number, timeoutMs: number): Promise<NativeImage | null> {
  const st = paints.get(win);
  if (!st) return null;
  const end = Date.now() + timeoutMs;
  while (st.seq <= after || !st.img || st.img.isEmpty()) {
    const left = end - Date.now();
    if (left <= 0) return null;
    await new Promise<void>((r) => { const t = setTimeout(r, left); st.wait.push(() => { clearTimeout(t); r(); }); });
  }
  return st.img;
}

/** One painted frame of the window as it is now, at 1×: from 'paint' (with alpha); capturePage only as fallback. */
async function grab(win: BrowserWindow, w: number, h: number, js?: string): Promise<NativeImage> {
  const before = paintSeq(win);
  if (js) await win.webContents.executeJavaScript(js);
  win.webContents.invalidate();
  let img = (await nextPaint(win, before, 3000)) ?? await win.webContents.capturePage();
  const s = img.getSize();
  if (s.width !== w || s.height !== h) img = img.resize({ width: w, height: h, quality: 'best' });
  return img;
}

/**
 * The whole width×height frame as BGRA (premultiplied). The OS may keep the hidden window
 * smaller than the composition (Windows clamps it to the screen, so a 1080×1920 title on a
 * 1080p screen would be cut): then the page is shifted under the window and the frame is
 * captured in tiles.
 */
async function captureFrame(win: BrowserWindow, width: number, height: number): Promise<Uint8Array> {
  const [vw, vh] = win.getContentSize();
  if (vw >= width && vh >= height) return new Uint8Array((await grab(win, width, height, RAF2)).toBitmap());
  const out = new Uint8Array(width * height * 4);
  try {
    for (let ty = 0; ty < height; ty += vh) {
      for (let tx = 0; tx < width; tx += vw) {
        const tile = (await grab(win, vw, vh, `(async () => { document.documentElement.style.transform = 'translate(${-tx}px, ${-ty}px)'; ${RAF2_BODY} })()`)).toBitmap();
        const cw = Math.min(vw, width - tx);
        for (let y = 0; y < Math.min(vh, height - ty); y++) {
          out.set(tile.subarray(y * vw * 4, (y * vw + cw) * 4), ((ty + y) * width + tx) * 4);
        }
      }
    }
  } finally {
    await win.webContents.executeJavaScript(`document.documentElement.style.transform = ''`);
  }
  return out;
}
const RAF2_BODY = 'await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));';
const RAF2 = `(async () => { ${RAF2_BODY} })()`;

/** Load the composition in a hidden, transparent, offscreen window and wait for the HyperFrames runtime. */
async function openComposition(htmlPath: string, width: number, height: number): Promise<{ win: BrowserWindow; durationS: number }> {
  const win = new BrowserWindow({
    show: false, width, height, useContentSize: true, frame: false, transparent: true, backgroundColor: '#00000000',
    // Own in-memory session: the network block below must not touch the app's.
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true, partition: 'vdesk-graphics' },
  });
  // Windows clamps a new window to the screen: ask again (it may still refuse: captureFrame tiles then).
  // VDESK_TEST_GRAPHIC_VIEW=1024x720 forces a small window, to exercise the tiled capture anywhere.
  const forced = process.env.VDESK_TEST_GRAPHIC_VIEW?.match(/^(\d+)x(\d+)$/);
  win.setContentSize(forced ? +forced[1] : width, forced ? +forced[2] : height);
  trackPaints(win);
  // Offline: the composition may not reach the network.
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_d, cb) => cb({ cancel: true }));
  await win.loadFile(htmlPath);
  const ready = await win.webContents.executeJavaScript(`new Promise((r) => {
    const t = Date.now();
    (function c() {
      if (window.__playerReady && window.__player) document.fonts.ready.then(() => r({ ok: true, d: window.__player.getDuration() }));
      else if (window.__hfStartupError) r({ ok: false, e: String(window.__hfStartupError && (window.__hfStartupError.message || window.__hfStartupError)) });
      else if (Date.now() - t > 10000) r({ ok: false, e: 'il runtime HyperFrames non è partito entro 10 s (manca window.__timelines["<id>"] o lo script del runtime?)' });
      else setTimeout(c, 50);
    })();
  })`) as { ok: true; d: number } | { ok: false; e: string };
  if (!ready.ok) { win.destroy(); throw new Error(`Composizione non valida: ${ready.e}`); }
  if (!(ready.d > 0)) { win.destroy(); throw new Error('La composizione non ha durata: imposta data-duration sulla radice.'); }
  return { win, durationS: ready.d };
}

/** A hidden window on render.html (the encoder side), as render-timeline.ts does. */
async function encoderWindow(): Promise<BrowserWindow> {
  const w = new BrowserWindow({
    show: false, width: 640, height: 360, paintWhenInitiallyHidden: true,
    webPreferences: { preload: join(here, '../preload/index.cjs'), sandbox: false, contextIsolation: true, backgroundThrottling: false },
  });
  if (process.env.ELECTRON_RENDERER_URL) await w.loadURL(`${process.env.ELECTRON_RENDERER_URL}/render.html`);
  else await w.loadFile(join(here, '../renderer/render.html'));
  return w;
}

/** Render a HyperFrames composition (its index.html) to an alpha-packed MP4. */
export async function renderGraphic(htmlPath: string, outPath: string, opts: { fps?: number; onProgress?: (pct: number) => void; signal?: AbortSignal } = {}): Promise<GraphicResult> {
  wire();
  const t0 = Date.now();
  const html = await readFile(htmlPath, 'utf8');
  const size = compositionSize(html);
  if (!size) throw new Error('Manca data-width/data-height sull\'elemento con data-composition-id.');
  await ensureRuntime(dirname(htmlPath));
  const fps = Math.min(Math.max(Math.round(opts.fps ?? 30), 1), 60);
  const { win: capture, durationS } = await openComposition(htmlPath, size.width, size.height);
  const frames = Math.max(1, Math.round(durationS * fps));
  const packing = packingFor(size.width, size.height);
  const enc = await encoderWindow();
  const id = enc.webContents.id;
  jobs.set(id, { capture, ...size, fps, out: outPath, onProgress: opts.onProgress, frames });
  const abort = () => { if (!enc.isDestroyed()) enc.destroy(); };
  opts.signal?.addEventListener('abort', abort);
  try {
    const r = await enc.webContents.executeJavaScript(
      `window.vdeskPackGraphic(${JSON.stringify({ width: size.width, height: size.height, fps, frames, packing })}).then(() => ({ ok: true }), (e) => ({ ok: false, error: String(e && e.message || e) }))`, true,
    ) as { ok: true } | { ok: false; error: string };
    if (!r.ok) throw new Error(r.error);
    const { size: bytes } = await stat(outPath);
    return { path: outPath, ...size, durationMs: Math.round((frames / fps) * 1000), fps, frames, packing, size: bytes, ms: Date.now() - t0 };
  } catch (e) {
    if (opts.signal?.aborted) throw new Error('Render della grafica interrotto.');
    throw e;
  } finally {
    opts.signal?.removeEventListener('abort', abort);
    jobs.delete(id);
    if (!enc.isDestroyed()) enc.destroy();
    if (!capture.isDestroyed()) capture.destroy();
  }
}

/** Diagnostics: one frame of a composition, how it was captured and what it holds. */
export async function probeGraphicFrame(htmlPath: string, timeS: number, selector: string): Promise<string> {
  await ensureRuntime(dirname(htmlPath));
  const size = compositionSize(await readFile(htmlPath, 'utf8')) ?? { width: 1080, height: 1920 };
  const { win } = await openComposition(htmlPath, size.width, size.height);
  try {
    const wc = win.webContents;
    const dom = await wc.executeJavaScript(`(async () => { await window.__player.renderSeek(${timeS}); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return 'no ' + ${JSON.stringify(selector)};
      const b = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return 'el ' + [b.x, b.y, b.width, b.height].map(Math.round) + ' op ' + cs.opacity + ' vis ' + cs.visibility + ' win ' + innerWidth + 'x' + innerHeight + ' dpr ' + devicePixelRatio; })()`);
    const [vw, vh] = win.getContentSize();
    const full = await captureFrame(win, size.width, size.height);
    let n = 0; for (let i = 3; i < full.length; i += 4) if (full[i] > 0) n++;
    return `${dom} | finestra ${vw}x${vh} | fotogramma ${size.width}x${size.height} opachi ${n}`;
  } finally { win.destroy(); }
}

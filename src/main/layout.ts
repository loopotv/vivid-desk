import { app } from 'electron';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import type { Media, Project } from './projects';
import { getSettings, getVividKey } from './settings';

/**
 * The standard project layout. Every new project starts with it; an opened
 * folder gets it on request ("Prepara le cartelle"), and only the missing
 * pieces are created: existing files are never touched.
 */
export const FOLDERS: Array<{ path: string; what: string }> = [
  { path: '01-brief', what: 'brief, note, riferimenti del cliente' },
  { path: '02-brand-kit', what: 'logo, palette, font, tono di voce (brand.md)' },
  { path: '03-sorgenti', what: 'foto prodotto, girato e audio originali' },
  { path: '04-previz', what: 'previz three.js (index.html + shots.js) e storyboard' },
  { path: '05-lavorazione/immagini', what: 'immagini uscite da VIVID, da scegliere' },
  { path: '05-lavorazione/video', what: 'video uscite da VIVID, da scegliere' },
  { path: '05-lavorazione/audio', what: 'musica e voci uscite da VIVID' },
  { path: '06-definitivi/immagini', what: 'immagini approvate, pronte da consegnare' },
  { path: '06-definitivi/video', what: 'video approvati, pronti da consegnare' },
  { path: '06-definitivi/audio', what: 'audio approvato' },
  { path: '07-montaggio', what: 'progetti timeline, export e render' },
];
export const WORK = '05-lavorazione';
export const FINAL = '06-definitivi';
const KIND_DIR: Record<Media['kind'], string> = { image: 'immagini', video: 'video', audio: 'audio', file: 'altro' };

export const hasLayout = (dir: string) => existsSync(join(dir, WORK)) && existsSync(join(dir, FINAL));

function templatesDir(): string {
  const packed = join(process.resourcesPath ?? '', 'templates');
  if (existsSync(packed)) return packed;
  return join(app.getAppPath(), 'resources', 'templates');
}

function readme(name: string): string {
  const rows = FOLDERS.filter((f) => !f.path.includes('/') || f.path.endsWith('/immagini'))
    .map((f) => `- \`${f.path.split('/')[0]}/\`: ${FOLDERS.filter((g) => g.path.split('/')[0] === f.path.split('/')[0]).map((g) => g.what).join('; ')}`);
  return `# ${name}

Cartella di lavoro di VIVID Desk.

${rows.join('\n')}

Ogni immagine, video o audio che VIVID genera finisce da solo in \`${WORK}/\`. Quando una versione va bene, nell'app premi **Definitivo** e passa in \`${FINAL}/\`.
`;
}

const BRAND = `# Brand kit

Compila solo quello che serve: il modello lo legge prima di generare.

- **Marchio:**
- **Prodotto / linea:**
- **Palette:** (es. #0B0B0B nero, #F2E8DA avorio)
- **Font:**
- **Tono di voce:**
- **Pubblico:**
- **Da evitare:**
- **Riferimenti:** (metti immagini in questa cartella o in ../01-brief)
`;

/** Creates whatever is missing; returns the paths it created (relative). */
export function applyLayout(dir: string, name: string): string[] {
  const made: string[] = [];
  for (const f of FOLDERS) {
    const p = join(dir, f.path);
    if (!existsSync(p)) { mkdirSync(p, { recursive: true }); made.push(`${f.path}/`); }
  }
  const files: Array<[string, () => string | Buffer]> = [
    ['LEGGIMI.md', () => readme(name)],
    ['02-brand-kit/brand.md', () => BRAND],
  ];
  const tpl = join(templatesDir(), 'previz');
  if (existsSync(tpl)) for (const f of readdirSync(tpl)) files.push([`04-previz/${f}`, () => readFileSync(join(tpl, f))]);
  for (const [rel, body] of files) {
    const p = join(dir, rel);
    if (!existsSync(p)) { writeFileSync(p, body()); made.push(rel); }
  }
  return made;
}

/** What the model needs to know about the layout (sent with the first message). */
export function describeLayout(): string {
  return `The folder follows the VIVID Desk layout:
${FOLDERS.map((f) => `- ${f.path}/: ${f.what}`).join('\n')}
Rules:
- The app downloads every image, video and audio VIVID generates into ${WORK}/<immagini|video|audio>/ by itself, as soon as a tool returns it: do not download them again, and refer to them by that path.
- Move a file to ${FINAL}/ only when the user approves that version (the user can also press "Definitivo" in the app).
- Before the first generation, read 02-brand-kit/brand.md and anything in 01-brief/ if they have content, and follow them.
- Original material the user gives you goes in 03-sorgenti/.
- Previz: 04-previz/shots.js holds the shots (camera from/to, lens, duration, aspect, notes); index.html renders them with three.js. To plan a video, edit shots.js and tell the user to open 04-previz/index.html in the File tab. A product model can go in 04-previz/prodotto.glb.
- Timeline projects and exports go in 07-montaggio/.`;
}

/* ---------- results → 05-lavorazione ---------- */

/** Tools whose links are new results (not gallery listings or previews). */
const PRODUCES = /^vivid_(generate_|job_status$|wait_jobs$|music_status$|render_status$|retouch$|upscale_|create_product_sheet$|product_sheet$|create_testimonial$|finalize_video_draft$|expand)/;
export const producesResults = (tool: string) => PRODUCES.test(tool);

const EXT: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif',
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm',
  'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mp4': '.m4a', 'audio/ogg': '.ogg',
};
const stamp = () => { const d = new Date(); const p = (n: number) => String(n).padStart(2, '0'); return `${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };
const free = (p: string) => { if (!existsSync(p)) return p; const e = extname(p); for (let i = 2; ; i++) { const q = `${p.slice(0, -e.length || undefined)}-${i}${e}`; if (!existsSync(q)) return q; } };

/**
 * Downloads one result into 05-lavorazione/<kind>/ once per asset (project.saved
 * remembers asset → path, so polling job_status again does not duplicate it).
 */
export async function saveResult(project: Project, dir: string, m: Media): Promise<string | null> {
  if (!hasLayout(dir) || m.kind === 'file' || m.path) return m.path ?? null;
  const key = m.assetId ?? m.url.split('?')[0];
  project.saved ??= {};
  const known = project.saved[key];
  if (known && existsSync(known)) return known;
  const api = getSettings().apiUrl;
  const key2 = getVividKey();
  const get = (url: string) => fetch(url, { headers: url.startsWith(api) && key2 ? { 'X-API-Key': key2 } : {}, signal: AbortSignal.timeout(10 * 60_000) });
  let res: Response | null = null; let first: unknown;
  try { res = await get(m.url); if (!res.ok) first = new Error(`download ${res.status}`); } catch (e) { first = e; }
  // A signed link lasts a few hours: the same asset is fetched again by its id, never regenerated.
  if (first && m.assetId) {
    try { const again = await get(`${api}/api/assets/${encodeURIComponent(m.assetId)}/download`); if (again.ok) { res = again; first = undefined; } } catch { /* keep the first error */ }
  }
  if (first || !res) throw first instanceof Error ? first : new Error(String(first));
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = (res.headers.get('content-type') ?? '').split(';')[0].trim();
  const urlExt = extname(new URL(m.url).pathname).toLowerCase();
  const ext = EXT[ct] ?? (/^\.(png|jpe?g|webp|gif|avif|mp4|mov|webm|mp3|wav|m4a|ogg)$/.test(urlExt) ? urlExt : m.kind === 'video' ? '.mp4' : m.kind === 'audio' ? '.mp3' : '.png');
  const tool = (m.tool ?? 'vivid').replace(/^vivid_/, '').replace(/_status$/, '').replace(/^generate_/, '').replace(/_/g, '-');
  const id = (m.assetId ?? '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8);
  const target = free(join(dir, WORK, KIND_DIR[m.kind], `${stamp()}-${tool}${id ? `-${id}` : ''}${ext}`));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, buf);
  project.saved[key] = target;
  return target;
}

/**
 * "Definitivo": moves a file from 05-lavorazione (or anywhere else in the project)
 * to 06-definitivi/<kind>/, keeping its name. Chat previews follow the file.
 */
export function promote(project: Project, dir: string, path: string): string {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error('File non trovato');
  const rel = relative(dir, path);
  if (rel.startsWith('..')) throw new Error('Il file non è nella cartella del progetto');
  if (rel.split(sep)[0] === FINAL) return path;
  const kind = /\.(mp4|mov|webm|m4v)$/i.test(path) ? 'video' : /\.(mp3|wav|m4a|aac|ogg)$/i.test(path) ? 'audio' : /\.(png|jpe?g|webp|gif|avif|tiff?|heic)$/i.test(path) ? 'image' : 'file';
  const target = free(join(dir, FINAL, KIND_DIR[kind], basename(path)));
  mkdirSync(dirname(target), { recursive: true });
  renameSync(path, target);
  relink(project, path, target);
  return target;
}

/** Chat previews and saved results follow a moved file, or every file under a moved folder. */
function relink(project: Project, from: string, to: string) {
  const map = (p: string) => (p === from ? to : p.startsWith(from + sep) ? to + p.slice(from.length) : p);
  for (const [k, v] of Object.entries(project.saved ?? {})) project.saved![k] = map(v);
  for (const it of project.items) if (it.kind === 'tool' && it.media) it.media = it.media.map((x) => (x.path ? { ...x, path: map(x.path) } : x));
}

/**
 * File panel drag and drop: moves a file or folder into another folder of the
 * project, keeping its name (a "-2" suffix if taken). Returns the new path.
 */
export function moveInto(project: Project, dir: string, from: string, toDir: string): string {
  const inside = (p: string) => { const r = relative(dir, p); return r !== '' && !r.startsWith('..') && !isAbsolute(r); };
  if (!inside(from) || (toDir !== dir && !inside(toDir))) throw new Error('Fuori dalla cartella del progetto');
  if (!existsSync(from)) throw new Error('File non trovato');
  if (!existsSync(toDir) || !statSync(toDir).isDirectory()) throw new Error('La destinazione non è una cartella');
  if (dirname(from) === toDir) return from;
  if (toDir === from || toDir.startsWith(from + sep)) throw new Error('Non puoi spostare una cartella dentro sé stessa');
  const target = free(join(toDir, basename(from)));
  renameSync(from, target);
  relink(project, from, target);
  return target;
}

/* ---------- files the app itself makes (graphics, retouch marks) ---------- */

/** 05-lavorazione/<sub> in a laid-out project, <sub> at the top of a plain folder. */
export const ownFolder = (dir: string, sub: string) => (hasLayout(dir) ? join(dir, WORK, sub) : join(dir, sub));

/** Writes bytes under ownFolder(dir, sub) without overwriting anything; returns the path. */
export function saveOwnFile(dir: string, sub: string, name: string, bytes: Uint8Array): string {
  const clean = basename(name).replace(/[\\/:*?"<>|]+/g, '-').trim() || 'immagine.png';
  const target = free(join(ownFolder(dir, sub), clean));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  return target;
}

/**
 * True when a project folder holds nothing but the layout as applyLayout wrote it:
 * empty folders, LEGGIMI.md, the blank brand.md and the previz template. Such a
 * project was created and never used, so it can go.
 */
export function isUntouchedLayout(dir: string, name: string): boolean {
  const expected = new Map<string, Buffer>([
    ['LEGGIMI.md', Buffer.from(readme(name))],
    [join('02-brand-kit', 'brand.md'), Buffer.from(BRAND)],
  ]);
  const tpl = join(templatesDir(), 'previz');
  if (existsSync(tpl)) for (const f of readdirSync(tpl)) expected.set(join('04-previz', f), readFileSync(join(tpl, f)));
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop()!;
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const r = join(rel, e.name);
      if (e.name === '.DS_Store' || e.name === '.vivid-desk.json' || e.name === '.vivid-desk.bak.json' || /^\.vivid-desk\.\d+\.tmp$/.test(e.name)) continue;
      if (e.isDirectory()) { stack.push(r); continue; }
      const want = expected.get(r);
      if (!want || !want.equals(readFileSync(join(dir, r)))) return false;
    }
  }
  return true;
}

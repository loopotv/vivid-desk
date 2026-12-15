/**
 * Offline video editing: timeline projects (vivid-editor-core ProjectFile v2) as files in the
 * project folder, edited with the same commands as vivid_edit_timeline and rendered on this
 * computer by vivid-render. No upload, no network, no credits. Shared by both engines.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { emptyProjectFile, openHeadlessProject, type AssetClip, type HeadlessEditor } from 'vivid-editor-core';
import { parseCommands } from 'vivid-mcp/dist/commands-schema.js';
import { analysisSecondsFor, presetFor, subtitlesOf, summarize } from 'vivid-mcp/dist/editor.js';
import { analyzeAudio, probeMedia, renderTimeline } from './render-timeline';
import { compositionSize, renderGraphic } from './graphics';
import type { LocalResult, LocalToolDef } from './local-tools';

/** path, or path-2, path-3… : the first that does not exist yet. */
export function nextVersion(path: string): string {
  if (!existsSync(path)) return path;
  const stem = path.replace(/\.mp4$/i, '');
  for (let i = 2; ; i++) { const q = `${stem}-${i}.mp4`; if (!existsSync(q)) return q; }
}

const MEDIA = { type: 'array', description: 'Local files to add to the project library: video, images, music/voice (mp3, wav, m4a). Paths relative to the project folder or absolute. ADD_CLIP refers to them by id (default: the file name).', items: { type: 'object', properties: { path: { type: 'string' }, id: { type: 'string' } }, required: ['path'] } };
const COMMANDS = { type: 'array', description: 'Editing commands, exactly the format of vivid_edit_timeline: [{ "type": "ADD_CLIP", "payload": { "assetId": "…" } }, …]. Ids of clips, texts and objects come back in the result.', items: { type: 'object', properties: { type: { type: 'string' }, payload: { type: 'object' } }, required: ['type', 'payload'] } };

const GRAPHIC_DESCRIPTION = [
  'Render a motion graphic (title card, lower third, price tag, logo end card, animated text, kinetic type) written as a HyperFrames composition into a video overlay WITH TRANSPARENCY, on this computer, offline, no credits; with project it is also added to that timeline above the footage.',
  'Write the composition first with write_file as <folder>/index.html (e.g. 07-montaggio/grafiche/titolo/index.html). Contract:',
  '1) one root element <div id="root" data-composition-id="<id>" data-width="<W>" data-height="<H>" data-start="0" data-duration="<seconds>">, W×H = the timeline size (portrait-fhd 1080×1920, square 1080×1080, social 864×1080, landscape-fhd 1920×1080);',
  '2) html, body and #root with background: transparent (only what you draw is opaque: for a full-screen card give #root a background);',
  '3) <script src="assets/gsap.min.js"></script> in <head> and <script src="assets/hyperframe.runtime.iife.js"></script> as the last element of <body>: Desk puts both files there, never use a CDN (no network);',
  '4) every timed element has class="clip" (CSS: .clip{position:absolute;inset:0;visibility:hidden}), data-start, data-duration (seconds) and data-track-index;',
  '5) animate with ONE paused GSAP timeline, built at load and registered: const tl = gsap.timeline({ paused: true }); …tweens…; window.__timelines = window.__timelines || {}; window.__timelines["<id>"] = tl;',
  '6) everything visible is a function of the timeline time: no Date.now, Math.random, timers, repeat:-1, fetch; never tween display/visibility on a .clip (animate a child); keep text inside the central 80% of the frame;',
  '7) fonts: the system ones, or @font-face to a file inside the composition folder.',
  'The result is <name>.alpha-right.mp4 (portrait) or .alpha-below.mp4 (landscape/square): colour and transparency packed side by side. It plays oddly in a normal player, that is expected: only the timeline reads it. Add it to another project with timeline_edit media + ADD_CLIP { assetId, startMs, trackId: "V2" }.',
].join(' ');

export const TIMELINE_TOOLS: LocalToolDef[] = [
  {
    name: 'timeline_create',
    description: 'Create an offline video edit: a timeline project file in 07-montaggio/ built from local files (clips, photos, music, voice-over), optionally with a first batch of editing commands. Everything stays on this computer and costs no credits. Then timeline_render makes the MP4. Presets: portrait-fhd 1080x1920 (default, reels), square 1080x1080, social 864x1080, landscape-fhd 1920x1080.',
    parameters: { type: 'object', properties: { name: { type: 'string' }, preset: { type: 'string' }, media: MEDIA, commands: COMMANDS }, required: ['name'] },
  },
  {
    name: 'timeline_edit',
    description: 'Edit an offline timeline project (.vivid.json): add local files and/or apply editing commands (cut, trim, texts, transitions, looks, effects…). Without commands it returns the current timeline (clips, texts, ids). Cutting to the music works offline too: CUT_TO_BEAT { audioClipId, beatInterval, grid: "beats" (tempo grid) | "peaks" (the hits the ear hears) } analyses the track on this computer and the result reports its bpm. Costs no credits.',
    parameters: { type: 'object', properties: { project: { type: 'string', description: 'The .vivid.json file' }, media: MEDIA, commands: COMMANDS }, required: ['project'] },
  },
  {
    name: 'timeline_render',
    description: 'Render an offline timeline project to MP4 on this computer (H.264 + AAC, short side 1080 px), with the same renderer as the vividai.tv editor. Writes 07-montaggio/<name>.mp4 unless output is given; when that file exists the new render is <name>-2.mp4, -3… (earlier versions stay). Free, works offline; takes about the length of the video or less.',
    parameters: { type: 'object', properties: { project: { type: 'string' }, output: { type: 'string' } }, required: ['project'] },
  },
  {
    name: 'graphic_render',
    description: GRAPHIC_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        composition: { type: 'string', description: 'The composition folder (or its index.html), e.g. 07-montaggio/grafiche/titolo' },
        project: { type: 'string', description: 'Optional .vivid.json: the graphic is added to it as an overlay' },
        startMs: { type: 'number', description: 'Where the overlay starts in the timeline (default 0)' },
        trackId: { type: 'string', description: 'Overlay track (default V2: above the footage on V1)' },
        output: { type: 'string', description: 'Optional output path; default next to the composition folder' },
      },
      required: ['composition'],
    },
  },
];

export const isTimelineTool = (name: string) => TIMELINE_TOOLS.some((t) => t.name === name);

const slugify = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'montaggio';
const abs = (dir: string, p: string) => (isAbsolute(p) ? resolve(p) : resolve(dir, p));

/** Open a project file with local assets resolved against its folder. */
function open(file: string): HeadlessEditor {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  for (const a of raw.assets ?? []) if (typeof a.localPath === 'string' && !isAbsolute(a.localPath)) a.localPath = resolve(dirname(file), a.localPath);
  return openHeadlessProject(raw, { resolveUrl: () => null, resolveLocal: (p) => p });
}

/** Save with media paths relative to the project file when they sit in the project folder. */
function save(ed: HeadlessEditor, file: string, root: string) {
  const out = ed.toProjectFile();
  for (const a of out.assets as Array<{ localPath?: string }>) {
    if (a.localPath && !relative(root, a.localPath).startsWith('..')) a.localPath = relative(dirname(file), a.localPath).split('\\').join('/');
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(out, null, 1));
}

async function addMedia(ed: HeadlessEditor, dir: string, media: unknown): Promise<string[]> {
  const list = Array.isArray(media) ? media as Array<{ path: string; id?: string }> : [];
  if (!list.length) return [];
  const paths = list.map((m) => abs(dir, String(m.path)));
  const missing = paths.filter((p) => !existsSync(p));
  if (missing.length) throw new Error(`File non trovati: ${missing.join(', ')}`);
  const probes = await probeMedia(paths);
  const bad = probes.filter((p) => p.error || (p.mediaType !== 'image' && !(p.durationMs > 0 && Number.isFinite(p.durationMs))));
  if (bad.length) throw new Error(`Non riesco a leggere: ${bad.map((b) => b.path).join(', ')} (formati: mp4/mov/webm, jpg/png/webp/gif, mp3/wav/m4a)`);
  const state = ed.store.getState();
  const taken = new Set(state.assetLibrary.map((a) => a.id));
  const ids: string[] = [];
  probes.forEach((p, i) => {
    let id = list[i].id || basename(p.path);
    for (let n = 2; taken.has(id) && !list[i].id; n++) id = `${basename(p.path)}-${n}`;
    taken.add(id);
    // HyperFrames graphics (graphic_render): colour + alpha matte side by side, named *.alpha-right.mp4 / *.alpha-below.mp4.
    const packing = p.mediaType === 'video' ? p.path.match(/\.alpha-(right|below)\.mp4$/i)?.[1]?.toLowerCase() as 'right' | 'below' | undefined : undefined;
    const w = packing === 'right' && p.width ? p.width / 2 : p.width;
    const h = packing === 'below' && p.height ? p.height / 2 : p.height;
    const asset: AssetClip = { id, name: basename(p.path), url: p.path, file: null, durationMs: p.durationMs, mediaType: p.mediaType, intrinsicWidth: w, intrinsicHeight: h, localPath: p.path, ...(packing && { alphaPacked: packing }) };
    if (state.assetLibrary.some((a) => a.id === id)) ed.store.setState((s) => ({ assetLibrary: s.assetLibrary.map((a) => (a.id === id ? asset : a)) }));
    else ed.store.getState().addAsset(asset);
    ids.push(id);
  });
  return ids;
}

/**
 * Beat grid + peaks for every audio file of the library that has none yet, computed on this
 * computer with the same DSP as the server's /api/ai/audio-analysis. Analyses are kept in the
 * store only (as in the browser), so each CUT_TO_BEAT batch analyses again: ~0.1 s per minute.
 */
async function ensureBeats(ed: HeadlessEditor, dir: string): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for (const a of ed.store.getState().assetLibrary) {
    if (a.mediaType !== 'audio' || typeof ed.store.getState().audioBeatsByAssetId[a.id] === 'object') continue;
    if (!a.localPath) { out.push({ assetId: a.id, error: 'not a local file' }); continue; }
    const seconds = analysisSecondsFor(ed.store.getState(), a.id);
    try {
      const b = await analyzeAudio(abs(dir, a.localPath), a.name, seconds ? seconds : undefined);
      ed.store.getState().setAudioBeatsStatus(a.id, b);
      out.push({ assetId: a.id, bpm: b.bpm, firstBeatMs: b.firstBeatMs, beats: b.beats.length, peaks: b.peaks?.length ?? 0 });
    } catch (e) {
      ed.store.getState().setAudioBeatsStatus(a.id, 'failed');
      out.push({ assetId: a.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

async function apply(ed: HeadlessEditor, dir: string, commands: unknown) {
  if (!Array.isArray(commands) || !commands.length) return undefined;
  const parsed = parseCommands(commands);
  const audioAnalysis = parsed.some((c) => c.type === 'CUT_TO_BEAT') ? await ensureBeats(ed, dir) : [];
  const r = ed.apply(parsed);
  return { applied: r.applied, errors: r.errors, ...(r.warnings.length ? { warnings: r.warnings } : {}), created: r.created, ...(audioAnalysis.length ? { audioAnalysis } : {}) };
}

const result = (file: string, dir: string, ed: HeadlessEditor, extra: Record<string, unknown> = {}): LocalResult => ({
  text: JSON.stringify({ project: relative(dir, file), ...extra, timeline: summarize(ed.store.getState(), { subtitles: subtitlesOf(ed), missingAssets: ed.missingAssets }) }, null, 1),
});

export async function runTimelineTool(name: string, dir: string, args: Record<string, unknown>, signal?: AbortSignal, onProgress?: (pct: number) => void): Promise<LocalResult> {
  try {
    if (name === 'timeline_create') {
      const label = String(args.name ?? 'Montaggio');
      const file = join(dir, '07-montaggio', `${slugify(label)}.vivid.json`);
      if (existsSync(file)) return { text: `Esiste già ${relative(dir, file)}: usa timeline_edit su quel file o scegli un altro nome.`, isError: true };
      const ed = openHeadlessProject(emptyProjectFile(label, presetFor(String(args.preset ?? 'portrait-fhd'))), { resolveUrl: () => null, resolveLocal: (p) => p });
      const imported = await addMedia(ed, dir, args.media);
      const applied = await apply(ed, dir, args.commands);
      save(ed, file, dir);
      return result(file, dir, ed, { imported, ...applied });
    }
    if (name === 'timeline_edit') {
      const file = abs(dir, String(args.project ?? ''));
      if (!existsSync(file)) return { text: `Progetto non trovato: ${String(args.project)}`, isError: true };
      const ed = open(file);
      const imported = await addMedia(ed, dir, args.media);
      const applied = await apply(ed, dir, args.commands);
      if (imported.length || applied) save(ed, file, dir);
      return result(file, dir, ed, { ...(imported.length ? { imported } : {}), ...applied });
    }
    if (name === 'timeline_render') {
      const file = abs(dir, String(args.project ?? ''));
      if (!existsSync(file)) return { text: `Progetto non trovato: ${String(args.project)}`, isError: true };
      // A new render is a new version: 0.6.4 wrote over the previous MP4, and the chat's earlier preview played the new one.
      const out = args.output ? abs(dir, String(args.output)) : nextVersion(file.replace(/(\.vivid)?\.json$/i, '') + '.mp4');
      const r = await renderTimeline(file, out, { signal, onProgress });
      return { text: `Video pronto: ${r.path}\n${(r.durationMs / 1000).toFixed(1)} s, ${Math.round(r.size / 1024)} KB, renderizzato in ${(r.ms / 1000).toFixed(1)} s su questo computer.` };
    }
    if (name === 'graphic_render') {
      let html = abs(dir, String(args.composition ?? ''));
      if (!/\.html?$/i.test(html)) html = join(html, 'index.html');
      if (!existsSync(html)) return { text: `Composizione non trovata: ${relative(dir, html)} (scrivila prima con write_file)`, isError: true };
      const folder = dirname(html);
      const probeSize = compositionSize(readFileSync(html, 'utf8'));
      const packing = probeSize && probeSize.height > probeSize.width ? 'right' : 'below';
      const out = args.output ? abs(dir, String(args.output)) : join(dirname(folder), `${basename(folder)}.alpha-${packing}.mp4`);
      if (!/\.alpha-(right|below)\.mp4$/i.test(out)) return { text: `output deve finire con .alpha-${packing}.mp4 (il nome dice alla timeline che il file ha la trasparenza)`, isError: true };
      const g = await renderGraphic(html, out, { signal, onProgress });
      const lines = [`Grafica pronta: ${relative(dir, g.path)}`, `${g.width}×${g.height}, ${(g.durationMs / 1000).toFixed(1)} s, ${g.frames} fotogrammi, ${Math.round(g.size / 1024)} KB, in ${(g.ms / 1000).toFixed(1)} s.`];
      if (args.project) {
        const file = abs(dir, String(args.project));
        if (!existsSync(file)) return { text: `${lines.join('\n')}\nProgetto non trovato: ${String(args.project)}`, isError: true };
        const ed = open(file);
        const [assetId] = await addMedia(ed, dir, [{ path: g.path }]);
        const applied = await apply(ed, dir, [{ type: 'ADD_CLIP', payload: { assetId, startMs: Number(args.startMs ?? 0), trackId: String(args.trackId ?? 'V2') } }]);
        save(ed, file, dir);
        return result(file, dir, ed, { graphic: lines.join(' '), imported: [assetId], ...applied });
      }
      return { text: lines.join('\n') };
    }
    return { text: `Tool sconosciuto: ${name}`, isError: true };
  } catch (e) {
    return { text: e instanceof Error ? e.message : String(e), isError: true };
  }
}

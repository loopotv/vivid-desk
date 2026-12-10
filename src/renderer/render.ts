// Hidden window that renders a timeline to MP4, offline: the vividai.tv editor's own
// renderer (vivid-render) drawing local files through vdesk-file://, encoded with WebCodecs.
import { analyzeAudioUrl, projectRenderOptions, renderVideoWithSubtitles } from 'vivid-render';
import { fileUrl } from './util';

export interface Probe { path: string; mediaType: 'video' | 'image' | 'audio'; durationMs: number; width?: number; height?: number; error?: string }

declare global {
  interface Window {
    vdeskRender: (project: unknown) => Promise<{ durationMs: number; width: number; height: number }>;
    vdeskProbe: (paths: string[]) => Promise<Probe[]>;
    vdeskAnalyze: (path: string, name: string, maxSeconds?: number) => Promise<unknown>;
  }
}

const IMAGE = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;
const AUDIO = /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i;

/** Duration and size of local media, read by the browser itself (no ffprobe). Images last 3 s. */
window.vdeskProbe = (paths) => Promise.all(paths.map((path) => new Promise<Probe>((done) => {
  const fail = (mediaType: Probe['mediaType']) => () => done({ path, mediaType, durationMs: 0, error: 'file non leggibile' });
  if (IMAGE.test(path)) {
    const img = new Image();
    img.onload = () => done({ path, mediaType: 'image', durationMs: 3000, width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = fail('image');
    img.src = fileUrl(path);
    return;
  }
  const audio = AUDIO.test(path);
  const el = document.createElement(audio ? 'audio' : 'video');
  el.preload = 'metadata';
  el.muted = true;
  const finish = () => {
    const v = el as HTMLVideoElement;
    done({ path, mediaType: audio ? 'audio' : 'video', durationMs: Math.round(el.duration * 1000), ...(audio ? {} : { width: v.videoWidth, height: v.videoHeight }) });
  };
  // Some files (WAV without a usable size in the header, streamed WebM) report an infinite
  // duration until the end has been seen: seek past it and read the real one.
  el.onloadedmetadata = () => {
    if (Number.isFinite(el.duration)) return finish();
    el.ondurationchange = () => { if (Number.isFinite(el.duration)) { el.ondurationchange = null; finish(); } };
    el.currentTime = 1e9;
  };
  el.onerror = fail(audio ? 'audio' : 'video');
  el.src = fileUrl(path);
})));

window.vdeskRender = async (project) => {
  let saved = false;
  const { options, missingAssets } = projectRenderOptions(project, {
    resolveUrl: () => null, // server assets are not reachable offline: the main process downloads them first
    resolveLocal: (path) => fileUrl(path),
    onProgress: (pct) => window.desk.render.progress(pct),
    onBlob: async (blob) => { await window.desk.render.save(new Uint8Array(await blob.arrayBuffer())); saved = true; },
  });
  if (missingAssets.length) throw new Error(`File mancanti nel progetto: ${missingAssets.join(', ')}`);
  if (!options.compositeClips?.length) throw new Error('La timeline è vuota.');
  await renderVideoWithSubtitles(options);
  if (!saved) throw new Error('Il render non ha prodotto un file.');
  return { durationMs: options.durationMs ?? 0, width: options.canvasWidth ?? 0, height: options.canvasHeight ?? 0 };
};

/** Tempo + peaks of a local music/voice file, same DSP as the VIVID server (for CUT_TO_BEAT). */
window.vdeskAnalyze = (path, name, maxSeconds) => analyzeAudioUrl(fileUrl(path), { name, maxSeconds });

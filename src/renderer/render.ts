// Hidden window that renders a timeline to MP4, offline: the vividai.tv editor's own
// renderer (vivid-render) drawing local files through vdesk-file://, encoded with WebCodecs.
import { analyzeAudioUrl, packFrame, projectRenderOptions, renderVideoWithSubtitles, type AlphaPacking } from 'vivid-render';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { fileUrl } from './util';

export interface Probe { path: string; mediaType: 'video' | 'image' | 'audio'; durationMs: number; width?: number; height?: number; error?: string }

declare global {
  interface Window {
    vdeskRender: (project: unknown) => Promise<{ durationMs: number; width: number; height: number }>;
    vdeskProbe: (paths: string[]) => Promise<Probe[]>;
    vdeskAnalyze: (path: string, name: string, maxSeconds?: number) => Promise<unknown>;
    vdeskSample: (path: string, timeS: number, points: Array<[number, number]>) => Promise<number[][]>;
    vdeskAlphaBackend: () => 'webgl' | 'cpu';
    vdeskPackGraphic: (job: { width: number; height: number; fps: number; frames: number; packing: AlphaPacking }) => Promise<void>;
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

/**
 * A HyperFrames graphic → alpha-packed MP4 (colour + matte side by side, H.264): the main
 * process steps the composition and hands over each frame; WebCodecs cannot encode alpha.
 */
window.vdeskPackGraphic = async ({ width, height, fps, frames, packing }) => {
  const cw = packing === 'right' ? width * 2 : width;
  const ch = packing === 'right' ? height : height * 2;
  const bitrate = Math.round(cw * ch * fps * 0.12);
  let config: VideoEncoderConfig | null = null;
  for (const codec of ['avc1.640033', 'avc1.4d0033', 'avc1.640034']) {
    const c: VideoEncoderConfig = { codec, width: cw, height: ch, bitrate, framerate: fps, avc: { format: 'avc' } };
    if ((await VideoEncoder.isConfigSupported(c)).supported) { config = c; break; }
  }
  if (!config) throw new Error(`Questo computer non codifica H.264 a ${cw}×${ch}.`);
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: cw, height: ch, frameRate: fps }, fastStart: 'in-memory' });
  let failure: Error | null = null;
  const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { failure = e; } });
  encoder.configure(config);
  for (let i = 0; i < frames; i++) {
    if (failure) throw failure;
    const bgra = await window.desk.render.graphicFrame(i);
    const rgba = packFrame(bgra, width, height, packing);
    const frame = new VideoFrame(rgba, { format: 'RGBA', codedWidth: cw, codedHeight: ch, timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    while (encoder.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 5));
  }
  await encoder.flush();
  if (failure) throw failure;
  muxer.finalize();
  await window.desk.render.graphicSave(new Uint8Array(muxer.target.buffer));
};

/** RGB of a few pixels of a local video at one instant (smoke test: what the render really drew). */
// WebGL is what vivid-render unpacks alpha-packed overlays with (diagnostics)
window.vdeskAlphaBackend = () => (new OffscreenCanvas(2, 2).getContext('webgl') ? 'webgl' : 'cpu');

window.vdeskSample = (path, timeS, points) => new Promise((done, fail) => {
  const v = document.createElement('video');
  v.muted = true;
  v.onerror = () => fail(new Error('video non leggibile'));
  v.onloadeddata = () => { v.currentTime = timeS; };
  v.onseeked = () => {
    const c = new OffscreenCanvas(v.videoWidth, v.videoHeight);
    const g = c.getContext('2d')!;
    g.drawImage(v, 0, 0);
    done(points.map(([x, y]) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3))));
  };
  v.src = fileUrl(path);
});

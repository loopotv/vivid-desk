import type { Media } from './types';

export const desk = window.desk;
/** Paths come from the OS: "/" on macOS, "\\" on Windows. */
export const base = (p: string) => p.split(/[\\/]/).pop() ?? '';
export const IMG = /\.(png|jpe?g|webp|gif|avif|heic|tiff?)$/i;
// "C:\\x\\a.png" → "/C:/x/a.png"; the main process turns it back (urlPath in index.ts).
export const enc = (path: string) => path.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/').split('/').map((s, i) => (i === 1 && /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s))).join('/');
export const fileUrl = (path: string) => `vdesk-file://local${enc(path)}`;
export const thumbUrl = (path: string, mtime = 0, size = 360) => `vdesk-thumb://local${enc(path)}?s=${size}&m=${Math.round(mtime)}`;
/** Local copy first (it never expires), the remote link as fallback. */
export const srcOf = (m: Media) => (m.path ? fileUrl(m.path) : m.url);
export const nameOf = (m: Media) => (m.path && base(m.path)) || m.assetId || base(m.url.split('?')[0]) || 'immagine';
export const stem = (name: string) => name.replace(/\.[a-z0-9]{2,5}$/i, '');

/**
 * The picture as an <img> the canvas can read: bytes through the main process,
 * shown from a blob: URL (same origin, so the canvas is never tainted).
 */
export async function loadImage(m: Pick<Media, 'path' | 'url'>): Promise<{ img: HTMLImageElement; revoke: () => void }> {
  const { bytes, type } = await desk.media.bytes({ path: m.path, url: m.path ? undefined : m.url });
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: type || 'image/png' }));
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  await img.decode();
  return { img, revoke: () => URL.revokeObjectURL(url) };
}

export const canvasBytes = (c: HTMLCanvasElement, type: 'image/png' | 'image/jpeg' = 'image/png', quality = 0.92) =>
  new Promise<Uint8Array>((res, rej) => c.toBlob((b) => (b ? void b.arrayBuffer().then((a) => res(new Uint8Array(a))) : rej(new Error('Esportazione non riuscita'))), type, quality));

export const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export { isDefaultName, titleFrom } from '../shared/title';

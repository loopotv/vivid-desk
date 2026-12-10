import type { Media } from './projects';

const URL_KEYS = ['downloadUrl', 'previewUrl', 'url', 'thumbUrl', 'outputUrl'];

/** Pulls every asset link out of a vivid-mcp tool result (JSON text). */
export function extractMedia(tool: string, text: string): Omit<Media, 'kind'>[] {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return []; }
  const out: Omit<Media, 'kind'>[] = [];
  const seen = new Set<string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 6 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.slice(0, 60).forEach((x) => walk(x, depth + 1)); return; }
    const o = v as Record<string, unknown>;
    const key = URL_KEYS.find((k) => typeof o[k] === 'string' && /^https?:\/\//.test(o[k] as string));
    if (key) {
      const url = o[key] as string;
      if (!seen.has(url)) {
        seen.add(url);
        out.push({ url, tool, assetId: typeof o.assetId === 'string' ? o.assetId : typeof o.id === 'string' ? o.id : undefined, path: typeof o.path === 'string' ? o.path : undefined, ...(typeof o.type === 'string' ? { hint: o.type } : {}) } as Omit<Media, 'kind'>);
      }
    }
    for (const [k, x] of Object.entries(o)) if (!URL_KEYS.includes(k)) walk(x, depth + 1);
  };
  walk(data, 0);
  return out;
}

const cache = new Map<string, Media['kind']>();

function kindFromHint(hint: string | undefined, tool: string): Media['kind'] | undefined {
  const h = (hint ?? '').toLowerCase();
  if (/video/.test(h)) return 'video';
  if (/audio|music|voice|subtitle/.test(h) && !/script/.test(h)) return 'audio';
  if (/image|ecommerce|generated|model|context/.test(h)) return 'image';
  if (/video/.test(tool)) return 'video';
  if (/music|voice/.test(tool)) return 'audio';
  if (/image|retouch|upscale_image|product_sheet/.test(tool)) return 'image';
  return undefined;
}

function kindFromType(ct: string | null): Media['kind'] {
  if (!ct) return 'file';
  if (ct.startsWith('image/')) return 'image';
  if (ct.startsWith('video/')) return 'video';
  if (ct.startsWith('audio/')) return 'audio';
  return 'file';
}

/** Decides how to show a link: the tool's own hint first, else one byte of the file. */
export async function resolveKind(m: Omit<Media, 'kind'> & { hint?: string }): Promise<Media> {
  const { hint, ...rest } = m;
  const ext = m.url.split('?')[0].match(/\.(png|jpe?g|webp|gif|avif|mp4|webm|mov|mp3|wav|m4a|ogg)$/i)?.[1]?.toLowerCase();
  if (ext) return { ...rest, kind: /mp4|webm|mov/.test(ext) ? 'video' : /mp3|wav|m4a|ogg/.test(ext) ? 'audio' : 'image' };
  const guess = kindFromHint(hint, m.tool ?? '');
  if (guess) return { ...rest, kind: guess };
  if (cache.has(m.url)) return { ...rest, kind: cache.get(m.url)! };
  try {
    const r = await fetch(m.url, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(8000) });
    const kind = kindFromType(r.headers.get('content-type'));
    r.body?.cancel().catch(() => {});
    cache.set(m.url, kind);
    return { ...rest, kind };
  } catch {
    return { ...rest, kind: 'file' };
  }
}

/** The real image type from the first bytes, whatever the extension says. */
export function sniffImage(b: Uint8Array): string | null {
  const at = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0x89 && at(1, 'PNG')) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  if (at(0, 'GIF8')) return 'image/gif';
  if (at(4, 'ftyp') && (at(8, 'avif') || at(8, 'avis'))) return 'image/avif';
  if (at(4, 'ftyp') && /^(heic|heix|mif1|msf1)$/.test(String.fromCharCode(...b.subarray(8, 12)))) return 'image/heic';
  return null;
}

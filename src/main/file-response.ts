// Responses for vdesk-file://: the bytes of a local file, with HTTP Range support. <video> and
// <audio> need 206 + Content-Range to seek; without them Chromium marked a video as not seekable
// and the render drew its first frame for the whole clip (found 10/12/2026 with the HyperFrames
// graphics: net.fetch on file:// ignores Range and answers 200 without a length).
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.html': 'text/html; charset=utf-8', '.pdf': 'application/pdf',
};

/** A single "bytes=a-b" range (also "a-" and "-n") inside a file of `size` bytes, or null. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = header.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return 'invalid';
  let start: number, end: number;
  if (!m[1]) { const n = Number(m[2]); start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

export async function fileResponse(path: string, rangeHeader: string | null): Promise<Response> {
  const { size } = await stat(path);
  const headers = new Headers({
    'content-type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    // The render window draws local media on a canvas: CORS keeps the canvas untainted for WebCodecs.
    'access-control-allow-origin': '*',
  });
  const range = parseRange(rangeHeader, size);
  if (range === 'invalid') {
    headers.set('content-range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  headers.set('content-length', String(size ? end - start + 1 : 0));
  if (range) headers.set('content-range', `bytes ${start}-${end}/${size}`);
  const body = size ? Readable.toWeb(createReadStream(path, { start, end })) as unknown as ReadableStream : null;
  return new Response(body, { status: range ? 206 : 200, headers });
}

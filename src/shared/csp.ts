// Content security policies (no Electron import: electron.vite.config.ts reads APP_CSP too).

/**
 * The content security policy of an HTML preview served by vdesk-file:// (previz, a page the
 * model wrote). It runs in a sandboxed iframe with no origin; this keeps it from sending what it
 * reads anywhere: it loads local files and the libraries it needs, and connects nowhere else.
 */
export const PAGE_CSP = [
  "default-src vdesk-file: data: blob:",
  "script-src vdesk-file: data: blob: 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com",
  "style-src vdesk-file: data: 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
  "font-src vdesk-file: data: https://fonts.gstatic.com https://cdn.jsdelivr.net",
  "img-src vdesk-file: data: blob:",
  "media-src vdesk-file: data: blob:",
  "connect-src vdesk-file: data: blob: https://cdn.jsdelivr.net https://unpkg.com",
  "frame-src 'none'", "object-src 'none'", "form-action 'none'", "base-uri 'none'",
].join('; ');

/** The app window's own policy (production build only: the dev server injects inline scripts). */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: vdesk-file: vdesk-thumb: https:",
  "media-src 'self' data: blob: vdesk-file: https:",
  "connect-src 'self' data: blob: vdesk-file: vdesk-thumb: https:",
  "frame-src vdesk-file:",
  "worker-src 'self' blob:",
  "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');

/** The sandbox of the iframe that shows an HTML preview: scripts yes; no origin, no top navigation, no pop-ups, no forms. */
export const PREVIEW_SANDBOX = 'allow-scripts allow-pointer-lock';

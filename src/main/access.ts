// What the window may read, open and show on this computer (0.7.0, audit 15/12 page 6).
// Until 0.6.6 every file IPC and the vdesk-file:// protocol took any absolute path from the
// renderer: a page that ran script in the window (a preview, a rendered reply) could read
// ~/.ssh or start an app. Now a path must be inside the projects folder, a linked project
// folder, Desk's own attachment folder, or a file the user picked, pasted or dropped.
import { app } from 'electron';
import { extname, join, resolve } from 'node:path';
import { getLinked, getSettings } from './settings';
import { isInside } from './local-tools';

/** Files outside the project folders the user handed over (picker, paste, drop) or that a project references. */
const granted = new Set<string>();

export function grant(...paths: Array<string | undefined | null>) {
  for (const p of paths) if (p && typeof p === 'string') granted.add(resolve(p));
}

/** Folders whose whole content the window may see. Extra roots are only for render jobs main set up. */
export function roots(): string[] {
  const s = getSettings();
  return [s.projectsDir, ...Object.values(getLinked()), join(app.getPath('userData'), 'allegati')];
}

export function allowed(p: unknown): p is string {
  if (typeof p !== 'string' || !p) return false;
  const abs = resolve(p);
  return granted.has(abs) || roots().some((r) => isInside(r, abs));
}

export function mustAllow(p: unknown): string {
  if (!allowed(p)) throw new Error('Questo file è fuori dai progetti di Desk');
  return resolve(p);
}

/**
 * Opened with the default app only if it is a document: a script or an app inside a project
 * (the model can write files there) would run with one click, so those are shown in the folder.
 */
const RUNS = new Set(['.app', '.command', '.tool', '.sh', '.bash', '.zsh', '.csh', '.ksh', '.fish', '.py', '.rb', '.pl', '.php',
  '.js', '.mjs', '.cjs', '.jar', '.scpt', '.applescript', '.workflow', '.terminal', '.pkg', '.mpkg', '.dmg', '.iso', '.webloc', '.inetloc', '.fileloc',
  '.exe', '.com', '.bat', '.cmd', '.ps1', '.psm1', '.vbs', '.vbe', '.wsf', '.wsh', '.msi', '.msp', '.lnk', '.scr', '.cpl', '.hta', '.reg', '.url', '.appref-ms', '.library-ms', '.settingcontent-ms']);
export const runsCode = (p: string) => RUNS.has(extname(p).toLowerCase());

/** Links the window may hand to the browser or mail client: never file:, custom schemes or javascript:. */
export function externalUrl(u: unknown): string | null {
  if (typeof u !== 'string') return null;
  try {
    const url = new URL(u);
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:' ? url.toString() : null;
  } catch { return null; }
}

/** Every path a project points at (attachments of past messages, saved results), so its chat still shows them after a restart. */
export function grantProject(p: { items: Array<{ kind: string; attachments?: string[]; media?: Array<{ path?: string }> }>; pastMedia?: Array<{ path?: string }> }) {
  for (const it of p.items) {
    if (it.attachments) grant(...it.attachments);
    if (it.media) grant(...it.media.map((m) => m.path));
  }
  if (p.pastMedia) grant(...p.pastMedia.map((m) => m.path));
}

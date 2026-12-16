import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { nativeImage } from 'electron';
import { restoreFile, RESTORE_DESCRIPTION, TRASH_DESCRIPTION, trashFiles } from './safety';

/**
 * File and shell tools for the VIVID engine (the Claude engine uses the Agent
 * SDK's own Read/Write/Edit/Glob/Grep/Bash). Paths are relative to the
 * project folder unless absolute.
 */

export interface LocalToolDef { name: string; description: string; parameters: Record<string, unknown> }
export interface LocalResult { text: string; isError?: boolean; /** data: URL of an image the model should see. */ image?: string }

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'out', '.cache', '.DS_Store', '.vivid-desk.json', '.vivid-desk.bak.json', '.vivid-desk-chats']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const MAX_OUT = 30_000;

export const LOCAL_TOOLS: LocalToolDef[] = [
  {
    name: 'read_file',
    description: 'Read a file in the project folder. Text comes back with line numbers; an image (png/jpg/webp/gif) is shown to you. Use offset/limit for long files.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'integer', description: 'First line, 1-based' }, limit: { type: 'integer', description: 'Lines to read (default 2000)' } }, required: ['path'] },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a text file (folders are created). Prefer edit_file to change part of an existing file.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
  },
  {
    name: 'edit_file',
    description: 'Replace old_text with new_text in a file. old_text must occur exactly once unless replace_all is true.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_text', 'new_text'] },
  },
  {
    name: 'move_file',
    description: 'Move or rename a file or folder (e.g. from 05-lavorazione to 06-definitivi when the user approves a version). Missing folders are created; an existing target is never overwritten.',
    parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string', description: 'Target path, or a folder ending with /' } }, required: ['from', 'to'] },
  },
  {
    name: 'trash_file',
    description: TRASH_DESCRIPTION,
    parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } }, required: ['paths'] },
  },
  {
    name: 'restore_file',
    description: RESTORE_DESCRIPTION,
    parameters: { type: 'object', properties: { path: { type: 'string' }, turn: { type: 'string', description: 'A turn from the list, e.g. 2026-12-16_17-20-05-123' } } },
  },
  {
    name: 'list_files',
    description: 'List files matching a glob (default "**/*") under the project folder or a subfolder. Skips node_modules and .git.',
    parameters: { type: 'object', properties: { pattern: { type: 'string', description: 'e.g. "**/*.mp4", "foto/*.jpg"' }, path: { type: 'string' } } },
  },
  {
    name: 'search_files',
    description: 'Search text files for a regular expression; returns file:line: text for each match.',
    parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' }, glob: { type: 'string', description: 'Only files matching this glob' }, ignore_case: { type: 'boolean' } }, required: ['pattern'] },
  },
  {
    name: 'run_command',
    description: process.platform === 'win32'
      ? 'Run a PowerShell command in the project folder (Windows), e.g. ffmpeg, ffprobe, a script. The user approves each command. Output is capped.'
      : 'Run a shell command (zsh) in the project folder, e.g. ffmpeg, ffprobe, sips, a script. The user approves each command. Output is capped.',
    parameters: { type: 'object', properties: { command: { type: 'string' }, timeout_seconds: { type: 'integer', description: 'Default 120, max 600' } }, required: ['command'] },
  },
];

export const resolveIn = (dir: string, p: unknown) => (typeof p === 'string' && p ? (isAbsolute(p) ? resolve(p) : resolve(dir, p)) : dir);
export const isInside = (dir: string, p: string) => { const r = relative(resolve(dir), resolve(p)); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { i++; if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { const end = glob.indexOf('}', i); if (end > i) { re += `(?:${glob.slice(i + 1, end).split(',').map((x) => x.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`; i = end; } else re += '\\{'; }
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

function walk(base: string, limit: number): string[] {
  const out: string[] = [];
  const stack = [base];
  while (stack.length && out.length < limit) {
    const d = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = join(d, e.name);
      if (e.isDirectory()) stack.push(full); else out.push(full);
      if (out.length >= limit) break;
    }
  }
  return out;
}

const cap = (s: string, n = MAX_OUT) => (s.length > n ? `${s.slice(0, n)}\n… (tagliato, ${s.length - n} caratteri in più)` : s);

function readFile(dir: string, a: Record<string, unknown>): LocalResult {
  const p = resolveIn(dir, a.path);
  if (!existsSync(p)) return { text: `Non esiste: ${p}`, isError: true };
  const st = statSync(p);
  if (st.isDirectory()) return { text: `${p} è una cartella: usa list_files.`, isError: true };
  if (IMAGE_EXT.has(extname(p).toLowerCase())) {
    const img = nativeImage.createFromPath(p);
    if (img.isEmpty()) return { text: `Immagine illeggibile: ${p}`, isError: true };
    const { width, height } = img.getSize();
    const small = width > 1024 || height > 1024 ? img.resize(width >= height ? { width: 1024 } : { height: 1024 }) : img;
    return { text: `Immagine ${p} (${width}×${height}, ${st.size} byte): eccola.`, image: `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}` };
  }
  const buf = readFileSync(p);
  if (buf.subarray(0, 8000).includes(0)) return { text: `File binario (${extname(p) || 'senza estensione'}, ${st.size} byte): non lo leggo come testo. Per un media usa run_command con ffprobe, o caricalo su VIVID.` };
  const lines = buf.toString('utf8').split('\n');
  const from = Math.max(1, Number(a.offset) || 1);
  const n = Math.min(Math.max(1, Number(a.limit) || 2000), 5000);
  const slice = lines.slice(from - 1, from - 1 + n).map((l, i) => `${String(from + i).padStart(5)}\t${l.length > 2000 ? `${l.slice(0, 2000)}…` : l}`);
  const more = lines.length > from - 1 + n ? `\n… altre ${lines.length - (from - 1 + n)} righe (usa offset)` : '';
  return { text: cap(slice.join('\n') + more) };
}

function writeFile(dir: string, a: Record<string, unknown>): LocalResult {
  const p = resolveIn(dir, a.path);
  if (typeof a.content !== 'string') return { text: 'content mancante', isError: true };
  mkdirSync(dirname(p), { recursive: true });
  const existed = existsSync(p);
  writeFileSync(p, a.content);
  return { text: `${existed ? 'Sovrascritto' : 'Creato'} ${p} (${a.content.length} caratteri).` };
}

function editFile(dir: string, a: Record<string, unknown>): LocalResult {
  const p = resolveIn(dir, a.path);
  if (!existsSync(p)) return { text: `Non esiste: ${p}`, isError: true };
  const oldT = String(a.old_text ?? ''); const newT = String(a.new_text ?? '');
  if (!oldT) return { text: 'old_text vuoto', isError: true };
  const src = readFileSync(p, 'utf8');
  const count = src.split(oldT).length - 1;
  if (count === 0) return { text: 'old_text non trovato nel file.', isError: true };
  if (count > 1 && !a.replace_all) return { text: `old_text compare ${count} volte: aggiungi contesto o usa replace_all.`, isError: true };
  writeFileSync(p, a.replace_all ? src.split(oldT).join(newT) : src.replace(oldT, () => newT));
  return { text: `Modificato ${p} (${a.replace_all ? count : 1} sostituzion${(a.replace_all ? count : 1) === 1 ? 'e' : 'i'}).` };
}

function listFiles(dir: string, a: Record<string, unknown>): LocalResult {
  const base = resolveIn(dir, a.path);
  const re = globToRegExp(typeof a.pattern === 'string' && a.pattern ? a.pattern : '**/*');
  const files = walk(base, 20_000).map((f) => relative(base, f).split(sep).join('/')).filter((f) => re.test(f)).sort();
  if (!files.length) return { text: 'Nessun file.' };
  const shown = files.slice(0, 500);
  return { text: `${base}\n${shown.join('\n')}${files.length > shown.length ? `\n… e altri ${files.length - shown.length}` : ''}` };
}

function searchFiles(dir: string, a: Record<string, unknown>): LocalResult {
  const base = resolveIn(dir, a.path);
  let re: RegExp;
  try { re = new RegExp(String(a.pattern ?? ''), a.ignore_case ? 'i' : ''); } catch (e) { return { text: `Regex non valida: ${(e as Error).message}`, isError: true }; }
  const only = typeof a.glob === 'string' && a.glob ? globToRegExp(a.glob) : null;
  const hits: string[] = [];
  for (const f of walk(base, 20_000)) {
    const rel = relative(base, f).split(sep).join('/');
    if (only && !only.test(rel)) continue;
    let st; try { st = statSync(f); } catch { continue; }
    if (st.size > 2_000_000) continue;
    const buf = readFileSync(f);
    if (buf.subarray(0, 8000).includes(0)) continue;
    buf.toString('utf8').split('\n').forEach((line, i) => { if (hits.length < 200 && re.test(line)) hits.push(`${rel}:${i + 1}: ${line.slice(0, 300)}`); });
    if (hits.length >= 200) break;
  }
  return { text: hits.length ? hits.join('\n') : 'Nessuna corrispondenza.' };
}

function runCommand(dir: string, a: Record<string, unknown>, signal: AbortSignal): Promise<LocalResult> {
  const timeout = Math.min(Math.max(Number(a.timeout_seconds) || 120, 5), 600) * 1000;
  return new Promise((done) => {
    const cmd = String(a.command ?? '');
    const [shell, args] = process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd]]
      : ['/bin/zsh', ['-lc', cmd]];
    const child = spawn(shell, args, { cwd: dir, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, windowsHide: true });
    let out = '';
    const add = (b: Buffer) => { if (out.length < MAX_OUT * 2) out += b.toString(); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const kill = () => child.kill('SIGTERM');
    const timer = setTimeout(kill, timeout);
    signal.addEventListener('abort', kill, { once: true });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      const tail = sig ? `\n[interrotto: ${sig}${signal.aborted ? '' : ` dopo ${timeout / 1000} s`}]` : `\n[exit ${code}]`;
      done({ text: cap(out.trimEnd()) + tail, isError: code !== 0 });
    });
    child.on('error', (e) => { clearTimeout(timer); done({ text: e.message, isError: true }); });
  });
}

function moveFile(dir: string, args: Record<string, unknown>): LocalResult {
  const from = resolveIn(dir, args.from);
  if (!existsSync(from)) return { text: `Non esiste: ${String(args.from)}`, isError: true };
  let to = resolveIn(dir, args.to);
  if (String(args.to).endsWith('/') || (existsSync(to) && statSync(to).isDirectory())) to = join(to, basename(from));
  if (existsSync(to)) return { text: `Esiste già: ${relative(dir, to)}`, isError: true };
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
  return { text: `Spostato in ${relative(dir, to)}` };
}

/** The app's own state (chat, history, credits): the model has it already, reading it only burns context. */
const APP_STATE = '.vivid-desk.json';
/** The state file, its backup copy, the archived chats. */
const isAppState = (p: string) => p.split(/[\\/]/).some((seg) => /^\.vivid-desk([.-]|$)/.test(seg));

export async function runLocalTool(name: string, dir: string, args: Record<string, unknown>, signal: AbortSignal): Promise<LocalResult> {
  if ([args.path, args.from, args.to].some((p) => typeof p === 'string' && isAppState(p))) return { text: `${APP_STATE} è lo stato interno dell'app (la chat che hai già): non serve leggerlo né modificarlo.`, isError: true };
  try {
    switch (name) {
      case 'read_file': return readFile(dir, args);
      case 'write_file': return writeFile(dir, args);
      case 'edit_file': return editFile(dir, args);
      case 'list_files': return listFiles(dir, args);
      case 'search_files': return searchFiles(dir, args);
      case 'run_command': return await runCommand(dir, args, signal);
      case 'move_file': return moveFile(dir, args);
      case 'trash_file': return await trashFiles(dir, args.paths);
      case 'restore_file': return restoreFile(dir, args);
      default: return { text: `Tool sconosciuto: ${name}`, isError: true };
    }
  } catch (e) {
    return { text: e instanceof Error ? e.message : String(e), isError: true };
  }
}

/** Folder listing for the file panel (one level). */
export function listDir(dir: string): { name: string; path: string; isDir: boolean; size: number; mtime: number; count?: number }[] {
  let entries: import('node:fs').Dirent[];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => !e.name.startsWith('.') && !SKIP_DIRS.has(e.name))
    .map((e) => {
      const p = join(dir, e.name); let size = 0; let mtime = 0; let count: number | undefined;
      try {
        const st = statSync(p); mtime = st.mtimeMs;
        if (e.isDirectory()) count = readdirSync(p).filter((n) => !n.startsWith('.')).length; else size = st.size;
      } catch { /* gone */ }
      return { name: e.name, path: p, isDir: e.isDirectory(), size, mtime, ...(count !== undefined ? { count } : {}) };
    })
    .sort((x, y) => (x.isDir === y.isDir ? x.name.localeCompare(y.name, 'it') : x.isDir ? -1 : 1));
}

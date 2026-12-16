// File safety net (16/12/2026): nothing the model does in a project folder is lost for good.
// - Deleting from the terminal is refused: the model uses trash_file, which moves to the Trash.
// - Before a tool writes over an existing file (Write/Edit, a shell command, a render), the file is
//   copied to userData/backup/<project>/<turn>/, outside the folder the model works in. On APFS the
//   copy is a clone: instant and free until one of the two changes.
// - restore_file lists the copies and puts one back.
// A determined script can still hide what it does (a Python file that deletes): this covers the
// usual accidents, not a hostile program.
import { app, shell } from 'electron';
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';

/** Copies older than this go at the next start. */
export const KEEP_DAYS = 7;
/** Without clones (Windows, FAT/exFAT disks) a real copy is made only up to this size. */
const COPY_LIMIT = 2 * 1024 ** 3;

export const DELETE_REFUSAL = 'Desk non cancella file dal terminale. Usa trash_file: sposta i file nel Cestino, da dove si recuperano. Per i file di lavoro temporanei usa la cartella temporanea del sistema: lì rm funziona.';

export const backupRoot = () => join(app.getPath('userData'), 'backup');
const projectKey = (dir: string) => `${basename(resolve(dir)).replace(/[^\w.-]+/g, '_').slice(0, 40)}-${createHash('sha1').update(resolve(dir)).digest('hex').slice(0, 8)}`;
const projectRoot = (dir: string) => join(backupRoot(), projectKey(dir));

const inside = (dir: string, p: string) => { const r = relative(resolve(dir), resolve(p)); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
const inTempFolder = (p: string) => [tmpdir(), '/tmp', '/private/tmp'].some((t) => inside(t, p));
/** In a temp folder and not in the project (a project can itself live under a temp folder, as in the smoke test). */
const inTemp = (dir: string, p: string) => inTempFolder(p) && !inside(dir, p);

// ---------- turns ----------

const turns = new Map<string, string>();
/** Called at the start of every turn: the copies of one turn go in one folder. */
export function beginTurn(dir: string): string {
  const d = new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`;
  turns.set(resolve(dir), stamp);
  return stamp;
}
const turnOf = (dir: string) => turns.get(resolve(dir)) ?? beginTurn(dir);

// ---------- copies ----------

interface Entry { path: string; rel: string; size: number; at: number; cloned: boolean }
const manifestOf = (turnDir: string): Entry[] => { try { return JSON.parse(readFileSync(join(turnDir, 'index.json'), 'utf8')) as Entry[]; } catch { return []; } };

/** Where a file goes inside a turn folder: its path in the project, or _fuori/<absolute path>. */
function relFor(dir: string, abs: string): string {
  if (inside(dir, abs)) return relative(resolve(dir), abs);
  return join('_fuori', abs.replace(/^([A-Za-z]):/, '$1').replace(/^[\\/]+/, ''));
}

export type BackupResult = 'copied' | 'cloned' | 'already' | 'missing' | 'skipped' | 'too-big';

/**
 * Copies one file into the current turn's folder, once per turn (the first copy is the one that
 * matters: the file as it was before the turn touched it). cheapOnly: only if it can be a clone.
 */
export function backupFile(dir: string, file: string, opts: { cheapOnly?: boolean; suffix?: string } = {}): BackupResult {
  const abs = resolve(dir, file);
  let st; try { st = statSync(abs); } catch { return 'missing'; }
  if (!st.isFile() || inTemp(dir, abs) || inside(backupRoot(), abs)) return 'skipped';
  const turnDir = join(projectRoot(dir), turnOf(dir));
  const rel = relFor(dir, abs) + (opts.suffix ?? '');
  const target = join(turnDir, 'files', rel);
  if (existsSync(target)) return 'already';
  mkdirSync(dirname(target), { recursive: true });
  let cloned = true;
  try { copyFileSync(abs, target, constants.COPYFILE_FICLONE_FORCE); }
  catch {
    cloned = false;
    if (opts.cheapOnly) return 'skipped';
    if (st.size > COPY_LIMIT) return 'too-big';
    copyFileSync(abs, target);
  }
  const list = manifestOf(turnDir);
  list.push({ path: abs, rel, size: st.size, at: Date.now(), cloned });
  writeFileSync(join(turnDir, 'index.json'), JSON.stringify(list, null, 1));
  return cloned ? 'cloned' : 'copied';
}

// ---------- the shell ----------

function tokens(cmd: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m: RegExpExecArray | null; (m = re.exec(cmd));) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
const segments = (cmd: string) => cmd.replace(/\\\r?\n/g, ' ').split(/&&|\|\||;|\||\n/).map((s) => s.trim()).filter(Boolean);
function toPath(dir: string, t: string): string | null {
  let s = t.replace(/^[<>]+/, '').replace(/[;,)]+$/, '');
  if (!s || /[*?$`{}]/.test(s) || /^[a-z]+:\/\//i.test(s)) return null;
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = homedir() + s.slice(1);
  return isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s) ? resolve(s) : resolve(dir, s);
}
/** The program a segment runs, past sudo / xargs / env and similar wrappers. */
function program(tk: string[]): { name: string; args: string[] } {
  let i = 0;
  while (i < tk.length && (/^(sudo|doas|xargs|command|exec|nice|nohup|time|builtin|env)$/i.test(tk[i]) || /^-/.test(tk[i]) || /^\w+=/.test(tk[i]))) i++;
  return { name: (tk[i] ?? '').split(/[\\/]/).pop()!.toLowerCase(), args: tk.slice(i + 1) };
}

const DELETERS = new Set(['rm', 'unlink', 'rmdir', 'shred', 'srm', 'del', 'erase', 'rd', 'remove-item', 'ri']);
/** Code that deletes, inside python -c / node -e / a PowerShell line. */
const DELETES_IN_CODE = /\b(os\.(remove|unlink|rmdir|removedirs)|shutil\.rmtree|\.unlink\(|unlinkSync|rmSync|rmdirSync|fs\.(promises\.)?(rm|unlink|rmdir)\b|\[System\.IO\.(File|Directory)\]::Delete|Remove-Item)/i;

/**
 * True when the command deletes files outside the temp folders. Checked before any approval and
 * in every mode: deleting goes through trash_file.
 */
export function deletesFiles(command: string, dir: string): boolean {
  if (DELETES_IN_CODE.test(command)) return true;
  if (/\bfind\b[^;|&]*\s-(delete|exec\s+(rm|unlink|shred))\b/i.test(command)) return true;
  if (/\bgit\s+(clean|rm)\b/i.test(command)) return true;
  for (const seg of segments(command)) {
    const { name, args } = program(tokens(seg));
    if (!DELETERS.has(name)) continue;
    const paths = args.filter((a) => !/^-/.test(a) && !/^\/[a-z]$/i.test(a)).map((a) => toPath(dir, a));
    // rm with only temp-folder targets is fine (intermediate files); anything else, or a glob, is not.
    if (!paths.length || paths.some((p) => p === null || !inTemp(dir, p))) return true;
  }
  return false;
}

/**
 * Files a shell command may write or overwrite. outputs = the likely targets (redirects, -o, last
 * argument, sed -i): copied in any case; the other named files only when the copy can be a clone.
 */
export function shellTargets(command: string, dir: string): { outputs: string[]; named: string[] } {
  const outputs = new Set<string>(); const named = new Set<string>();
  const add = (set: Set<string>, t: string | undefined) => { const p = t ? toPath(dir, t) : null; if (p) set.add(p); };
  for (const m of command.matchAll(/(?:^|[^0-9&])(?:>>?|\|\s*tee\s+(?:-a\s+)?)\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g)) add(outputs, m[1].replace(/^["']|["']$/g, ''));
  for (const seg of segments(command)) {
    const tk = tokens(seg);
    const { name, args } = program(tk);
    const positional = args.filter((a) => !/^-/.test(a) && !/^[<>]/.test(a));
    for (const a of positional) add(named, a);
    args.forEach((a, i) => { if (/^(-o|--out|--output|-O|--output-file)$/.test(a)) add(outputs, args[i + 1]); });
    if ((name === 'sed' || name === 'perl') && args.some((a) => /^-[a-z]*i/.test(a))) positional.forEach((a) => add(outputs, a));
    if (['truncate', 'touch', 'set-content', 'out-file', 'add-content'].includes(name)) positional.forEach((a) => add(outputs, a));
    if (positional.length > 1 || ['ffmpeg', 'magick', 'convert'].includes(name)) add(outputs, positional.at(-1));
    // cp/mv into a folder overwrite the file of the same name in it.
    const last = positional.length > 1 ? toPath(dir, positional.at(-1)!) : null;
    if (last && ['cp', 'mv', 'ditto', 'copy-item', 'move-item', 'copy', 'move'].includes(name)) {
      let isDir = false; try { isDir = statSync(last).isDirectory(); } catch { /* new name */ }
      if (isDir) positional.slice(0, -1).forEach((a) => add(outputs, join(last, basename(a))));
    }
  }
  return { outputs: [...outputs], named: [...named].filter((p) => !outputs.has(p)) };
}

/** Called after a tool is approved and before it runs: copies what it may overwrite. Never blocks the tool. */
export function protect(tool: string, input: Record<string, unknown>, dir: string): BackupResult[] {
  const name = tool.replace(/^mcp__(vivid|desk)__/, '');
  const out: BackupResult[] = [];
  const one = (p: unknown, cheapOnly = false) => { if (typeof p === 'string' && p) { try { out.push(backupFile(dir, p, { cheapOnly })); } catch (e) { console.error('[safety] backup', p, e); } } };
  try {
    if (['Write', 'Edit', 'NotebookEdit', 'write_file', 'edit_file'].includes(name)) one(input.file_path ?? input.path ?? input.notebook_path);
    else if (name === 'Bash' || name === 'run_command') {
      const { outputs, named } = shellTargets(String(input.command ?? ''), dir);
      outputs.forEach((p) => one(p));
      named.forEach((p) => one(p, true));
    } else if (/^(timeline_|graphic_)/.test(name)) { one(input.project); one(input.output); }
  } catch (e) { console.error('[safety] protect', e); }
  return out;
}

// ---------- trash and restore (tools) ----------

const isAppState = (p: string) => p.split(/[\\/]/).some((seg) => /^\.vivid-desk([.-]|$)/.test(seg));

export async function trashFiles(dir: string, paths: unknown): Promise<{ text: string; isError?: boolean }> {
  const list = (Array.isArray(paths) ? paths : [paths]).filter((p): p is string => typeof p === 'string' && !!p);
  if (!list.length) return { text: 'paths mancante: i file o le cartelle da spostare nel Cestino.', isError: true };
  const done: string[] = []; const failed: string[] = [];
  for (const p of list) {
    const abs = resolve(dir, p);
    if (resolve(abs) === resolve(dir)) { failed.push(`${p}: è la cartella del progetto`); continue; }
    if (isAppState(abs)) { failed.push(`${p}: è lo stato interno dell'app`); continue; }
    if (!existsSync(abs)) { failed.push(`${p}: non esiste`); continue; }
    try { await shell.trashItem(abs); done.push(inside(dir, abs) ? relative(dir, abs) : abs); }
    catch (e) { failed.push(`${p}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  const text = [done.length ? `Nel Cestino: ${done.join(', ')} (si recuperano dal Cestino).` : '', failed.length ? `Non spostati: ${failed.join('; ')}` : ''].filter(Boolean).join('\n');
  return { text, isError: !done.length };
}

const REPLACED = '.prima-del-ripristino';
interface Turn { stamp: string; dir: string; entries: Entry[] }
function listTurns(dir: string): Turn[] {
  const root = projectRoot(dir);
  let names: string[] = []; try { names = readdirSync(root); } catch { return []; }
  return names.sort().reverse().map((stamp) => ({ stamp, dir: join(root, stamp), entries: manifestOf(join(root, stamp)) })).filter((t) => t.entries.length);
}

/** No path: the copies of the last turns. With a path: puts back its latest copy (or the one of `turn`). */
export function restoreFile(dir: string, args: Record<string, unknown>): { text: string; isError?: boolean } {
  const turnsList = listTurns(dir);
  if (typeof args.path !== 'string' || !args.path) {
    if (!turnsList.length) return { text: 'Nessuna copia di sicurezza per questo progetto.' };
    const lines = turnsList.slice(0, 10).map((t) => `${t.stamp}: ${t.entries.map((e) => e.rel).join(', ')}`);
    return { text: `Copie di sicurezza (file com'erano prima del turno; restano ${KEEP_DAYS} giorni):\n${lines.join('\n')}` };
  }
  const abs = resolve(dir, args.path);
  const pool = typeof args.turn === 'string' && args.turn ? turnsList.filter((t) => t.stamp === args.turn) : turnsList;
  const hit = pool.map((t) => ({ t, e: t.entries.find((e) => e.path === abs && !e.rel.endsWith(REPLACED)) })).find((x) => x.e);
  if (!hit?.e) return { text: `Nessuna copia di ${args.path}${args.turn ? ` nel turno ${String(args.turn)}` : ''}. Chiama restore_file senza path per l'elenco.`, isError: true };
  const src = join(hit.t.dir, 'files', hit.e.rel);
  if (!existsSync(src)) return { text: `La copia di ${args.path} non c'è più.`, isError: true };
  // The version being replaced is kept too, next to the others of this turn.
  if (existsSync(abs)) backupFile(dir, abs, { suffix: REPLACED });
  mkdirSync(dirname(abs), { recursive: true });
  try { copyFileSync(src, abs, constants.COPYFILE_FICLONE); } catch { copyFileSync(src, abs); }
  return { text: `Ripristinato ${args.path} com'era il ${hit.t.stamp.replace('_', ' alle ').replace(/-(\d\d)-(\d\d)-\d+$/, ':$1:$2')}.` };
}

/** At start: copies older than KEEP_DAYS go. */
export function pruneBackups(now = Date.now()): number {
  let removed = 0;
  const root = backupRoot();
  let projects: string[] = []; try { projects = readdirSync(root); } catch { return 0; }
  for (const p of projects) {
    const pdir = join(root, p);
    let stamps: string[] = []; try { stamps = readdirSync(pdir); } catch { continue; }
    for (const s of stamps) {
      try { if (now - statSync(join(pdir, s)).mtimeMs > KEEP_DAYS * 86_400_000) { rmSync(join(pdir, s), { recursive: true, force: true }); removed++; } } catch { /* in use */ }
    }
    try { if (!readdirSync(pdir).length) rmSync(pdir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return removed;
}

export const TRASH_DESCRIPTION = 'Move files or folders of the project to the Trash (recoverable). The only way to delete: rm, del and similar are refused in the terminal.';
export const RESTORE_DESCRIPTION = `Before any tool overwrites a file, Desk keeps a copy of it as it was before the turn (${KEEP_DAYS} days). Without path: list the copies. With path: put back the latest copy of that file (turn: a specific one from the list). Use it when the user asks to undo a change to a file.`;

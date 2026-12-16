import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basename } from 'node:path';
import { getLinked, getSettings, setLinked } from './settings';
import { applyLayout } from './layout';
import type { ChatMessage } from './vivid-engine';

/** One entry of the transcript the UI shows. The agent's own history lives in the SDK session (resume). */
export type ChatItem =
  | { kind: 'user'; id: string; text: string; attachments: string[]; at: number }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; status: 'running' | 'waiting' | 'done' | 'error' | 'denied'; output?: string; media?: Media[] }
  | { kind: 'error'; id: string; text: string }
  | { kind: 'turn'; id: string; costUsd: number; durationMs: number; credits?: number; model?: string; models?: string[] };

export interface Media {
  url: string; kind: 'image' | 'video' | 'audio' | 'file'; assetId?: string; path?: string; tool?: string;
  /** Copy into 05-lavorazione: under way, or failed (saveError says why; "Riprova download" retries). Saved = path. */
  save?: 'saving' | 'failed'; saveError?: string;
}

export interface Project {
  slug: string; name: string; createdAt: number; updatedAt: number;
  /** Claude engine: the Agent SDK session to resume. */
  sessionId?: string;
  /** VIVID engine: the model-facing history (tool calls included). */
  llmHistory?: ChatMessage[];
  /** Which engine the current context belongs to; switching model family starts a fresh one. */
  engine?: 'claude' | 'vivid';
  items: ChatItem[]; costUsd: number; credits?: number;
  /** Set for a folder the user opened: the project lives there instead of in projectsDir. */
  dir?: string;
  /** Results already downloaded into 05-lavorazione: assetId (or URL) → local path. */
  saved?: Record<string, string>;
  /** Credits each generation job cost (jobId → credits), read from its status: counted once per job. */
  jobCredits?: Record<string, number>;
  /** Results of chats closed with "Nuova chat": the Risultati panel keeps them. */
  pastMedia?: Media[];
  /** Chats closed with "Nuova chat" (archived in .vivid-desk-chats/). */
  chats?: number;
  /**
   * The Agent SDK reports total_cost_usd for the whole session, resumed turns included: the cost of
   * one turn is that total minus the one the previous turn reported (same session id).
   */
  claudeSession?: { id: string; usd: number };
  /** 2 = costUsd and the turn rows hold per-turn costs (0.7.1 and earlier summed the session totals). */
  costVersion?: number;
}

/** Credits of the generations billed in this project. */
export const jobTotal = (p: Project) => Math.round(Object.values(p.jobCredits ?? {}).reduce((a, b) => a + b, 0) * 100) / 100;
export interface ProjectSummary { slug: string; name: string; updatedAt: number; dir?: string }

const root = () => getSettings().projectsDir;
export const projectDir = (slug: string) => getLinked()[slug] ?? join(root(), slug);
const metaFile = (slug: string) => join(projectDir(slug), '.vivid-desk.json');
const META = '.vivid-desk.json';
const BAK = '.vivid-desk.bak.json';

/** A project file that parses and has the fields the app relies on. */
function parseMeta(text: string): Project | null {
  try {
    const p = JSON.parse(text) as Project;
    return p && typeof p === 'object' && typeof p.slug === 'string' && typeof p.name === 'string' && Array.isArray(p.items) ? p : null;
  } catch { return null; }
}
/** The project in a folder: its file, or the last good copy when the file is damaged (a write cut short). */
function readMetaIn(dir: string): Project | null {
  for (const f of [META, BAK]) {
    const file = join(dir, f);
    if (!existsSync(file)) continue;
    const p = parseMeta(readFileSync(file, 'utf8'));
    if (p) {
      if (f === BAK) console.warn(`vivid-desk: ${join(dir, META)} non leggibile, uso la copia ${BAK}`);
      if ((p.costVersion ?? 0) < 2) fixClaudeCosts(p, archivedChats(dir));
      return p;
    }
  }
  return null;
}

function archivedChats(dir: string): ChatItem[][] {
  const at = join(dir, '.vivid-desk-chats');
  if (!existsSync(at)) return [];
  const out: ChatItem[][] = [];
  for (const f of readdirSync(at).filter((x) => x.endsWith('.json'))) {
    try { const c = JSON.parse(readFileSync(join(at, f), 'utf8')) as { items?: ChatItem[] }; if (Array.isArray(c.items)) out.push(c.items); } catch { /* an unreadable archive adds nothing */ }
  }
  return out;
}

const isClaudeTurn = (it: ChatItem): it is Extract<ChatItem, { kind: 'turn' }> => it.kind === 'turn' && it.credits === undefined && it.costUsd > 0;

/**
 * Up to 0.7.1 every Claude turn stored the session's running total as its own cost and the project
 * added those totals up (ciao, 15/12/2026: 19 turns, $285.57 shown, $48.74 spent). Within one chat
 * the totals only grow; a drop means a new session (another engine in between). Each turn becomes
 * its own share and the project total the sum of them, archived chats included.
 */
export function fixClaudeCosts(p: Project, archived: ChatItem[][]): void {
  const perTurn = (items: ChatItem[], rewrite: boolean) => {
    let prev = 0; let sum = 0;
    for (const it of items) {
      if (!isClaudeTurn(it)) continue;
      const total = it.costUsd;
      const own = total >= prev ? total - prev : total;
      sum += own; prev = total;
      if (rewrite) it.costUsd = Math.round(own * 1e6) / 1e6;
    }
    return { sum, last: prev };
  };
  const old = archived.reduce((a, items) => a + perTurn(items, false).sum, 0);
  const cur = perTurn(p.items, true);
  if (old + cur.sum > 0) p.costUsd = Math.round((old + cur.sum) * 1e6) / 1e6;
  if (p.sessionId && cur.last > 0) p.claudeSession = { id: p.sessionId, usd: cur.last };
  p.costVersion = 2;
}

/** One unreadable project no longer takes the whole list down (0.6.4: "Cannot read properties of null (reading 'name')"). */
export function listProjects(): ProjectSummary[] {
  const own = existsSync(root()) ? readdirSync(root()).filter((d) => existsSync(join(root(), d, META))) : [];
  const linked = Object.keys(getLinked()).filter((slug) => existsSync(metaFile(slug)));
  return [...new Set([...own, ...linked])]
    .flatMap((d) => { const p = readProject(d); return p ? [{ slug: d, name: p.name, updatedAt: p.updatedAt, ...(p.dir ? { dir: p.dir } : {}) }] : []; })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Open an existing folder as a project (VSCode style): its metadata goes in <folder>/.vivid-desk.json. */
export function openFolder(dir: string): Project {
  const existingSlug = Object.entries(getLinked()).find(([, d]) => d === dir)?.[0];
  if (existingSlug) { const p = readProject(existingSlug); if (p) return p; }
  // A damaged file is not "no project here": replacing it with a fresh one would lose the chat for good.
  const prev = readMetaIn(dir);
  if (!prev && existsSync(join(dir, META))) throw new Error(`${join(dir, META)} è danneggiato e non c'è una copia valida: non lo sovrascrivo. Spostalo o rinominalo per ripartire da zero.`);
  let slug = prev?.slug ?? slugify(basename(dir));
  const taken = (s: string) => existsSync(join(root(), s)) || (getLinked()[s] !== undefined && getLinked()[s] !== dir);
  for (let i = 2; taken(slug); i++) slug = `${slugify(basename(dir))}-${i}`;
  setLinked(slug, dir);
  const p: Project = prev
    ? { ...prev, slug, dir }
    : { slug, name: basename(dir), createdAt: Date.now(), updatedAt: Date.now(), items: [], costUsd: 0, dir, costVersion: 2 };
  saveProject(p);
  return p;
}

/** Forget a linked folder (the folder and its files stay where they are). */
export function unlinkFolder(slug: string) { setLinked(slug, null); }

export function readProject(slug: string): Project | null {
  return readMetaIn(projectDir(slug));
}

/**
 * Atomic: the JSON goes to a temporary file in the same folder, the readable previous
 * version becomes .vivid-desk.bak.json, then the rename swaps it in. A write cut short
 * leaves the old file (or its copy), never half a file.
 */
function writeMeta(p: Project) {
  const dir = projectDir(p.slug);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, META);
  const tmp = join(dir, `.vivid-desk.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(p, null, 2));
  try { if (existsSync(file) && parseMeta(readFileSync(file, 'utf8'))) copyFileSync(file, join(dir, BAK)); } catch { /* the copy is a bonus */ }
  try { renameSync(tmp, file); } catch {
    // Windows: an antivirus or the indexer holding the file refuses the swap; write in place (as 0.6.4 did).
    writeFileSync(file, readFileSync(tmp)); try { unlinkSync(tmp); } catch { /* left for the next save */ }
  }
}

export function saveProject(p: Project) {
  p.updatedAt = Date.now();
  writeMeta(p);
}

/** A rename that does not move the project to the top of the list. */
export function saveProjectKeepDate(p: Project) { writeMeta(p); }

/**
 * "Nuova chat": the visible chat AND both engines' context start over (0.6.4 kept llmHistory,
 * so the VIVID models still saw the old brief). The old chat is archived in
 * .vivid-desk-chats/<time>.json, its results stay in the Risultati panel, files stay on disk.
 */
export function newSession(p: Project): Project {
  if (p.items.length) {
    const dir = join(projectDir(p.slug), '.vivid-desk-chats');
    mkdirSync(dir, { recursive: true });
    const at = new Date().toISOString().replace(/[:.]/g, '-');
    writeFileSync(join(dir, `${at}.json`), JSON.stringify({ endedAt: Date.now(), engine: p.engine, items: p.items, llmHistory: p.llmHistory }, null, 1));
    const media = p.items.flatMap((it) => (it.kind === 'tool' && it.media ? it.media : []));
    p.pastMedia = [...(p.pastMedia ?? []), ...media];
    p.chats = (p.chats ?? 0) + 1;
  }
  p.sessionId = undefined; p.claudeSession = undefined; p.llmHistory = undefined; p.engine = undefined; p.items = [];
  saveProject(p);
  return p;
}

const slugify = (s: string) =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'progetto';

export function createProject(name: string): Project {
  let slug = slugify(name);
  for (let i = 2; existsSync(projectDir(slug)) && statSync(projectDir(slug)).isDirectory(); i++) slug = `${slugify(name)}-${i}`;
  const p: Project = { slug, name: name.trim() || 'Progetto', createdAt: Date.now(), updatedAt: Date.now(), items: [], costUsd: 0, costVersion: 2 };
  saveProject(p);
  applyLayout(projectDir(slug), p.name);
  return p;
}

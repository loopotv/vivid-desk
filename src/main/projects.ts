import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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
  | { kind: 'turn'; id: string; costUsd: number; durationMs: number; credits?: number; model?: string };

export interface Media { url: string; kind: 'image' | 'video' | 'audio' | 'file'; assetId?: string; path?: string; tool?: string }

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
}
export interface ProjectSummary { slug: string; name: string; updatedAt: number; dir?: string }

const root = () => getSettings().projectsDir;
export const projectDir = (slug: string) => getLinked()[slug] ?? join(root(), slug);
const metaFile = (slug: string) => join(projectDir(slug), '.vivid-desk.json');

export function listProjects(): ProjectSummary[] {
  const own = existsSync(root()) ? readdirSync(root()).filter((d) => existsSync(join(root(), d, '.vivid-desk.json'))) : [];
  const linked = Object.keys(getLinked()).filter((slug) => existsSync(metaFile(slug)));
  return [...new Set([...own, ...linked])]
    .map((d) => { const p = readProject(d)!; return { slug: d, name: p.name, updatedAt: p.updatedAt, ...(p.dir ? { dir: p.dir } : {}) }; })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Open an existing folder as a project (VSCode style): its metadata goes in <folder>/.vivid-desk.json. */
export function openFolder(dir: string): Project {
  const existingSlug = Object.entries(getLinked()).find(([, d]) => d === dir)?.[0];
  if (existingSlug) { const p = readProject(existingSlug); if (p) return p; }
  let prev: Project | null = null;
  try { prev = JSON.parse(readFileSync(join(dir, '.vivid-desk.json'), 'utf8')) as Project; } catch { /* new */ }
  let slug = prev?.slug ?? slugify(basename(dir));
  const taken = (s: string) => existsSync(join(root(), s)) || (getLinked()[s] !== undefined && getLinked()[s] !== dir);
  for (let i = 2; taken(slug); i++) slug = `${slugify(basename(dir))}-${i}`;
  setLinked(slug, dir);
  const p: Project = prev
    ? { ...prev, slug, dir }
    : { slug, name: basename(dir), createdAt: Date.now(), updatedAt: Date.now(), items: [], costUsd: 0, dir };
  saveProject(p);
  return p;
}

/** Forget a linked folder (the folder and its files stay where they are). */
export function unlinkFolder(slug: string) { setLinked(slug, null); }

export function readProject(slug: string): Project | null {
  try { return JSON.parse(readFileSync(metaFile(slug), 'utf8')) as Project; } catch { return null; }
}

export function saveProject(p: Project) {
  mkdirSync(projectDir(p.slug), { recursive: true });
  p.updatedAt = Date.now();
  writeFileSync(metaFile(p.slug), JSON.stringify(p, null, 2));
}

/** A rename that does not move the project to the top of the list. */
export function saveProjectKeepDate(p: Project) {
  mkdirSync(projectDir(p.slug), { recursive: true });
  writeFileSync(metaFile(p.slug), JSON.stringify(p, null, 2));
}

const slugify = (s: string) =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'progetto';

export function createProject(name: string): Project {
  let slug = slugify(name);
  for (let i = 2; existsSync(projectDir(slug)) && statSync(projectDir(slug)).isDirectory(); i++) slug = `${slugify(name)}-${i}`;
  const p: Project = { slug, name: name.trim() || 'Progetto', createdAt: Date.now(), updatedAt: Date.now(), items: [], costUsd: 0 };
  saveProject(p);
  applyLayout(projectDir(slug), p.name);
  return p;
}

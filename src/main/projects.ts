import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSettings } from './settings';

/** One entry of the transcript the UI shows. The agent's own history lives in the SDK session (resume). */
export type ChatItem =
  | { kind: 'user'; id: string; text: string; attachments: string[]; at: number }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; status: 'running' | 'done' | 'error' | 'denied'; output?: string; media?: Media[] }
  | { kind: 'error'; id: string; text: string }
  | { kind: 'turn'; id: string; costUsd: number; durationMs: number };

export interface Media { url: string; kind: 'image' | 'video' | 'audio' | 'file'; assetId?: string; path?: string; tool?: string }

export interface Project {
  slug: string; name: string; createdAt: number; updatedAt: number;
  sessionId?: string; items: ChatItem[]; costUsd: number;
}
export interface ProjectSummary { slug: string; name: string; updatedAt: number }

const root = () => getSettings().projectsDir;
export const projectDir = (slug: string) => join(root(), slug);
const metaFile = (slug: string) => join(projectDir(slug), '.vivid-desk.json');

export function listProjects(): ProjectSummary[] {
  if (!existsSync(root())) return [];
  return readdirSync(root())
    .filter((d) => existsSync(metaFile(d)))
    .map((d) => { const p = readProject(d)!; return { slug: d, name: p.name, updatedAt: p.updatedAt }; })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function readProject(slug: string): Project | null {
  try { return JSON.parse(readFileSync(metaFile(slug), 'utf8')) as Project; } catch { return null; }
}

export function saveProject(p: Project) {
  mkdirSync(projectDir(p.slug), { recursive: true });
  p.updatedAt = Date.now();
  writeFileSync(metaFile(p.slug), JSON.stringify(p, null, 2));
}

const slugify = (s: string) =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'progetto';

export function createProject(name: string): Project {
  let slug = slugify(name);
  for (let i = 2; existsSync(projectDir(slug)) && statSync(projectDir(slug)).isDirectory(); i++) slug = `${slugify(name)}-${i}`;
  const p: Project = { slug, name: name.trim() || 'Progetto', createdAt: Date.now(), updatedAt: Date.now(), items: [], costUsd: 0 };
  saveProject(p);
  return p;
}

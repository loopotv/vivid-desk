import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh';
export interface Settings {
  apiUrl: string;
  projectsDir: string;
  model: string;
  effort: Effort;
  /** Ask before every tool call that spends credits. */
  confirmSpend: boolean;
  hasVividKey: boolean;
  hasAnthropicKey: boolean;
  /** Where the VIVID key comes from: settings, the VIVID_API_KEY env var, or nowhere. */
  vividKeySource: 'settings' | 'env' | 'none';
}
interface Stored {
  vividKeyEnc?: string; anthropicKeyEnc?: string; apiUrl?: string; projectsDir?: string;
  model?: string; effort?: Effort; confirmSpend?: boolean;
}

export const DEFAULT_MODEL = 'claude-opus-5-5';
export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
];

const file = () => join(app.getPath('userData'), 'settings.json');
function readStored(): Stored { try { return JSON.parse(readFileSync(file(), 'utf8')) as Stored; } catch { return {}; } }
function writeStored(s: Stored) { mkdirSync(app.getPath('userData'), { recursive: true }); writeFileSync(file(), JSON.stringify(s, null, 2)); }

const enc = (v: string) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(v) : Buffer.from(v)).toString('base64');
const dec = (v?: string) => {
  if (!v) return undefined;
  try { return safeStorage.decryptString(Buffer.from(v, 'base64')); } catch { return undefined; }
};

export function getSettings(): Settings {
  const s = readStored();
  const projectsDir = process.env.VDESK_PROJECTS_DIR ?? s.projectsDir ?? join(app.getPath('documents'), 'VIVID Desk');
  if (!existsSync(projectsDir)) mkdirSync(projectsDir, { recursive: true });
  const vividKeySource = s.vividKeyEnc ? 'settings' : process.env.VIVID_API_KEY ? 'env' : 'none';
  return {
    apiUrl: s.apiUrl ?? 'https://vivid-api.vividoai.workers.dev',
    projectsDir,
    model: s.model ?? DEFAULT_MODEL,
    effort: s.effort ?? 'high',
    confirmSpend: s.confirmSpend ?? true,
    hasVividKey: vividKeySource !== 'none',
    hasAnthropicKey: !!s.anthropicKeyEnc,
    vividKeySource,
  };
}

export const getVividKey = () => dec(readStored().vividKeyEnc) ?? process.env.VIVID_API_KEY;
export const getAnthropicKey = () => dec(readStored().anthropicKeyEnc);

export interface SettingsPatch {
  vividKey?: string; anthropicKey?: string; apiUrl?: string; projectsDir?: string;
  model?: string; effort?: Effort; confirmSpend?: boolean;
}
export function setSettings(p: SettingsPatch): Settings {
  const s = readStored();
  if (p.vividKey !== undefined) { if (p.vividKey === '') delete s.vividKeyEnc; else s.vividKeyEnc = enc(p.vividKey.trim()); }
  if (p.anthropicKey !== undefined) { if (p.anthropicKey === '') delete s.anthropicKeyEnc; else s.anthropicKeyEnc = enc(p.anthropicKey.trim()); }
  if (p.apiUrl !== undefined) s.apiUrl = p.apiUrl;
  if (p.projectsDir !== undefined) s.projectsDir = p.projectsDir;
  if (p.model !== undefined) s.model = p.model;
  if (p.effort !== undefined) s.effort = p.effort;
  if (p.confirmSpend !== undefined) s.confirmSpend = p.confirmSpend;
  writeStored(s);
  return getSettings();
}

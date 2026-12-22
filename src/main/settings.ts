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
  /**
   * Personal builds only (VDESK_CLAUDE_LOGIN=1): without a key the Claude engine uses this Mac's
   * Claude Code login. Anthropic does not let third-party apps offer claude.ai login, so the
   * default build needs an Anthropic API key for Claude models.
   */
  claudeLogin: boolean;
  /** Where the VIVID key comes from: settings, the VIVID_API_KEY env var, or nowhere. */
  vividKeySource: 'settings' | 'env' | 'none';
  /** VIVID model the working model can consult (vivid_ask_advisor); '' = none. */
  advisor: string;
  /** Claude engine: cheaper Claude model the chosen one hands routine steps to (subagent); '' = none. */
  executor: string;
  /** Credits one turn may spend (models + generations) before it asks to go on; 0 = no cap. */
  turnCreditCap: number;
  /**
   * 'encrypted': keys saved with the system keychain (safeStorage). 'session': this computer cannot
   * encrypt them, so a key typed in stays in memory until Desk closes and is never written to disk.
   */
  keyStorage: 'encrypted' | 'session';
  /** Something the settings must say about the keys (a plain-text key found on disk and removed). */
  keyNotice?: string;
}
interface Stored {
  vividKeyEnc?: string; anthropicKeyEnc?: string; apiUrl?: string; projectsDir?: string;
  model?: string; effort?: Effort; confirmSpend?: boolean; advisor?: string; executor?: string; turnCreditCap?: number;
  /** Projects that live in a folder the user opened (slug → absolute path), outside projectsDir. */
  linked?: Record<string, string>;
}

export const DEFAULT_MODEL = 'claude-opus-5-6';
/** Without an Anthropic key the app starts on a VIVID model billed in credits. */
export const DEFAULT_VIVID_MODEL = 'vivid:deepseek-v4.1-flash';
/** A cheap VIVID model works, a second one decides when asked (22/12/2026: only DPA providers are left on VIVID). */
export const DEFAULT_ADVISOR = 'vivid:gemini-3.8-flash-vertex';
/** Claude engine: the chosen model directs, Sonnet does the routine steps (15/12/2026). */
export const DEFAULT_EXECUTOR = 'claude-sonnet-5-6';
/** Per-turn credit cap: a session with the Opus advisor costs ~6, Opus alone ~30 (06/12/2026). */
export const DEFAULT_TURN_CAP = 20;
export interface ModelOption { id: string; label: string; engine: 'claude' | 'vivid'; note?: string }
/** Claude through the Agent SDK (Anthropic API key; Claude Code login only with VDESK_CLAUDE_LOGIN=1). */
export const CLAUDE_MODELS: ModelOption[] = [
  { id: 'claude-opus-5-6', label: 'Opus 5.6', engine: 'claude' },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', engine: 'claude' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', engine: 'claude' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', engine: 'claude' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', engine: 'claude' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', engine: 'claude' },
];
/** Models served by VIVID's /api/ai/chat, billed in credits: ids are `vivid:<slug>`. */
export const VIVID_PREFIX = 'vivid:';
export const engineOf = (model: string): 'claude' | 'vivid' => (model.startsWith(VIVID_PREFIX) ? 'vivid' : 'claude');

/** The defaults up to 0.7.5: VIVID switched them off, so they are replaced even before the catalogue is read. */
const RETIRED = new Set(['vivid:gpt-5.6-luna', 'vivid:claude-opus-5.5']);
/**
 * VIVID answers a switched-off model with its base one, without saying so: a saved advisor would then
 * be the working model asking itself. A saved VIVID model that is not in the catalogue becomes the
 * default; with no catalogue (no key, offline) the choice is left alone. settings.json is not touched.
 */
export function servedModel(id: string, fallback: string, catalogue: string[]): string {
  if (!id.startsWith(VIVID_PREFIX)) return id;
  if (catalogue.length ? catalogue.includes(id) : !RETIRED.has(id)) return id;
  return fallback;
}
const served = (id: string, fallback: string) => servedModel(id, fallback, (vividModels?.list ?? []).map((m) => m.id));

let vividModels: { at: number; list: ModelOption[] } | null = null;
export async function listModels(): Promise<ModelOption[]> {
  if (!vividModels || Date.now() - vividModels.at > 10 * 60_000) {
    const key = getVividKey();
    let list: ModelOption[] = [];
    if (key) {
      try {
        const r = await fetch(`${getSettings().apiUrl}/api/ai/chat/models`, { headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(10_000) });
        const j = (await r.json()) as { data?: Array<{ slug: string; name: string; creditsPerMTokens?: { input: number; output: number } }> };
        list = (j.data ?? []).map((m) => ({
          id: `${VIVID_PREFIX}${m.slug}`, label: m.name, engine: 'vivid' as const,
          note: m.creditsPerMTokens ? `${m.creditsPerMTokens.input}/${m.creditsPerMTokens.output} cr per M token` : undefined,
        }));
      } catch { /* offline: only Claude */ }
    }
    vividModels = { at: Date.now(), list };
    if (!list.length) vividModels.at = 0;
  }
  // No key yet (or offline): still show the default VIVID model, so the picker matches the setting.
  const vivid = vividModels.list.length ? vividModels.list : [{ id: DEFAULT_VIVID_MODEL, label: 'DeepSeek V4.1 Flash', engine: 'vivid' as const }];
  return [...CLAUDE_MODELS, ...vivid];
}

const file = () => join(app.getPath('userData'), 'settings.json');
function readStored(): Stored { try { return JSON.parse(readFileSync(file(), 'utf8')) as Stored; } catch { return {}; } }
function writeStored(s: Stored) { mkdirSync(app.getPath('userData'), { recursive: true }); writeFileSync(file(), JSON.stringify(s, null, 2)); }

/**
 * Keys on disk only encrypted by the system (Keychain on macOS, DPAPI on Windows). Up to 0.6.6, when
 * encryption was unavailable the key went to settings.json as plain Base64 and the next read tried
 * to decrypt it and lost it. Now such a key is kept for the session only. On Linux the
 * 'basic_text' backend is a fixed password, not real protection: treated as unavailable.
 * VDESK_TEST_NO_ENCRYPTION=1 simulates a computer without it (smoke test).
 */
export function canEncrypt(): boolean {
  if (process.env.VDESK_TEST_NO_ENCRYPTION === '1') return false;
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text') return false;
  return true;
}
const enc = (v: string) => safeStorage.encryptString(v).toString('base64');
type KeyKind = 'vivid' | 'anthropic';
const FIELD: Record<KeyKind, 'vividKeyEnc' | 'anthropicKeyEnc'> = { vivid: 'vividKeyEnc', anthropic: 'anthropicKeyEnc' };
/** Keys of this session that could not be saved encrypted. */
const sessionKeys: Partial<Record<KeyKind, string>> = {};
let keyNotice: string | undefined;
/** A value 0.6.6 and earlier wrote without encryption: Base64 of the key itself. */
function legacyPlain(v: string): string | undefined {
  const t = Buffer.from(v, 'base64').toString('utf8');
  return /^[\x21-\x7e]{16,400}$/.test(t) && Buffer.from(t, 'utf8').toString('base64') === v ? t : undefined;
}
function storedKey(kind: KeyKind): string | undefined {
  if (sessionKeys[kind]) return sessionKeys[kind];
  const s = readStored();
  const v = s[FIELD[kind]];
  if (!v) return undefined;
  if (canEncrypt()) {
    try { return safeStorage.decryptString(Buffer.from(v, 'base64')); } catch { /* maybe plain, below */ }
  }
  const plain = legacyPlain(v);
  if (!plain) return undefined;
  // Found in plain text: encrypt it now if possible, otherwise take it off the disk and keep it for this session.
  if (canEncrypt()) s[FIELD[kind]] = enc(plain);
  else {
    delete s[FIELD[kind]];
    sessionKeys[kind] = plain;
    keyNotice = 'Questo computer non può cifrare le key: quella salvata in chiaro è stata tolta dal disco. Vale finché Desk resta aperto; alla prossima apertura va reinserita.';
  }
  writeStored(s);
  return plain;
}
function putKey(s: Stored, kind: KeyKind, value: string) {
  delete sessionKeys[kind];
  if (value === '') { delete s[FIELD[kind]]; return; }
  if (canEncrypt()) s[FIELD[kind]] = enc(value.trim());
  else { delete s[FIELD[kind]]; sessionKeys[kind] = value.trim(); }
}

let migrated = false;
export function getSettings(): Settings {
  // Once per run: a key 0.6.6 left in plain text is encrypted now, or moved to this session (keyNotice).
  if (!migrated) { migrated = true; storedKey('vivid'); storedKey('anthropic'); }
  const s = readStored();
  const projectsDir = process.env.VDESK_PROJECTS_DIR ?? s.projectsDir ?? join(app.getPath('documents'), 'VIVID Desk');
  if (!existsSync(projectsDir)) mkdirSync(projectsDir, { recursive: true });
  const vividKeySource = s.vividKeyEnc || sessionKeys.vivid ? 'settings' : process.env.VIVID_API_KEY ? 'env' : 'none';
  return {
    apiUrl: process.env.VDESK_API_URL ?? s.apiUrl ?? 'https://vivid-api.vividoai.workers.dev',
    projectsDir,
    model: process.env.VDESK_MODEL ?? (s.model && served(s.model, DEFAULT_VIVID_MODEL)) ?? (process.env.VDESK_CLAUDE_LOGIN === '1' || s.anthropicKeyEnc ? DEFAULT_MODEL : DEFAULT_VIVID_MODEL),
    effort: s.effort ?? 'high',
    confirmSpend: s.confirmSpend ?? true,
    hasVividKey: vividKeySource !== 'none',
    hasAnthropicKey: !!(s.anthropicKeyEnc || sessionKeys.anthropic),
    claudeLogin: process.env.VDESK_CLAUDE_LOGIN === '1',
    vividKeySource,
    advisor: process.env.VDESK_ADVISOR ?? served(s.advisor ?? DEFAULT_ADVISOR, DEFAULT_ADVISOR),
    executor: process.env.VDESK_EXECUTOR ?? s.executor ?? DEFAULT_EXECUTOR,
    turnCreditCap: process.env.VDESK_TURN_CAP ? Number(process.env.VDESK_TURN_CAP) : s.turnCreditCap ?? DEFAULT_TURN_CAP,
    keyStorage: canEncrypt() ? 'encrypted' : 'session',
    ...(keyNotice && { keyNotice }),
  };
}

export const getVividKey = () => storedKey('vivid') ?? process.env.VIVID_API_KEY;
export const getAnthropicKey = () => storedKey('anthropic');

export const getLinked = (): Record<string, string> => readStored().linked ?? {};
export function setLinked(slug: string, dir: string | null) {
  const s = readStored();
  s.linked = { ...(s.linked ?? {}) };
  if (dir) s.linked[slug] = dir; else delete s.linked[slug];
  writeStored(s);
}

export interface SettingsPatch {
  vividKey?: string; anthropicKey?: string; apiUrl?: string; projectsDir?: string;
  model?: string; effort?: Effort; confirmSpend?: boolean; advisor?: string; executor?: string; turnCreditCap?: number;
}
export function setSettings(p: SettingsPatch): Settings {
  const s = readStored();
  if (p.vividKey !== undefined) putKey(s, 'vivid', p.vividKey);
  if (p.anthropicKey !== undefined) putKey(s, 'anthropic', p.anthropicKey);
  if (p.apiUrl !== undefined) s.apiUrl = p.apiUrl;
  if (p.projectsDir !== undefined) s.projectsDir = p.projectsDir;
  if (p.model !== undefined) s.model = p.model;
  if (p.effort !== undefined) s.effort = p.effort;
  if (p.confirmSpend !== undefined) s.confirmSpend = p.confirmSpend;
  if (p.advisor !== undefined) s.advisor = p.advisor;
  if (p.executor !== undefined && (p.executor === '' || CLAUDE_MODELS.some((m) => m.id === p.executor))) s.executor = p.executor;
  if (p.turnCreditCap !== undefined && Number.isFinite(p.turnCreditCap)) s.turnCreditCap = Math.max(0, p.turnCreditCap);
  writeStored(s);
  return getSettings();
}

export interface KeyCheck { ok: boolean; /** The service refused the key (401/403): not saved. */ invalid?: boolean; info?: string; error?: string }

/**
 * Checks a key before it is saved, so the settings can say "valida" or why not (0.6.5 saved it
 * silently and the first message found out). Network trouble is not a verdict on the key.
 */
export async function checkKey(kind: 'vivid' | 'anthropic', key: string): Promise<KeyCheck> {
  const k = key.trim();
  if (!k) return { ok: false, invalid: true, error: 'Key vuota' };
  try {
    if (kind === 'vivid') {
      const r = await fetch(`${getSettings().apiUrl}/api/me`, { headers: { 'X-API-Key': k }, signal: AbortSignal.timeout(10_000) });
      if (r.status === 401 || r.status === 403) return { ok: false, invalid: true, error: 'VIVID non riconosce questa key' };
      if (!r.ok) return { ok: false, error: `VIVID ha risposto ${r.status}` };
      const j = (await r.json()) as { data?: { name?: string; email?: string; credits?: number } };
      const credits = typeof j.data?.credits === 'number' ? `${j.data.credits.toLocaleString('it-IT', { maximumFractionDigits: 2 })} crediti` : '';
      return { ok: true, info: [j.data?.name || j.data?.email, credits].filter(Boolean).join(' · ') };
    }
    const base = process.env.VDESK_ANTHROPIC_URL ?? 'https://api.anthropic.com';
    const r = await fetch(`${base}/v1/models?limit=1`, { headers: { 'x-api-key': k, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 401 || r.status === 403) return { ok: false, invalid: true, error: 'Anthropic non riconosce questa key' };
    if (!r.ok) return { ok: false, error: `Anthropic ha risposto ${r.status}` };
    return { ok: true, info: 'Anthropic' };
  } catch (e) {
    return { ok: false, error: `Non riesco a verificarla (${e instanceof Error ? e.message : String(e)})` };
  }
}

/** Smoke test only: forget the session keys and the notice, as at a fresh start. */
export function resetKeysForTest() { delete sessionKeys.vivid; delete sessionKeys.anthropic; keyNotice = undefined; migrated = false; }

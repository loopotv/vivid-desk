import { existsSync } from 'node:fs';
import { deskServer } from './desk-server';
import { isTimelineTool } from './timeline-tools';
import { CAP_DENIED, turnBudget, vividBalance, type TurnBudget } from './turn-budget';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { query, type CanUseTool, type McpServerConfig, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ChatItem, Media, Project } from './projects';
import { jobTotal, projectDir, saveProject } from './projects';
import { shellRisk } from './shell-risk';
import { beginTurn, deletesFiles, DELETE_REFUSAL, protect } from './safety';
import { engineOf, getAnthropicKey, getSettings, getVividKey, VIVID_PREFIX } from './settings';
import { projectContext, systemPrompt } from './prompt';
import { extractMedia, jobCredits, resolveKind } from './media';
import { showsResults } from '../shared/results';
import { isInside, resolveIn } from './local-tools';
import { closeTurn, runVividTurn, transcript, type ChatMessage, type ChatPart, type StdioConfig } from './vivid-engine';
import { app, nativeImage } from 'electron';
import { hasLayout, producesResults, saveResult } from './layout';
import { mediaKey } from '../shared/results';

export type AgentEvent =
  | { type: 'item'; slug: string; item: ChatItem }
  | { type: 'delta'; slug: string; id: string; text: string }
  | { type: 'busy'; slug: string; busy: boolean }
  | { type: 'permission'; slug: string; requestId: string; tool: string; input: unknown; reason: string; project?: string; spent?: number | null }
  /** credits: model steps (VIVID engine); jobCredits: generations billed to the account, per job. */
  | { type: 'cost'; slug: string; costUsd: number; credits: number; jobCredits: number };

const SPEND = 'Spende crediti';
const SHELL_REASON = 'Comando da terminale';
/** Automatic mode, but the balance is unreadable: the per-turn cap is blind, so this call asks. */
const BLIND = 'Spende crediti e non riesco a leggere il saldo: il tetto del turno non può controllare';
const isSpendReason = (r: string) => r === SPEND || r === BLIND;

/** vivid tools that never spend credits: they run without asking. */
const FREE = new Set([
  'vivid_whoami', 'vivid_usage', 'vivid_list_models', 'vivid_list_music_providers', 'vivid_list_voices', 'vivid_list_references',
  'vivid_list_assets', 'vivid_get_asset', 'vivid_list_jobs', 'vivid_job_status', 'vivid_list_projects', 'vivid_share_asset',
  'vivid_upload_file', 'vivid_upload_link', 'vivid_download_asset', 'vivid_search_sounds', 'vivid_analyze_audio',
  'vivid_list_editor_projects', 'vivid_get_editor_project', 'vivid_create_editor_project', 'vivid_edit_timeline',
  'vivid_render_project', 'vivid_render_status', 'vivid_music_status', 'vivid_product_sheet', 'vivid_record_ui', 'vivid_buy_credits',
]);
const bare = (tool: string) => tool.replace(/^mcp__(vivid|desk)__/, '');
/** Calls that cost credits and count against the per-turn cap (the advisor is a model call). */
const spends = (tool: string) => {
  const name = bare(tool);
  return name.startsWith('vivid_') && !FREE.has(name) && !['vivid_guide', 'vivid_wait_jobs', 'vivid_tool_schema'].includes(name);
};
const FILE_READ = new Set(['Read', 'Glob', 'Grep', 'read_file', 'list_files', 'search_files', 'vivid_tool_schema', 'vivid_guide', 'vivid_wait_jobs', 'vivid_ask_advisor']);
const FILE_WRITE = new Set(['Write', 'Edit', 'NotebookEdit', 'write_file', 'edit_file']);
const SHELL = new Set(['Bash', 'run_command']);

/**
 * Same rules for both engines. null = run it; otherwise the reason shown on the approval card.
 * Reading anywhere is free; writing inside the project folder is free, outside it asks;
 * every shell command asks; VIVID tools ask when they spend credits (setting).
 */
function approvalReason(tool: string, input: Record<string, unknown>, dir: string): string | null | 'deny' {
  const name = bare(tool);
  if (FILE_READ.has(name)) return null;
  // Handing work to the executor is free in itself: each of its calls passes through here again.
  if (name === 'Agent') return null;
  // Trash is recoverable; outside the project it still asks, like any write there.
  if (name === 'trash_file') {
    const paths = (Array.isArray(input.paths) ? input.paths : [input.paths]).filter((p): p is string => typeof p === 'string');
    return paths.every((p) => isInside(dir, resolveIn(dir, p))) ? null : 'Sposta nel Cestino file fuori dalla cartella del progetto';
  }
  if (name === 'restore_file') return typeof input.path !== 'string' || isInside(dir, resolveIn(dir, input.path)) ? null : 'Ripristina un file fuori dalla cartella del progetto';
  if (name === 'move_file') {
    return isInside(dir, resolveIn(dir, input.from)) && isInside(dir, resolveIn(dir, input.to)) ? null : 'Sposta file fuori dalla cartella del progetto';
  }
  if (FILE_WRITE.has(name)) {
    const target = resolveIn(dir, input.file_path ?? input.path ?? input.notebook_path);
    return isInside(dir, target) ? null : 'Scrive fuori dalla cartella del progetto';
  }
  if (SHELL.has(name)) {
    // Automatic mode: ordinary commands go ahead; the ones that can do harm outside the project still ask.
    if (getSettings().confirmSpend) return SHELL_REASON;
    const risk = shellRisk(String(input.command ?? ''), dir);
    return risk ? `Comando da terminale: ${risk}` : null;
  }
  if (name.startsWith('vivid_')) return !getSettings().confirmSpend || FREE.has(name) ? null : SPEND;
  // Offline editing: free, no network; only the files it writes must stay in the project folder.
  if (isTimelineTool(name)) {
    const targets = [input.project, input.output].filter((v) => typeof v === 'string' && v).map((v) => resolveIn(dir, v));
    return targets.every((t) => isInside(dir, t)) ? null : 'Scrive fuori dalla cartella del progetto';
  }
  return 'deny';
}

/** Refused in every mode, before any approval: deleting from the terminal (trash_file instead). */
export function refusal(tool: string, input: Record<string, unknown>, dir: string): string | null {
  return SHELL.has(bare(tool)) && deletesFiles(String(input.command ?? ''), dir) ? DELETE_REFUSAL : null;
}

/** vivid-mcp bundled with the app; VDESK_MCP_PATH points to a local checkout (dist/index.js) for development. */
function bundledMcp(): string | undefined {
  try { return join(dirname(createRequire(import.meta.url).resolve('vivid-mcp/package.json')), 'dist', 'index.js'); } catch { return undefined; }
}
export function vividStdio(): StdioConfig {
  const key = getVividKey();
  // The whole environment: on Windows Node needs SystemRoot, APPDATA and friends.
  const env: Record<string, string> = {
    ...(Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && k !== 'ELECTRON_RUN_AS_NODE')) as Record<string, string>),
    PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',
    HOME: process.env.HOME ?? homedir(),
    VIVID_API_URL: getSettings().apiUrl,
    ...(key ? { VIVID_API_KEY: key } : {}),
  };
  const local = process.env.VDESK_MCP_PATH ?? bundledMcp();
  if (local && existsSync(local)) {
    // Electron's own binary runs as plain Node: no dependency on the user's PATH when launched from the Dock.
    return { command: process.execPath, args: [local], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
  }
  return { command: 'npx', args: ['-y', 'vivid-mcp@latest'], env };
}
const vividServer = (): McpServerConfig => ({ type: 'stdio', ...vividStdio(), timeout: 10 * 60_000 });

/** Claude Code on Windows runs its Bash tool through Git Bash (Git for Windows). */
function gitBash(): string | undefined {
  if (process.platform !== 'win32') return undefined;
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean) as string[];
  return [process.env.CLAUDE_CODE_GIT_BASH_PATH, ...pf.map((d) => join(d, 'Git', 'bin', 'bash.exe'))].find((p) => p && existsSync(p));
}

/** Attached images, downscaled, for the VIVID engine (the Claude engine reads them with Read). */
function imageParts(paths: string[]): ChatPart[] {
  const out: ChatPart[] = [];
  let n = 0;
  for (const p of paths) {
    if (n >= 6) break;
    if (!/\.(png|jpe?g|webp|gif)$/i.test(p)) continue;
    const img = nativeImage.createFromPath(p);
    if (img.isEmpty()) continue;
    const { width, height } = img.getSize();
    const small = width > 1024 || height > 1024 ? img.resize(width >= height ? { width: 1024 } : { height: 1024 }) : img;
    // The label ties each image to its real path: without it some providers (Grok) show the model
    // their own sandbox names (/home/workdir/attachments/…) and the model passes those to the tools.
    out.push({ type: 'text', text: `(allegato: ${p})` }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}` } });
    n++;
  }
  return out;
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : b && typeof b === 'object' && (b as { type?: string }).type === 'image' ? '[immagine]' : '')).join('\n');
  }
  return '';
}

export interface PendingPermission { requestId: string; tool: string; input: unknown; reason: string; project?: string; spent?: number | null }
interface Running {
  abort: AbortController;
  pending: Map<string, PendingPermission & { resolve: (ok: boolean) => void }>;
  /** "Per questo turno": spending calls of this turn go ahead without asking; the next turn asks again. */
  spendOk?: boolean;
}
const running = new Map<string, Running>();

/**
 * One approval of a running turn. Spending calls are already approved when the user said
 * "Per questo turno" earlier in the same turn. onWait gets the request once it is pending.
 */
function waitApproval(run: Running, p: Omit<PendingPermission, 'requestId'>, onWait?: (requestId: string) => void): Promise<boolean> {
  if (run.spendOk && isSpendReason(p.reason)) return Promise.resolve(true);
  const requestId = randomUUID();
  const answered = new Promise<boolean>((resolve) => {
    run.pending.set(requestId, { ...p, requestId, resolve });
    run.abort.signal.addEventListener('abort', () => resolve(false), { once: true });
  });
  onWait?.(requestId);
  return answered;
}

export const isBusy = (slug: string) => running.has(slug);
export function stop(slug: string) { running.get(slug)?.abort.abort(); }
/**
 * scope 'turn' ("Per questo turno"): yes to this call and to every spending call of the same turn,
 * the ones already waiting in this project included. Other projects and later turns still ask.
 */
export function answerPermission(slug: string, requestId: string, ok: boolean, scope?: 'once' | 'turn') {
  const r = running.get(slug);
  const p = r?.pending.get(requestId);
  if (!p) return;
  r!.pending.delete(requestId); p.resolve(ok);
  if (ok && scope === 'turn' && isSpendReason(p.reason)) {
    r!.spendOk = true;
    for (const q of [...r!.pending.values()]) if (isSpendReason(q.reason)) { r!.pending.delete(q.requestId); q.resolve(true); }
  }
}
/**
 * Automatic mode switched on mid-turn: the spending calls already waiting in THIS project go ahead.
 * Requests waiting in other projects stay where they are (0.6.4 approved them all with one click):
 * the user said yes to the chat in front of them, not to work they cannot see.
 */
export function approvePendingSpend(slug: string): number {
  const r = running.get(slug);
  if (!r) return 0;
  let n = 0;
  const dir = projectDir(slug);
  for (const p of [...r.pending.values()]) {
    // A terminal command waiting for "Procedi" goes ahead too, unless automatic mode would still ask for it.
    const goes = p.reason === SPEND || (p.reason === SHELL_REASON && !shellRisk(String((p.input as { command?: unknown })?.command ?? ''), dir));
    if (goes) { r.pending.delete(p.requestId); p.resolve(true); n++; }
  }
  return n;
}
/**
 * Smoke test only (no model, no credits): a project waiting for one approval, as a running turn
 * would be. done() takes the project out of the running set again.
 */
export function holdApprovalForTest(slug: string, reason: string): { answer: Promise<boolean>; requestId?: string; done: () => void } {
  let r = running.get(slug);
  if (!r) { r = { abort: new AbortController(), pending: new Map() }; running.set(slug, r); }
  const run = r;
  let requestId: string | undefined;
  const answer = waitApproval(run, { tool: 'vivid_generate_video', input: {}, reason }, (id) => { requestId = id; });
  return { answer, requestId, done: () => { if (running.get(slug) === run) running.delete(slug); } };
}
export const SPEND_REASON = SPEND;
export const BLIND_REASON = BLIND;
/** Approvals still waiting: the window shows them again when the project is reopened or the page reloads. */
export function pendingPermissions(slug: string): PendingPermission[] {
  return [...(running.get(slug)?.pending.values() ?? [])].map(({ requestId, tool, input, reason, project, spent }) => ({ requestId, tool, input, reason, project, spent }));
}

export async function send(project: Project, text: string, attachments: string[], emit: (e: AgentEvent) => void): Promise<void> {
  const slug = project.slug;
  if (running.has(slug)) throw new Error('Il progetto sta già lavorando');
  const settings = getSettings();
  const dir = projectDir(slug);
  const run: Running = { abort: new AbortController(), pending: new Map() };
  running.set(slug, run);

  const push = (item: ChatItem) => {
    const i = project.items.findIndex((x) => x.id === item.id);
    if (i >= 0) project.items[i] = item; else project.items.push(item);
    emit({ type: 'item', slug, item });
  };

  push({ kind: 'user', id: randomUUID(), text, attachments, at: Date.now() });
  saveProject(project);
  emit({ type: 'busy', slug, busy: true });

  if (!getVividKey()) {
    push({ kind: 'error', id: randomUUID(), text: 'Manca la API key VIVID: aprila da Impostazioni (vk_… da vividai.tv/settings).' });
    running.delete(slug); saveProject(project); emit({ type: 'busy', slug, busy: false });
    return;
  }

  const engine = engineOf(settings.model);
  // A context belongs to one engine: switching family starts a fresh one, primed with the visible chat.
  let recap = '';
  if (project.engine && project.engine !== engine && (project.sessionId || project.llmHistory?.length)) {
    recap = transcript(project.items.slice(0, -1));
    project.sessionId = undefined; project.llmHistory = undefined;
  }
  project.engine = engine;
  // The safety copies of this turn go in one folder (safety.ts).
  beginTurn(dir);
  const fresh = engine === 'claude' ? !project.sessionId : !project.llmHistory?.length;
  const prompt = [
    fresh ? projectContext(project.name, dir) : '',
    recap ? `<conversazione_precedente note="con un altro modello; continua da qui">\n${recap}\n</conversazione_precedente>` : '',
    text,
    attachments.length ? `<allegati>\n${attachments.map((p) => `- ${p}`).join('\n')}\n</allegati>` : '',
  ].filter(Boolean).join('\n\n');

  const ask = async (tool: string, input: unknown, reason: string): Promise<boolean> => {
    // The card says which project asks and what the turn has spent so far (the cap's own reading).
    const info = { tool: bare(tool), input, reason, project: project.name, spent: budget.spent };
    const row = [...project.items].reverse().find((x) => x.kind === 'tool' && x.status === 'running' && x.name === bare(tool));
    const ok = await waitApproval(run, info, (requestId) => {
      // The call's row says "in attesa della tua conferma", not "in corso", until the user answers.
      if (row) push({ ...row, status: 'waiting' } as ChatItem);
      emit({ type: 'permission', slug, requestId, ...info });
    });
    const cur = row && project.items.find((x) => x.id === row.id);
    if (ok && cur?.kind === 'tool' && cur.status === 'waiting') push({ ...cur, status: 'running' });
    return ok;
  };
  const startedAt = Date.now();
  const budget = turnBudget(settings.turnCreditCap, ask, () => vividBalance(settings.apiUrl, getVividKey()));

  if (engine === 'vivid') {
    await runVivid(project, prompt, attachments, { run, push, emit, ask, dir, startedAt, budget });
    return;
  }

  const canUseTool: CanUseTool = async (toolName, input) => {
    const refused = refusal(toolName, input, dir);
    if (refused) return { behavior: 'deny', message: refused };
    let reason = approvalReason(toolName, input, dir);
    if (reason === 'deny') return { behavior: 'deny', message: 'In VIVID Desk ci sono solo i tool VIVID, i file della cartella e il terminale.' };
    if (spends(toolName) && !(await budget.check())) return { behavior: 'deny', message: `${CAP_DENIED} Chiudi il turno dicendo cosa resta da fare.` };
    if (reason === null && spends(toolName) && budget.blind) reason = BLIND;
    if (reason === null || (await ask(toolName, input, reason))) { protect(toolName, input, dir); return { behavior: 'allow', updatedInput: input }; }
    return { behavior: 'deny', message: "L'utente non ha approvato questa chiamata. Non riprovarla: chiedi cosa cambiare." };
  };

  const anthropicKey = getAnthropicKey();
  if (!anthropicKey && !settings.claudeLogin) {
    push({ kind: 'error', id: randomUUID(), text: 'Per i modelli Claude serve una API key Anthropic (Impostazioni). In alternativa scegli un modello VIVID, pagato in crediti.' });
    running.delete(slug); saveProject(project); emit({ type: 'busy', slug, busy: false });
    return;
  }
  const bash = gitBash();
  const tools = new Map<string, Extract<ChatItem, { kind: 'tool' }>>();
  let textItem: Extract<ChatItem, { kind: 'text' }> | null = null;

  const executor = executorFor(settings.model, settings.executor);
  try {
    const q = query({
      prompt,
      options: {
        model: settings.model,
        effort: settings.effort,
        cwd: dir,
        systemPrompt: systemPrompt('claude', false, !!executor),
        tools: ['Read', 'Glob', 'Grep', 'Write', 'Edit', ...(process.platform !== 'win32' || bash ? ['Bash'] : []), ...(executor ? ['Agent'] : [])],
        ...(executor ? { agents: { esecutore: executorAgent(executor) } } : {}),
        mcpServers: { vivid: vividServer(), desk: deskServer(dir, run.abort.signal, vividStdio()) },
        // Only vivid: no ~/.claude settings, no .mcp.json, no claude.ai connectors (they were ~60k tokens a turn).
        settingSources: [],
        strictMcpConfig: true,
        settings: { disableClaudeAiConnectors: true },
        includePartialMessages: true,
        resume: project.sessionId,
        abortController: run.abort,
        canUseTool,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: undefined,
          CLAUDE_AGENT_SDK_CLIENT_APP: `vivid-desk/${app.getVersion()}`,
          ...(bash ? { CLAUDE_CODE_GIT_BASH_PATH: bash } : {}),
          ...(anthropicKey ? { ANTHROPIC_API_KEY: anthropicKey } : {}),
          // With an API key the cache lives 5 minutes: every pause longer than that (reading a result,
          // a video rendering) rewrote the whole context at 1.25x. ciao, 15/12: 4.1M tokens rewritten,
          // two thirds of the bill; with 1 hour the same session costs about half.
          CLAUDE_CODE_PROMPT_CACHE_TTL: '1h',
          // Every step rereads the whole context: ciao reached 340k tokens (about $5 to reload it, $0.25
          // a step). Past ~150k the SDK summarises the conversation and goes on from the summary.
          CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(COMPACT_WINDOW),
          // The Agent tool brings the SDK's own subagents too (general-purpose, Explore, Plan…), which
          // run on the director's model: only the executor is offered.
          ...(executor ? { CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1' } : {}),
        },
      },
    });

    for await (const m of q as AsyncIterable<SDKMessage>) {
      if (m.type === 'system' && m.subtype === 'compact_boundary') {
        console.log(`vivid-desk: conversazione riassunta (${JSON.stringify((m as { compact_metadata?: unknown }).compact_metadata ?? {})})`);
        continue;
      }
      if (m.type === 'system' && m.subtype === 'init') {
        project.sessionId = m.session_id;
        const bad = m.mcp_servers.find((s) => s.name === 'vivid' && s.status !== 'connected');
        if (bad) push({ kind: 'error', id: randomUUID(), text: `vivid-mcp non si è collegato (${bad.status}).` });
        continue;
      }
      if (m.type === 'stream_event') {
        if (m.parent_tool_use_id) continue;
        const ev = m.event;
        if (ev.type === 'content_block_start' && ev.content_block.type === 'text') {
          textItem = { kind: 'text', id: randomUUID(), text: '' };
          push(textItem);
        } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta' && textItem) {
          textItem.text += ev.delta.text;
          emit({ type: 'delta', slug, id: textItem.id, text: ev.delta.text });
        } else if (ev.type === 'content_block_stop' && textItem) {
          push(textItem);
          textItem = null;
        }
        continue;
      }
      if (m.type === 'assistant') {
        // The executor's text stays with it (the director reports), but its tool calls are shown:
        // generations, downloads and renders must reach Risultati whoever started them.
        if (m.error && !m.parent_tool_use_id) push({ kind: 'error', id: randomUUID(), text: `Errore del modello: ${m.error}` });
        for (const b of m.message.content) {
          if (b.type === 'tool_use') {
            const item = { kind: 'tool' as const, id: b.id, name: bare(b.name), input: b.input, status: 'running' as const };
            tools.set(b.id, item);
            push(item);
          }
        }
        continue;
      }
      if (m.type === 'user') {
        const content = m.message.content;
        if (!Array.isArray(content)) continue;
        for (const b of content) {
          if (b.type !== 'tool_result') continue;
          const item = tools.get(b.tool_use_id);
          if (!item) continue;
          const out = toolResultText(b.content);
          const denied = !!b.is_error && /non ha approvato/.test(out);
          finishTool(project, push, emit, item, denied ? 'denied' : b.is_error ? 'error' : 'done', out);
        }
        continue;
      }
      if (m.type === 'result') {
        project.sessionId = m.session_id;
        if (m.subtype !== 'success') {
          const errs = 'errors' in m && Array.isArray(m.errors) ? m.errors.join('; ') : m.subtype;
          push({ kind: 'error', id: randomUUID(), text: `Il turno si è fermato: ${errs}` });
        }
        if (process.env.VDESK_TEST_PROMPT) console.log('usage', JSON.stringify({ usage: m.usage, modelUsage: (m as { modelUsage?: unknown }).modelUsage }));
        const turnUsd = turnCost(project, m.session_id, m.total_cost_usd ?? 0);
        project.costUsd += turnUsd;
        // Every model the turn really used (the director, the executor, Haiku for small chores):
        // modelUsage keys carry ids like claude-sonnet-5-5-20261101 or claude-fable-5-2[1m].
        const used = Object.keys((m as { modelUsage?: Record<string, unknown> }).modelUsage ?? {})
          .map((id) => id.replace(/\[.*\]$/, '').replace(/-\d{8}$/, ''));
        const models = [settings.model, ...used].filter((id, i, a) => a.indexOf(id) === i);
        push({ kind: 'turn', id: randomUUID(), costUsd: turnUsd, durationMs: m.duration_ms ?? 0, model: settings.model, ...(models.length > 1 ? { models } : {}) });
        emit({ type: 'cost', slug, costUsd: project.costUsd, credits: project.credits ?? 0, jobCredits: jobTotal(project) });
      }
    }
  } catch (err) {
    if (run.abort.signal.aborted) push({ kind: 'error', id: randomUUID(), text: 'Interrotto.' });
    else push({ kind: 'error', id: randomUUID(), text: err instanceof Error ? err.message : String(err) });
  } finally {
    for (const t of tools.values()) {
      const cur = project.items.find((x) => x.id === t.id);
      if (cur && cur.kind === 'tool' && (cur.status === 'running' || cur.status === 'waiting')) push({ ...cur, status: 'error', output: cur.output ?? 'Interrotto prima del risultato.' });
    }
    running.delete(slug);
    saveProject(project);
    emit({ type: 'busy', slug, busy: false });
  }
}

/** Context size (tokens) the Claude engine summarises near; VDESK_COMPACT_WINDOW overrides (SDK minimum 100k). */
export const COMPACT_WINDOW = Math.max(100_000, Number(process.env.VDESK_COMPACT_WINDOW) || 160_000);

/** Only a cheaper model helps: with Haiku (or Sonnet directing Sonnet) the model does everything itself. */
export function executorFor(model: string, executor: string): string {
  const tier = (m: string) => (/haiku/.test(m) ? 0 : /sonnet/.test(m) ? 1 : 2);
  return executor && tier(executor) < tier(model) ? executor : '';
}

/**
 * The director (the chosen model) keeps the brief, the creative choices, the prompts and the
 * judgement of results; the routine steps go to a cheaper model with a context of its own, so they
 * do not reread the whole conversation at the director's price on every step.
 */
function executorAgent(model: string) {
  return {
    description: 'Executor for routine, mechanical multi-step work in the project: waiting for VIVID jobs, downloading and uploading files, transcriptions, organising and renaming files, assembling and rendering a timeline from exact commands, batches of the same call with given prompts. It does not see the conversation: give it a self-contained brief.',
    model,
    effort: 'medium' as const,
    // The cloud editor's schemas are ~50k characters each: the executor works on the local timeline.
    disallowedTools: ['Agent', 'mcp__vivid__vivid_create_editor_project', 'mcp__vivid__vivid_edit_timeline', 'mcp__vivid__vivid_get_editor_project'],
    prompt: `You are the executor of VIVID Desk, a desktop studio for e-commerce content. A director model hands you one task at a time with a brief. Do exactly what the brief says, with the tools you have, in the project folder named in the brief.
- Do not make creative choices the brief did not make (prompts, models, looks, shots). If something is missing or a call fails twice, stop and report it.
- Generation is asynchronous: after starting jobs call mcp__desk__vivid_wait_jobs ONCE with every jobId (it waits for you, free). Never poll vivid_job_status in a loop.
- Every generation costs credits: run only the ones in the brief. A denied call is not retried.
- VIVID is reached only through its tools. Never look for keys or tokens, never read environment variables, never call the VIVID API with curl. Never read or edit .vivid-desk.json.
- Do not read images unless the brief asks: the director judges the results.
- Finish with a short report in Italian: what you did, the files written (paths), jobIds and assetIds, credits spent, anything that went wrong. No URLs unless asked.`,
  };
}

/**
 * The SDK's total_cost_usd covers the whole session, resumed turns included (0.7.1 added those
 * totals up: $285.57 shown for $48.74 spent). This turn's cost is the total minus the last one
 * seen for the same session.
 */
export function turnCost(project: Project, sessionId: string, total: number): number {
  const prev = project.claudeSession?.id === sessionId ? project.claudeSession.usd : 0;
  project.claudeSession = { id: sessionId, usd: total };
  return Math.max(0, Math.round((total - prev) * 1e6) / 1e6);
}

type ToolItem = Extract<ChatItem, { kind: 'tool' }>;

/** Final state of a tool row, plus the media previews its result links to. */
function finishTool(project: Project, push: (i: ChatItem) => void, emit: (e: AgentEvent) => void, item: ToolItem, status: ToolItem['status'], out: string) {
  const next: ToolItem = { ...item, status, output: out.slice(0, 20_000) };
  push(next);
  const name = bare(item.name);
  // What each generation cost, from the job status (one entry per job however often it is polled).
  if (status === 'done' && (name === 'vivid_job_status' || name === 'vivid_wait_jobs')) {
    const found = jobCredits(out);
    if (Object.keys(found).length) {
      project.jobCredits = { ...project.jobCredits, ...found };
      saveProject(project);
      emit({ type: 'cost', slug: project.slug, costUsd: project.costUsd, credits: project.credits ?? 0, jobCredits: jobTotal(project) });
    }
  }
  // A finished offline render: the MP4 is already in 07-montaggio/, show it with the results.
  if (status === 'done' && bare(item.name) === 'timeline_render') {
    const path = /^Video pronto: (.+)$/m.exec(out)?.[1]?.trim();
    if (path) { push({ ...next, media: [{ url: '', kind: 'video', path, tool: 'timeline_render' }] }); saveProject(project); }
    return;
  }
  if (status !== 'done' || !item.name.startsWith('vivid_') || !showsResults(item.name)) return;
  // vivid_wait_jobs carries the job_status answer of every job it waited for.
  const as = name === 'vivid_wait_jobs' ? 'vivid_job_status' : item.name;
  const found = extractMedia(as, out);
  if (!found.length) return;
  void Promise.all(found.map(resolveKind)).then(async (media) => {
    const shown = media.filter((x) => x.kind !== 'file' || !!x.path);
    push({ ...next, media: shown });
    saveProject(project);
    // New results also land in 05-lavorazione/, so the folder is the full record of the work.
    if (producesResults(name)) await downloadResults(project, next.id, push);
  });
}

const failText = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  return /^download (\d+)/.test(m) ? `Il server ha risposto ${m.slice(9)}` : /timeout|aborted/i.test(m) ? 'Tempo scaduto' : m;
};
/** Downloads in flight (slug + result): a retry clicked twice does not fetch twice. */
const inFlight = new Set<string>();

/**
 * Copies the results of one tool row into 05-lavorazione/. Each result shows its state: "In download",
 * saved (it has a path) or failed with the reason, and the state is saved with the project, so a
 * failure is still there after a restart (0.6.5 dropped it silently). only = one result (retry).
 */
export async function downloadResults(project: Project, itemId: string, push: (i: ChatItem) => void, only?: string): Promise<void> {
  const dir = projectDir(project.slug);
  if (!hasLayout(dir)) return;
  const row = () => project.items.find((x): x is ToolItem => x.id === itemId && x.kind === 'tool');
  const todo = (row()?.media ?? []).filter((m) => m.kind !== 'file' && !m.path && (!only || mediaKey(m) === only) && !inFlight.has(`${project.slug}|${mediaKey(m)}`));
  if (!todo.length) return;
  const update = (key: string, patch: (m: Media) => Media) => {
    const cur = row(); if (!cur?.media) return;
    push({ ...cur, media: cur.media.map((m) => (mediaKey(m) === key ? patch(m) : m)) });
  };
  for (const m of todo) { inFlight.add(`${project.slug}|${mediaKey(m)}`); update(mediaKey(m), (x) => ({ ...x, save: 'saving', saveError: undefined })); }
  saveProject(project);
  const tool = bare(row()?.name ?? 'vivid');
  await Promise.all(todo.map(async (m) => {
    const key = mediaKey(m);
    try {
      const path = await saveResult(project, dir, { ...m, tool: m.tool ?? tool });
      update(key, ({ save: _s, saveError: _e, ...x }) => (path ? { ...x, path } : x));
    } catch (e) {
      update(key, (x) => ({ ...x, save: 'failed', saveError: failText(e) }));
    } finally { inFlight.delete(`${project.slug}|${key}`); }
  }));
  saveProject(project);
}

/**
 * "Riprova download" on one result, in the chat or among the results of an earlier chat.
 * The same asset is fetched again (a fresh link from its id when the old one expired), never regenerated.
 */
export async function retryDownload(project: Project, key: string, emit: (e: AgentEvent) => void): Promise<void> {
  const push = (item: ChatItem) => {
    const i = project.items.findIndex((x) => x.id === item.id);
    if (i >= 0) project.items[i] = item;
    emit({ type: 'item', slug: project.slug, item });
  };
  const row = project.items.find((x) => x.kind === 'tool' && x.media?.some((m) => mediaKey(m) === key));
  if (row) { await downloadResults(project, row.id, push, key); return; }
  const i = project.pastMedia?.findIndex((m) => mediaKey(m) === key) ?? -1;
  if (i < 0 || inFlight.has(`${project.slug}|${key}`)) return;
  const m = project.pastMedia![i];
  inFlight.add(`${project.slug}|${key}`);
  try {
    const path = await saveResult(project, projectDir(project.slug), m);
    const { save: _s, saveError: _e, ...rest } = m;
    project.pastMedia![i] = path ? { ...rest, path } : rest;
  } catch (e) {
    project.pastMedia![i] = { ...m, save: 'failed', saveError: failText(e) };
  } finally { inFlight.delete(`${project.slug}|${key}`); }
  saveProject(project);
}

/**
 * A project read from disk after a restart: a download that was under way when Desk closed
 * will never finish. It shows as failed, with "Riprova download".
 */
export function markInterrupted(project: Project): void {
  const fix = (m: Media): Media => (m.save === 'saving' && !inFlight.has(`${project.slug}|${mediaKey(m)}`) ? { ...m, save: 'failed', saveError: 'Download interrotto: Desk è stato chiuso prima della fine' } : m);
  for (const it of project.items) if (it.kind === 'tool' && it.media) it.media = it.media.map(fix);
  if (project.pastMedia) project.pastMedia = project.pastMedia.map(fix);
}

interface TurnCtx {
  run: Running; push: (i: ChatItem) => void; emit: (e: AgentEvent) => void;
  ask: (tool: string, input: unknown, reason: string) => Promise<boolean>;
  dir: string; startedAt: number; budget: TurnBudget;
}

/** One turn on a VIVID model (credits), with the app's own tool loop. */
async function runVivid(project: Project, prompt: string, attachments: string[], c: TurnCtx) {
  const slug = project.slug;
  const settings = getSettings();
  const model = settings.model.slice(VIVID_PREFIX.length);
  // The advisor only makes sense for another, VIVID-served model.
  const advisor = settings.advisor.startsWith(VIVID_PREFIX) && settings.advisor !== settings.model ? settings.advisor.slice(VIVID_PREFIX.length) : undefined;
  const images = imageParts(attachments);
  const tools = new Map<string, ToolItem>();
  let credits = 0; let usedModel = model;
  // Work done before a failure stays in the model's memory: "continua" resumes, it does not start over.
  let partial: ChatMessage[] | null = null;
  try {
    project.llmHistory = await runVividTurn({
      apiUrl: settings.apiUrl, apiKey: getVividKey()!, model, effort: settings.effort, advisor,
      dir: c.dir, system: systemPrompt('vivid', !!advisor), mcpConfig: vividStdio(),
      history: project.llmHistory ?? [],
      userContent: images.length ? [{ type: 'text', text: prompt }, ...images] : prompt,
      signal: c.run.abort.signal,
      // Runs after the budget check: an unreadable balance makes an automatic spending call ask.
      approval: (tool, input) => { const r = approvalReason(tool, input, c.dir); return r === 'deny' ? 'Tool fuori dall\'elenco' : r === null && spends(tool) && c.budget.blind ? BLIND : r; },
      ask: c.ask,
      refuse: (tool, input) => refusal(tool, input, c.dir),
      beforeRun: (tool, input) => { protect(tool, input, c.dir); },
      onText: (text) => c.push({ kind: 'text', id: randomUUID(), text }),
      onToolStart: (id, name, input) => { const it: ToolItem = { kind: 'tool', id, name, input, status: 'running' }; tools.set(id, it); c.push(it); },
      onToolEnd: (id, _name, status, out) => { const it = tools.get(id); if (it) finishTool(project, c.push, c.emit, it, status, out); },
      onHistory: (h) => { partial = h; },
      budget: (tool) => (tool === undefined || spends(tool) ? c.budget.check() : Promise.resolve(true)),
      onCompact: () => c.push({ kind: 'text', id: randomUUID(), text: '_(Ho riassunto i turni più vecchi per tenere basso il costo: il lavoro e i file restano.)_' }),
      onStep: (cr, m) => {
        credits += cr; if (m !== advisor) usedModel = m;
        project.credits = (project.credits ?? 0) + cr;
        c.emit({ type: 'cost', slug, costUsd: project.costUsd, credits: project.credits, jobCredits: jobTotal(project) });
        saveProject(project);
      },
    });
    c.push({ kind: 'turn', id: randomUUID(), costUsd: 0, credits: Math.round(credits * 100) / 100, durationMs: Date.now() - c.startedAt, model: `${VIVID_PREFIX}${usedModel}` });
  } catch (err) {
    if (partial) project.llmHistory = closeTurn(partial, c.run.abort.signal.aborted ? 'Interrotto dall\'utente.' : `Errore: ${err instanceof Error ? err.message : String(err)}`);
    if (c.run.abort.signal.aborted) c.push({ kind: 'error', id: randomUUID(), text: 'Interrotto.' });
    else c.push({ kind: 'error', id: randomUUID(), text: err instanceof Error ? err.message : String(err) });
  } finally {
    for (const t of tools.values()) {
      const cur = project.items.find((x) => x.id === t.id);
      if (cur && cur.kind === 'tool' && (cur.status === 'running' || cur.status === 'waiting')) c.push({ ...cur, status: 'error', output: 'Interrotto prima del risultato.' });
    }
    running.delete(slug);
    saveProject(project);
    c.emit({ type: 'busy', slug, busy: false });
  }
}

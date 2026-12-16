import { app } from 'electron';
import { CAP_DENIED, CAP_STOP } from './turn-budget';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { LOCAL_TOOLS, runLocalTool } from './local-tools';
import { TIMELINE_TOOLS, isTimelineTool, runTimelineTool } from './timeline-tools';
import { GUIDES, readGuide } from './prompt';

/**
 * The VIVID engine: the app runs the agent loop itself on VIVID's
 * /api/ai/chat (Grok, GPT, Gemini, Kimi, Claude via VIVID, billed in credits)
 * and executes the tools: vivid-mcp over stdio + the local file/shell tools.
 */

export interface ChatToolCall { id: string; name: string; arguments: Record<string, unknown> }
export type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export interface ChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | ChatPart[]; toolCalls?: ChatToolCall[]; toolCallId?: string }
interface ToolDef { name: string; description: string; parameters: Record<string, unknown> }

/* ---------- vivid-mcp client (one per app, restarted when its config changes) ---------- */

export interface StdioConfig { command: string; args: string[]; env: Record<string, string> }
interface McpTool { name: string; description?: string; inputSchema: Record<string, unknown> }
let conn: { sig: string; ready: Promise<{ client: Client; tools: McpTool[] }> } | null = null;

async function mcp(cfg: StdioConfig) {
  const sig = JSON.stringify(cfg);
  if (conn && conn.sig !== sig) { void conn.ready.then(({ client }) => client.close()).catch(() => {}); conn = null; }
  if (!conn) {
    const ready = (async () => {
      const client = new Client({ name: 'vivid-desk', version: '0.2.0' });
      await client.connect(new StdioClientTransport({ command: cfg.command, args: cfg.args, env: cfg.env, stderr: 'ignore' }));
      client.onclose = () => { if (conn?.ready === ready) conn = null; };
      const { tools } = await client.listTools();
      return { client, tools: tools as McpTool[] };
    })();
    conn = { sig, ready };
    ready.catch(() => { if (conn?.ready === ready) conn = null; });
  }
  return conn.ready;
}

/** One vivid-mcp call as text, outside a model loop (the Claude engine's vivid_wait_jobs). */
export async function callVividText(cfg: StdioConfig, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
  const { client } = await mcp(cfg);
  const r = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 2 * 60_000 });
  return ((r.content ?? []) as Array<{ type: string; text?: string }>).map((p) => (p.type === 'text' ? p.text ?? '' : '')).join('\n');
}

/** The vivid_wait_jobs definition, shared by both engines. */
export const WAIT_JOBS_DESCRIPTION = 'Wait until VIVID jobs finish, then return their final status (free). Pass every jobId you started (vivid_job_status ids) and/or renderJobIds (vivid_render_project). The app polls for you: call this ONCE after starting the jobs instead of calling vivid_job_status again and again.';

/**
 * What goes out on every step is paid on every step, so the tool list is kept short:
 * the everyday tools travel with their full schema, every other one as a one-line stub
 * (name + first sentence). The model loads a stub with vivid_tool_schema; from then on
 * that tool travels in full for the rest of the conversation.
 */
const CORE = new Set([
  'vivid_whoami', 'vivid_list_models', 'vivid_generate_image', 'vivid_generate_video', 'vivid_job_status',
  'vivid_upload_file', 'vivid_list_assets', 'vivid_get_asset',
]);
const firstSentence = (d: string) => { const p = d.split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim(); const m = p.match(/^.{20,220}?[.!?](\s|$)/); return (m ? m[0] : p.slice(0, 220)).trim(); };
const STUB_PARAMS = { type: 'object', properties: {}, additionalProperties: true };

/** Tools the model already loaded with vivid_tool_schema in this conversation. */
function loadedTools(history: ChatMessage[]): Set<string> {
  const out = new Set<string>();
  for (const m of history) for (const c of m.toolCalls ?? []) if (c.name === 'vivid_tool_schema' && typeof c.arguments?.name === 'string') out.add(c.arguments.name);
  return out;
}

function toolDefs(tools: McpTool[], loaded: Set<string>, advisor = false): ToolDef[] {
  const defs: ToolDef[] = tools.map((t) => {
    if (CORE.has(t.name) || loaded.has(t.name)) return { name: t.name, description: t.description ?? '', parameters: t.inputSchema };
    return { name: t.name, description: `${firstSentence(t.description ?? '')} [Call vivid_tool_schema first.]`, parameters: STUB_PARAMS };
  });
  defs.push(
    {
      name: 'vivid_tool_schema',
      description: 'Full description and parameters of a VIVID tool marked "Call vivid_tool_schema first" (free). Call it once per tool, then call the tool.',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    },
    {
      name: 'vivid_wait_jobs',
      description: WAIT_JOBS_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          jobIds: { type: 'array', items: { type: 'string' } },
          renderJobIds: { type: 'array', items: { type: 'string' } },
          maxMinutes: { type: 'number', description: 'Give up after this many minutes (default 10, max 20) and return the current status.' },
        },
      },
    },
    {
      name: 'vivid_guide',
      description: `How-to guide of the VIVID skill for one area (free): ${GUIDES.join(', ')}.`,
      parameters: { type: 'object', properties: { topic: { type: 'string', enum: [...GUIDES] } }, required: ['topic'] },
    },
  );
  if (advisor) {
    defs.push({
      name: 'vivid_ask_advisor',
      description: 'Ask the senior art director (a stronger model) for a decision or a judgement. It sees this conversation and the latest photos; returns concrete advice. Costs a little: use it for creative and costly decisions, not routine steps.',
      parameters: { type: 'object', properties: { question: { type: 'string', description: 'One self-contained question: what you need decided and the options you see.' } }, required: ['question'] },
    });
  }
  return defs;
}

/* ---------- context: keep it small, summarize when it grows ---------- */

const OLD_TOOL_CHARS = 1200;
/** Start of the current turn: the last user message written by the user (not tool images). */
const turnStart = (h: ChatMessage[]) => { for (let i = h.length - 1; i >= 0; i--) if (h[i].role === 'user' && (typeof h[i].content === 'string' || (h[i].content as ChatPart[]).some((p) => p.type === 'text' && !p.text.startsWith('(immagine letta')))) return i; return 0; };

/**
 * Before the current turn, tool output and images are history: long results shrink to their
 * head (the model can call the tool again), images become a note. Cheap and lossless enough.
 */
function slim(history: ChatMessage[]): ChatMessage[] {
  const cut = turnStart(history);
  return history.map((m, i) => {
    if (i >= cut) return m;
    if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > OLD_TOOL_CHARS) return { ...m, content: `${m.content.slice(0, OLD_TOOL_CHARS)}\n… (risultato accorciato: richiama il tool se ti serve tutto)` };
    if (Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')) return { ...m, content: m.content.map((p) => (p.type === 'image_url' ? { type: 'text' as const, text: '[immagine già vista]' } : p)) };
    return m;
  });
}

/**
 * Inside one turn the model can read many photos (read_file, attachments): each is a base64
 * JPEG of 100–250k characters (but only ~1k tokens), and /api/ai/chat refuses requests over
 * 900k characters. Before every call the newest images stay whole up to IMAGE_CHARS, older
 * ones become a note (the model can read the file again).
 *
 * What made steps expensive (progetto-04-dic-3, 04/12: ~190k input tokens, ~23 credits a
 * step) was text: two vivid_tool_schema results of 40k characters and timeline JSON of 5–9k
 * per edit, all carried to the end of a 50-step turn. So inside the turn too, a tool result
 * older than the last KEEP_STEPS model steps shrinks to its head, and a vivid_tool_schema
 * result shrinks as soon as it has been read: from then on the full schema travels in the
 * tool list anyway.
 */
const IMAGE_CHARS = 600_000;
const REQUEST_CHARS = 800_000;
const KEEP_STEPS = 3;
const TURN_TOOL_CHARS = 2000;
export function fitTurn(history: ChatMessage[]): ChatMessage[] {
  let budget = IMAGE_CHARS;
  const out = [...history];
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (!Array.isArray(m.content) || !m.content.some((p) => p.type === 'image_url')) continue;
    out[i] = {
      ...m,
      content: [...m.content].reverse().map((p) => {
        if (p.type !== 'image_url') return p;
        if (p.image_url.url.length <= budget) { budget -= p.image_url.url.length; return p; }
        budget = 0;
        return { type: 'text' as const, text: '[immagine già vista più sopra: usa quello che ne hai scritto; rileggila con read_file solo se ti serve un dettaglio]' };
      }).reverse(),
    };
  }
  const nameOf = new Map<string, string>();
  for (const m of out) for (const c of m.toolCalls ?? []) nameOf.set(c.id, c.name);
  const steps = out.map((m, i) => (m.role === 'assistant' ? i : -1)).filter((i) => i >= 0);
  const lastStep = steps.at(-1) ?? -1;
  const keepFrom = steps.length > KEEP_STEPS ? steps[steps.length - KEEP_STEPS] : 0;
  for (let i = 0; i < out.length; i++) {
    const m = out[i];
    if (m.role !== 'tool' || typeof m.content !== 'string') continue;
    const name = nameOf.get(m.toolCallId ?? '') ?? '';
    if (name === 'vivid_tool_schema' && i < lastStep && m.content.length > 300 && !m.content.startsWith('Tool sconosciuto')) {
      const tool = m.content.match(/"name":"([^"]+)"/)?.[1] ?? 'il tool';
      out[i] = { ...m, content: `Schema di ${tool} letto: da qui in poi la descrizione completa e i parametri sono nella lista dei tool.` };
    } else if (i < keepFrom && m.content.length > TURN_TOOL_CHARS) {
      out[i] = { ...m, content: `${m.content.slice(0, OLD_TOOL_CHARS)}\n… (risultato accorciato: richiama il tool se ti serve tutto)` };
    }
  }
  if (JSON.stringify(out).length <= REQUEST_CHARS) return out;
  return out.map((m, i) => (i < out.length - 2 && m.role === 'tool' && typeof m.content === 'string' && m.content.length > OLD_TOOL_CHARS ? { ...m, content: `${m.content.slice(0, OLD_TOOL_CHARS)}\n… (accorciato)` } : m));
}

/** A turn that failed half way, made valid history: its tool results stay, an assistant note closes it. */
export function closeTurn(history: ChatMessage[], reason: string): ChatMessage[] {
  // Stopped while a call waited for approval or ran: every tool call needs its result, or the next request is refused.
  const answered = new Set(history.filter((m) => m.role === 'tool').map((m) => m.toolCallId));
  const out: ChatMessage[] = [];
  for (const m of history) {
    out.push(m);
    for (const c of m.role === 'assistant' ? m.toolCalls ?? [] : []) {
      if (!answered.has(c.id)) out.push({ role: 'tool', toolCallId: c.id, content: 'Interrotto prima del risultato: la chiamata potrebbe non essere partita. Controlla con vivid_list_jobs prima di rifarla.' });
    }
  }
  return [...out, { role: 'assistant', content: `(Turno interrotto prima della fine. ${reason} Il lavoro fatto sopra resta valido: se l'utente dice "continua", riprendi da qui senza rifarlo.)` }];
}

/** Above this size (≈ 25k tokens) the older turns are replaced by a summary written by the same model. */
const SUMMARY_AT = Number(process.env.VDESK_SUMMARY_AT ?? 100_000);
const KEEP_TURNS = 2;
const HARD_CHARS = 600_000;

function render(m: ChatMessage): string {
  const body = typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '[immagine]')).join('\n');
  const calls = (m.toolCalls ?? []).map((c) => `→ ${c.name}(${JSON.stringify(c.arguments).slice(0, 300)})`).join('\n');
  const who = m.role === 'tool' ? 'RISULTATO TOOL' : m.role === 'assistant' ? 'ASSISTENTE' : 'UTENTE';
  return `${who}: ${body.slice(0, 3000)}${calls ? `\n${calls}` : ''}`;
}

export interface Compacted { history: ChatMessage[]; credits: number; summarized: boolean }

/** Autocompact: summary of every turn but the last KEEP_TURNS, when the history is past SUMMARY_AT. */
export async function compactHistory(history: ChatMessage[], call: (messages: ChatMessage[]) => Promise<{ text: string; credits: number }>): Promise<Compacted> {
  history = slim(history);
  if (JSON.stringify(history).length <= SUMMARY_AT) return { history, credits: 0, summarized: false };
  const starts = history.map((m, i) => (m.role === 'user' && typeof m.content === 'string' ? i : -1)).filter((i) => i >= 0);
  const keepFrom = starts.length > KEEP_TURNS ? starts[starts.length - KEEP_TURNS] : -1;
  if (keepFrom > 0) {
    try {
      const old = history.slice(0, keepFrom).map(render).join('\n\n').slice(-200_000);
      const { text, credits } = await call([
        { role: 'system', content: 'You write the working memory of a content-production session so it can continue without the full transcript.' },
        { role: 'user', content: `Riassumi questa conversazione in italiano, in massimo 400 parole: obiettivo del lavoro, decisioni prese, preferenze dell'utente, file creati o approvati (percorsi esatti), asset e job VIVID (id esatti), cose ancora da fare. Niente premesse.\n\n${old}` },
      ]);
      if (text.trim()) {
        // The project block (folder + layout rules) rides on the first message: keep it.
        const first = history.find((m) => m.role === 'user');
        const flat = first ? (typeof first.content === 'string' ? first.content : first.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n')) : '';
        const project = flat.match(/<project [\s\S]*?<\/project>/)?.[0];
        return {
          history: [
            { role: 'user', content: `${project ? `${project}\n\n` : ''}<riassunto_conversazione note="i turni precedenti, riassunti per risparmiare contesto">\n${text.trim()}\n</riassunto_conversazione>` },
            { role: 'assistant', content: 'Ok, riprendo da qui.' },
            ...history.slice(keepFrom),
          ],
          credits, summarized: true,
        };
      }
    } catch { /* fall through to the hard trim */ }
  }
  // Last resort (summary failed, or one huge turn): drop the oldest turns.
  while (JSON.stringify(history).length > HARD_CHARS && history.length > 4) {
    let cut = history.findIndex((m, i) => i > 0 && m.role === 'user' && typeof m.content === 'string');
    if (cut <= 0) cut = Math.ceil(history.length / 4);
    history = history.slice(cut);
  }
  return { history, credits: 0, summarized: false };
}

/* ---------- the advisor: a stronger model, asked only for decisions ---------- */

const ADVISOR_SYSTEM = `You are the senior art director and producer behind VIVID Desk, an app where an assistant model makes e-commerce content with VIVID (product photos, video, voice, music, edits). The assistant does the work and asks you only for decisions. You see its conversation with the user (long tool outputs are cut) and the latest photos it looked at.

Answer the question with a decision, not a survey: what to do, with the concrete values (model slug, prompt text, framing, duration, number of variants) and one line on why. If the plan is wrong or wastes credits, say so and give the better one. Mind the cost: prefer the cheapest route that meets the brief. At most 200 words, in the user's language, no headings.`;
const ADVISOR_CHARS = 60_000;
const ADVISOR_IMAGES = 2;

/** What the advisor reads: the conversation as text (newest kept), the latest photos, the question. */
export function advisorBrief(history: ChatMessage[], question: string): ChatMessage[] {
  const text = history.map(render).join('\n\n');
  const convo = text.length > ADVISOR_CHARS ? `… (inizio tagliato)\n${text.slice(-ADVISOR_CHARS)}` : text;
  const images: ChatPart[] = [];
  for (let i = history.length - 1; i >= 0 && images.length < ADVISOR_IMAGES; i--) {
    const c = history[i].content;
    if (Array.isArray(c)) for (let j = c.length - 1; j >= 0 && images.length < ADVISOR_IMAGES; j--) if (c[j].type === 'image_url') images.unshift(c[j]);
  }
  return [
    { role: 'system', content: ADVISOR_SYSTEM },
    { role: 'user', content: [{ type: 'text', text: `<conversazione>\n${convo}\n</conversazione>\n\nDomanda dell'assistente: ${question}` }, ...images] },
  ];
}

/* ---------- waiting for jobs without spending a model step per poll ---------- */

const DONE = /"status"\s*:\s*"(completed|failed|cancell?ed|error|succeeded)"/i;
const POLL_MS = 8_000;

/**
 * Every poll the model makes is a full request (system + history), so polling a video for
 * five minutes cost dozens of steps. Here the app polls the status tools itself and the
 * model gets one result when everything is done (or the time is up).
 */
export async function waitJobs(
  status: (tool: string, args: Record<string, unknown>) => Promise<string>,
  args: Record<string, unknown>, signal: AbortSignal, pollMs = POLL_MS,
): Promise<string> {
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);
  const pending = [
    ...ids(args.jobIds).map((id) => ({ key: id, tool: 'vivid_job_status', args: { jobId: id } })),
    ...ids(args.renderJobIds).map((id) => ({ key: id, tool: 'vivid_render_status', args: { renderJobId: id } })),
  ];
  if (!pending.length) return 'Nessun id: passa jobIds e/o renderJobIds.';
  const minutes = Math.min(Math.max(Number(args.maxMinutes) || 10, 1), 20);
  const until = Date.now() + minutes * 60_000;
  const last = new Map<string, string>();
  let open = pending;
  for (;;) {
    for (const j of open) {
      try { last.set(j.key, await status(j.tool, j.args)); } catch (e) { last.set(j.key, `errore nel controllo: ${e instanceof Error ? e.message : String(e)}`); }
    }
    open = open.filter((j) => !DONE.test(last.get(j.key) ?? ''));
    if (!open.length || Date.now() + pollMs > until) break;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, pollMs);
      signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('Interrotto.')); }, { once: true });
    });
  }
  const head = open.length ? `Dopo ${minutes} minuti ${open.length} job non sono ancora finiti (${open.map((j) => j.key).join(', ')}): richiama vivid_wait_jobs più tardi.` : 'Tutti i job sono finiti.';
  return `${head}\n\n${pending.map((j) => `${j.key}:\n${last.get(j.key) ?? ''}`).join('\n\n')}`;
}

/* ---------- the loop ---------- */

export interface VividCtx {
  apiUrl: string; apiKey: string; model: string; effort: string;
  /** VIVID model slug the working model can consult with vivid_ask_advisor. */
  advisor?: string;
  dir: string; system: string; mcpConfig: StdioConfig;
  history: ChatMessage[]; userContent: string | ChatPart[];
  signal: AbortSignal;
  /** null = allowed without asking; otherwise the reason to ask. */
  /** Awaited after the budget check, so it can depend on what the check learned (unreadable balance). */
  approval: (tool: string, input: Record<string, unknown>) => string | null | Promise<string | null>;
  ask: (tool: string, input: unknown, reason: string) => Promise<boolean>;
  /** A refusal in every mode (deleting from the terminal): the model gets the message, nobody is asked. */
  refuse?: (tool: string, input: Record<string, unknown>) => string | null;
  /** After approval, before the tool runs: the safety copies of what it may overwrite. */
  beforeRun?: (tool: string, input: Record<string, unknown>) => void;
  onText: (text: string) => void;
  onToolStart: (id: string, name: string, input: unknown) => void;
  onToolEnd: (id: string, name: string, status: 'done' | 'error' | 'denied', output: string) => void;
  onStep: (credits: number, model: string) => void;
  /** The older turns were replaced by a summary. */
  onCompact?: () => void;
  /** The history so far, after every complete step: kept if the turn fails half way. */
  onHistory?: (history: ChatMessage[]) => void;
  /** Per-turn credit cap: called before each model step after the first (no tool) and before each
   *  tool call (its name). false = stop: a step ends the turn, a tool call is refused. */
  budget?: (tool?: string) => Promise<boolean>;
}

const MAX_STEPS = 60;

/** Paths that live in a provider's sandbox, not on this computer (Grok names attached images /home/workdir/attachments/…). */
const SANDBOX_PATH = /^\/(home\/workdir|mnt\/data|mnt\/user-data)\//;

export function sandboxPaths(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') { if (SANDBOX_PATH.test(v)) out.push(v); }
  else if (Array.isArray(v)) for (const x of v) sandboxPaths(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) sandboxPaths(x, out);
  return out;
}

/** Real image paths the model has been shown in this conversation: attachments and read_file. */
export function knownImagePaths(history: ChatMessage[], dir: string): string[] {
  const found = new Set<string>();
  const scan = (t: string) => {
    for (const m of t.matchAll(/\((?:allegato|immagine letta con read_file): ([^\n)]+?)\)/g)) found.add(isAbsolute(m[1]) ? m[1] : join(dir, m[1]));
    for (const block of t.matchAll(/<allegati>\n([\s\S]*?)\n<\/allegati>/g)) for (const l of block[1].split('\n')) if (l.startsWith('- ')) found.add(l.slice(2).trim());
  };
  for (const m of history) {
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') scan(m.content);
    else if (Array.isArray(m.content)) for (const p of m.content) if (p.type === 'text') scan(p.text);
  }
  return [...found].filter((p) => /\.(png|jpe?g|webp|gif|heic|tiff?)$/i.test(p));
}

export function sandboxPathError(bad: string[], history: ChatMessage[], dir: string): string {
  const real = knownImagePaths(history, dir);
  return `Questi percorsi non esistono su questo computer: ${bad.join(', ')}. Sono i nomi che il provider del modello dà alle immagini, non file veri. `
    + (real.length ? `Usa i percorsi reali:\n${real.map((p) => `- ${p}`).join('\n')}` : 'Usa i percorsi in <allegati> o quelli dei file della cartella del progetto.');
}
const DENIED = "L'utente non ha approvato questa chiamata. Non riprovarla: chiedi cosa cambiare.";

export async function runVividTurn(ctx: VividCtx): Promise<ChatMessage[]> {
  const { client, tools } = await mcp(ctx.mcpConfig);
  const full = new Map(tools.map((t) => [t.name, t]));
  const chat = async (messages: ChatMessage[], withTools: boolean, maxTokens = 8000, model = ctx.model) => {
    if (process.env.VDESK_DEBUG_REQ) console.log('request', JSON.stringify({ chars: JSON.stringify(messages).length, images: messages.flatMap((m, i) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url').map((p) => `${i}:${m.role}:${(p as { image_url: { url: string } }).image_url.url.length}`) : [])) }));
    const res = await fetch(`${ctx.apiUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': ctx.apiKey, 'User-Agent': `vivid-desk/${app.getVersion()}` },
      body: JSON.stringify({
        model, maxTokens, reasoningEffort: withTools ? ctx.effort : 'low',
        ...(withTools ? { tools: [...toolDefs(tools, loadedTools(messages), !!ctx.advisor), ...LOCAL_TOOLS, ...TIMELINE_TOOLS] } : {}),
        messages,
      }),
      signal: ctx.signal,
    });
    const j = (await res.json().catch(() => ({}))) as {
      success?: boolean; error?: string;
      data?: { text?: string; toolCalls?: ChatToolCall[]; credits?: number; model?: string };
    };
    if (!res.ok || !j.success || !j.data) throw new Error(`VIVID chat ${res.status}: ${j.error ?? 'risposta non valida'}`);
    return j.data;
  };

  const c = await compactHistory(ctx.history, async (messages) => {
    const d = await chat(messages, false, 1500);
    return { text: d.text ?? '', credits: d.credits ?? 0 };
  });
  if (c.credits) ctx.onStep(c.credits, ctx.model);
  if (c.summarized) ctx.onCompact?.();
  let history = [...c.history, { role: 'user', content: ctx.userContent } as ChatMessage];

  for (let step = 0; step < MAX_STEPS; step++) {
    if (ctx.signal.aborted) throw new Error('Interrotto.');
    if (step > 0 && ctx.budget && !(await ctx.budget())) throw new Error(CAP_STOP);
    history = fitTurn(history);
    ctx.onHistory?.(history);
    const { text = '', toolCalls = [], credits = 0, model = ctx.model } = await chat([{ role: 'system', content: ctx.system }, ...history], true);
    ctx.onStep(credits, model);
    if (text.trim()) ctx.onText(text.trim());
    history.push({ role: 'assistant', content: text, ...(toolCalls.length ? { toolCalls } : {}) });
    if (!toolCalls.length) return history;

    const seen: ChatPart[] = [];
    for (const call of toolCalls) {
      const id = `${call.id}-${randomUUID().slice(0, 6)}`;
      const args = call.arguments ?? {};
      ctx.onToolStart(id, call.name, args);
      if (ctx.budget && !(await ctx.budget(call.name))) {
        ctx.onToolEnd(id, call.name, 'denied', CAP_DENIED);
        history.push({ role: 'tool', toolCallId: call.id, content: CAP_DENIED });
        continue;
      }
      const refused = ctx.refuse?.(call.name, args);
      if (refused) {
        ctx.onToolEnd(id, call.name, 'denied', refused);
        history.push({ role: 'tool', toolCallId: call.id, content: refused });
        continue;
      }
      const reason = await ctx.approval(call.name, args);
      if (reason && !(await ctx.ask(call.name, args, reason))) {
        ctx.onToolEnd(id, call.name, 'denied', DENIED);
        history.push({ role: 'tool', toolCallId: call.id, content: DENIED });
        continue;
      }
      ctx.beforeRun?.(call.name, args);
      let out: string; let isError = false;
      if (call.name === 'vivid_guide') {
        const g = readGuide(String(args.topic ?? ''));
        out = g ?? `Guida sconosciuta: ${String(args.topic)}. Disponibili: ${GUIDES.join(', ')}`;
        isError = !g;
      } else if (call.name === 'vivid_wait_jobs') {
        const status = async (tool: string, a: Record<string, unknown>) => {
          const r = await client.callTool({ name: tool, arguments: a }, undefined, { signal: ctx.signal, timeout: 2 * 60_000 });
          return ((r.content ?? []) as Array<{ type: string; text?: string }>).map((p) => (p.type === 'text' ? p.text ?? '' : '')).join('\n');
        };
        try { out = await waitJobs(status, args, ctx.signal); isError = false; } catch (e) { out = e instanceof Error ? e.message : String(e); isError = true; }
      } else if (call.name === 'vivid_ask_advisor' && ctx.advisor) {
        try {
          const d = await chat(advisorBrief(history, String(args.question ?? '')), false, 2000, ctx.advisor);
          ctx.onStep(d.credits ?? 0, d.model ?? ctx.advisor);
          out = d.text?.trim() || '(nessuna risposta)'; isError = !d.text?.trim();
        } catch (e) { out = e instanceof Error ? e.message : String(e); isError = true; }
      } else if (call.name === 'vivid_tool_schema') {
        const t = full.get(String(args.name ?? ''));
        out = t ? JSON.stringify({ name: t.name, description: t.description, inputSchema: t.inputSchema }) : `Tool sconosciuto: ${String(args.name)}`;
        isError = !t;
      } else if (full.has(call.name) && sandboxPaths(args).length) {
        out = sandboxPathError(sandboxPaths(args), history, ctx.dir); isError = true;
      } else if (full.has(call.name)) {
        try {
          const r = await client.callTool({ name: call.name, arguments: args }, undefined, { signal: ctx.signal, timeout: 10 * 60_000, resetTimeoutOnProgress: true });
          const parts = (r.content ?? []) as Array<{ type: string; text?: string }>;
          out = parts.map((p) => (p.type === 'text' ? p.text ?? '' : `[${p.type}]`)).join('\n');
          isError = !!r.isError;
        } catch (e) { out = e instanceof Error ? e.message : String(e); isError = true; }
      } else if (isTimelineTool(call.name)) {
        const r = await runTimelineTool(call.name, ctx.dir, args, ctx.signal);
        out = r.text; isError = !!r.isError;
      } else if (LOCAL_TOOLS.some((t) => t.name === call.name)) {
        const r = await runLocalTool(call.name, ctx.dir, args, ctx.signal);
        out = r.text; isError = !!r.isError;
        if (r.image) seen.push({ type: 'text', text: `(immagine letta con read_file: ${String(args.path)})` }, { type: 'image_url', image_url: { url: r.image } });
      } else { out = `Tool sconosciuto: ${call.name}`; isError = true; }
      ctx.onToolEnd(id, call.name, isError ? 'error' : 'done', out);
      history.push({ role: 'tool', toolCallId: call.id, content: out.length > 40_000 ? `${out.slice(0, 40_000)}\n… (tagliato)` : out || '(vuoto)' });
    }
    if (seen.length) history.push({ role: 'user', content: seen });
  }
  ctx.onText(`Mi fermo qui: ${MAX_STEPS} passaggi in un turno. Scrivimi "continua" per proseguire.`);
  return history;
}

/** Plain-text recap of the visible chat, to carry context across an engine switch. */
export function transcript(items: Array<{ kind: string; text?: string; name?: string; status?: string }>, max = 20_000): string {
  const lines: string[] = [];
  for (const it of items) {
    if (it.kind === 'user') lines.push(`Utente: ${it.text}`);
    else if (it.kind === 'text' && it.text) lines.push(`Assistente: ${it.text}`);
    else if (it.kind === 'tool') lines.push(`  [tool ${it.name}: ${it.status}]`);
  }
  let s = lines.join('\n');
  if (s.length > max) s = `…\n${s.slice(-max)}`;
  return s;
}

/** Names of the vivid-mcp tools (smoke test: the bundled server starts and answers). */
export async function mcpToolNames(cfg: StdioConfig): Promise<string[]> {
  const { tools } = await mcp(cfg);
  return tools.map((t) => t.name);
}

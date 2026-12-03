import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { LOCAL_TOOLS, runLocalTool } from './local-tools';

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

/**
 * Tools whose schema is huge (the timeline editors are ~49k characters each)
 * go out as a stub: sending them in full on every step would cost more than
 * the rest of the conversation. The model asks vivid_tool_schema first.
 */
const BIG_SCHEMA = 6000;
function toolDefs(tools: McpTool[]): { defs: ToolDef[]; full: Map<string, McpTool> } {
  const full = new Map(tools.map((t) => [t.name, t]));
  const defs: ToolDef[] = tools.map((t) => {
    const desc = t.description ?? '';
    if (JSON.stringify(t.inputSchema).length + desc.length <= BIG_SCHEMA) return { name: t.name, description: desc, parameters: t.inputSchema };
    const short = desc.split(/\n\s*\n/)[0].slice(0, 700);
    return {
      name: t.name,
      description: `${short}\n\nLarge schema, not shown here: call vivid_tool_schema({"name":"${t.name}"}) before the first call.`,
      parameters: { type: 'object', properties: {}, additionalProperties: true },
    };
  });
  defs.push({
    name: 'vivid_tool_schema',
    description: 'Full description and JSON Schema of a VIVID tool whose parameters are not shown (free).',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  });
  return { defs, full };
}

/* ---------- history hygiene: stay under the endpoint's limits ---------- */

const SOFT_CHARS = 600_000;
const MAX_MESSAGES = 360;
function compact(history: ChatMessage[]): ChatMessage[] {
  const size = () => JSON.stringify(history).length;
  if (size() > SOFT_CHARS) {
    // Images already seen and old tool output go first.
    history = history.map((m, i) => {
      if (i >= history.length - 4) return m;
      if (Array.isArray(m.content)) return { ...m, content: m.content.map((p) => (p.type === 'image_url' ? { type: 'text' as const, text: '[immagine già vista]' } : p)) };
      if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 1500) return { ...m, content: `${m.content.slice(0, 1500)}\n… (accorciato)` };
      return m;
    });
  }
  while ((history.length > MAX_MESSAGES || size() > SOFT_CHARS) && history.length > 4) {
    // Drop from the start up to the next plain user message, so tool calls keep their results.
    let cut = history.findIndex((m, i) => i > 0 && m.role === 'user' && typeof m.content === 'string');
    if (cut <= 0) cut = Math.ceil(history.length / 4);
    history = history.slice(cut);
  }
  return history;
}

/* ---------- the loop ---------- */

export interface VividCtx {
  apiUrl: string; apiKey: string; model: string; effort: string;
  dir: string; system: string; mcpConfig: StdioConfig;
  history: ChatMessage[]; userContent: string | ChatPart[];
  signal: AbortSignal;
  /** null = allowed without asking; otherwise the reason to ask. */
  approval: (tool: string, input: Record<string, unknown>) => string | null;
  ask: (tool: string, input: unknown, reason: string) => Promise<boolean>;
  onText: (text: string) => void;
  onToolStart: (id: string, name: string, input: unknown) => void;
  onToolEnd: (id: string, name: string, status: 'done' | 'error' | 'denied', output: string) => void;
  onStep: (credits: number, model: string) => void;
}

const MAX_STEPS = 60;
const DENIED = "L'utente non ha approvato questa chiamata. Non riprovarla: chiedi cosa cambiare.";

export async function runVividTurn(ctx: VividCtx): Promise<ChatMessage[]> {
  const { client, tools } = await mcp(ctx.mcpConfig);
  const { defs, full } = toolDefs(tools);
  const allTools = [...defs, ...LOCAL_TOOLS];
  let history = [...ctx.history, { role: 'user', content: ctx.userContent } as ChatMessage];

  for (let step = 0; step < MAX_STEPS; step++) {
    if (ctx.signal.aborted) throw new Error('Interrotto.');
    history = compact(history);
    const res = await fetch(`${ctx.apiUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': ctx.apiKey, 'User-Agent': 'vivid-desk/0.2.0' },
      body: JSON.stringify({
        model: ctx.model, maxTokens: 8000, reasoningEffort: ctx.effort, tools: allTools,
        messages: [{ role: 'system', content: ctx.system }, ...history],
      }),
      signal: ctx.signal,
    });
    const j = (await res.json().catch(() => ({}))) as {
      success?: boolean; error?: string;
      data?: { text?: string; toolCalls?: ChatToolCall[]; credits?: number; model?: string };
    };
    if (!res.ok || !j.success || !j.data) throw new Error(`VIVID chat ${res.status}: ${j.error ?? 'risposta non valida'}`);
    const { text = '', toolCalls = [], credits = 0, model = ctx.model } = j.data;
    ctx.onStep(credits, model);
    if (text.trim()) ctx.onText(text.trim());
    history.push({ role: 'assistant', content: text, ...(toolCalls.length ? { toolCalls } : {}) });
    if (!toolCalls.length) return history;

    const seen: ChatPart[] = [];
    for (const call of toolCalls) {
      const id = `${call.id}-${randomUUID().slice(0, 6)}`;
      const args = call.arguments ?? {};
      ctx.onToolStart(id, call.name, args);
      const reason = ctx.approval(call.name, args);
      if (reason && !(await ctx.ask(call.name, args, reason))) {
        ctx.onToolEnd(id, call.name, 'denied', DENIED);
        history.push({ role: 'tool', toolCallId: call.id, content: DENIED });
        continue;
      }
      let out: string; let isError = false;
      if (call.name === 'vivid_tool_schema') {
        const t = full.get(String(args.name ?? ''));
        out = t ? JSON.stringify({ name: t.name, description: t.description, inputSchema: t.inputSchema }) : `Tool sconosciuto: ${String(args.name)}`;
        isError = !t;
      } else if (full.has(call.name)) {
        try {
          const r = await client.callTool({ name: call.name, arguments: args }, undefined, { signal: ctx.signal, timeout: 10 * 60_000, resetTimeoutOnProgress: true });
          const parts = (r.content ?? []) as Array<{ type: string; text?: string }>;
          out = parts.map((p) => (p.type === 'text' ? p.text ?? '' : `[${p.type}]`)).join('\n');
          isError = !!r.isError;
        } catch (e) { out = e instanceof Error ? e.message : String(e); isError = true; }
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

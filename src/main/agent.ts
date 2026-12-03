import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { query, type CanUseTool, type McpServerConfig, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ChatItem, Project } from './projects';
import { projectDir, saveProject } from './projects';
import { getAnthropicKey, getSettings, getVividKey } from './settings';
import { projectContext, systemPrompt } from './prompt';
import { extractMedia, resolveKind } from './media';

export type AgentEvent =
  | { type: 'item'; slug: string; item: ChatItem }
  | { type: 'delta'; slug: string; id: string; text: string }
  | { type: 'busy'; slug: string; busy: boolean }
  | { type: 'permission'; slug: string; requestId: string; tool: string; input: unknown }
  | { type: 'cost'; slug: string; costUsd: number };

/** vivid tools that never spend credits: they run without asking. */
const FREE = new Set([
  'vivid_whoami', 'vivid_usage', 'vivid_list_models', 'vivid_list_music_providers', 'vivid_list_voices', 'vivid_list_references',
  'vivid_list_assets', 'vivid_get_asset', 'vivid_list_jobs', 'vivid_job_status', 'vivid_list_projects', 'vivid_share_asset',
  'vivid_upload_file', 'vivid_upload_link', 'vivid_download_asset', 'vivid_search_sounds', 'vivid_analyze_audio',
  'vivid_list_editor_projects', 'vivid_get_editor_project', 'vivid_create_editor_project', 'vivid_edit_timeline',
  'vivid_render_project', 'vivid_render_status', 'vivid_music_status', 'vivid_product_sheet', 'vivid_record_ui', 'vivid_buy_credits',
]);
const bare = (tool: string) => tool.replace(/^mcp__vivid__/, '');

/** The local vivid-mcp checkout (personal prototype); VDESK_MCP_PATH overrides it, npx is the last resort. */
function vividServer(): McpServerConfig {
  const key = getVividKey();
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',
    HOME: process.env.HOME ?? homedir(),
    VIVID_API_URL: getSettings().apiUrl,
    ...(key ? { VIVID_API_KEY: key } : {}),
  };
  const local = process.env.VDESK_MCP_PATH ?? join(homedir(), 'projects', 'vivid-mcp', 'dist', 'index.js');
  if (existsSync(local)) {
    // Electron's own binary runs as plain Node: no dependency on the user's PATH when launched from the Dock.
    return { type: 'stdio', command: process.execPath, args: [local], env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 10 * 60_000 };
  }
  return { type: 'stdio', command: 'npx', args: ['-y', 'vivid-mcp'], env, timeout: 10 * 60_000 };
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : b && typeof b === 'object' && (b as { type?: string }).type === 'image' ? '[immagine]' : '')).join('\n');
  }
  return '';
}

interface Running { abort: AbortController; pending: Map<string, (ok: boolean) => void> }
const running = new Map<string, Running>();

export const isBusy = (slug: string) => running.has(slug);
export function stop(slug: string) { running.get(slug)?.abort.abort(); }
export function answerPermission(slug: string, requestId: string, ok: boolean) {
  const r = running.get(slug);
  const cb = r?.pending.get(requestId);
  if (cb) { r!.pending.delete(requestId); cb(ok); }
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

  const prompt = [
    project.sessionId ? '' : projectContext(project.name, dir),
    text,
    attachments.length ? `<allegati>\n${attachments.map((p) => `- ${p}`).join('\n')}\n</allegati>` : '',
  ].filter(Boolean).join('\n\n');

  const canUseTool: CanUseTool = async (toolName, input) => {
    if (toolName === 'Read') return { behavior: 'allow', updatedInput: input };
    if (!toolName.startsWith('mcp__vivid__')) return { behavior: 'deny', message: 'In VIVID Desk sono disponibili solo i tool VIVID.' };
    if (!getSettings().confirmSpend || FREE.has(bare(toolName))) return { behavior: 'allow', updatedInput: input };
    const requestId = randomUUID();
    const answered = new Promise<boolean>((resolve) => {
      run.pending.set(requestId, resolve);
      run.abort.signal.addEventListener('abort', () => resolve(false), { once: true });
    });
    emit({ type: 'permission', slug, requestId, tool: bare(toolName), input });
    const ok = await answered;
    return ok ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: "L'utente non ha approvato questa chiamata. Non riprovarla: chiedi cosa cambiare." };
  };

  const anthropicKey = getAnthropicKey();
  const tools = new Map<string, Extract<ChatItem, { kind: 'tool' }>>();
  let textItem: Extract<ChatItem, { kind: 'text' }> | null = null;

  try {
    const q = query({
      prompt,
      options: {
        model: settings.model,
        effort: settings.effort,
        cwd: dir,
        systemPrompt: systemPrompt(),
        tools: ['Read'],
        mcpServers: { vivid: vividServer() },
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
          CLAUDE_AGENT_SDK_CLIENT_APP: 'vivid-desk/0.1.0',
          ...(anthropicKey ? { ANTHROPIC_API_KEY: anthropicKey } : {}),
        },
      },
    });

    for await (const m of q as AsyncIterable<SDKMessage>) {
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
        if (m.parent_tool_use_id) continue;
        if (m.error) push({ kind: 'error', id: randomUUID(), text: `Errore del modello: ${m.error}` });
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
          const next: Extract<ChatItem, { kind: 'tool' }> = { ...item, status: denied ? 'denied' : b.is_error ? 'error' : 'done', output: out.slice(0, 20_000) };
          push(next);
          if (!b.is_error && item.name.startsWith('vivid_')) {
            const found = extractMedia(item.name, out);
            if (found.length) {
              void Promise.all(found.map(resolveKind)).then((media) => {
                const withMedia = { ...next, media: media.filter((x) => x.kind !== 'file' || !!x.path) };
                push(withMedia);
                saveProject(project);
              });
            }
          }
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
        project.costUsd += m.total_cost_usd ?? 0;
        push({ kind: 'turn', id: randomUUID(), costUsd: m.total_cost_usd ?? 0, durationMs: m.duration_ms ?? 0 });
        emit({ type: 'cost', slug, costUsd: project.costUsd });
      }
    }
  } catch (err) {
    if (run.abort.signal.aborted) push({ kind: 'error', id: randomUUID(), text: 'Interrotto.' });
    else push({ kind: 'error', id: randomUUID(), text: err instanceof Error ? err.message : String(err) });
  } finally {
    for (const t of tools.values()) {
      const cur = project.items.find((x) => x.id === t.id);
      if (cur && cur.kind === 'tool' && cur.status === 'running') push({ ...cur, status: 'error', output: cur.output ?? 'Interrotto prima del risultato.' });
    }
    running.delete(slug);
    saveProject(project);
    emit({ type: 'busy', slug, busy: false });
  }
}

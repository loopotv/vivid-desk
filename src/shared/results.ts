/**
 * Tools that only look the account up. Their answers carry links (every saved
 * product and testimonial has a downloadUrl), but those are not results of the
 * work: shown as results they filled the panel with the whole catalogue (93
 * pictures from one vivid_list_references call, 11/12/2026).
 */
const LOOKUP_TOOLS = new Set(['vivid_list_references', 'vivid_list_models', 'vivid_list_music_providers', 'vivid_whoami', 'vivid_usage', 'vivid_tool_schema', 'vivid_guide']);

/** True when a tool's links belong with the results. Accepts the MCP-prefixed name too. */
export const showsResults = (tool: string) => !LOOKUP_TOOLS.has(tool.replace(/^mcp__(vivid|desk)__/, ''));

/**
 * Identity of a result in the panel: its link, or its file when it has no link (an offline
 * render). 0.6.4 used the link alone, so two local MP4s (both url '') became one entry and
 * clicking the first opened the second.
 */
export const mediaKey = (m: { url: string; path?: string }) => m.url || (m.path ? `file:${m.path}` : '');

/** Newest first, each result once. */
export function uniqueMedia<T extends { url: string; path?: string }>(oldestFirst: T[]): T[] {
  const seen = new Set<string>();
  return [...oldestFirst].reverse().filter((m) => { const k = mediaKey(m); if (!k || seen.has(k)) return false; seen.add(k); return true; });
}

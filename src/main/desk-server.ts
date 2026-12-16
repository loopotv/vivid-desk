// The Claude engine sees the offline timeline tools through an in-process MCP server
// ("desk"): same definitions and code as the VIVID engine's (timeline-tools.ts).
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { TIMELINE_TOOLS, runTimelineTool } from './timeline-tools';
import { restoreFile, RESTORE_DESCRIPTION, TRASH_DESCRIPTION, trashFiles } from './safety';
import { callVividText, type StdioConfig, WAIT_JOBS_DESCRIPTION, waitJobs } from './vivid-engine';

const media = z.array(z.object({ path: z.string(), id: z.string().optional() })).optional()
  .describe('Local files to add to the project library: video, images, music/voice (mp3, wav, m4a). Paths relative to the project folder or absolute. ADD_CLIP refers to them by id (default: the file name).');
const commands = z.array(z.object({ type: z.string(), payload: z.record(z.string(), z.unknown()) })).optional()
  .describe('Editing commands, exactly the format of vivid_edit_timeline: [{ "type": "ADD_CLIP", "payload": { "assetId": "…" } }, …].');
const desc = (name: string) => TIMELINE_TOOLS.find((t) => t.name === name)!.description;

export function deskServer(dir: string, signal: AbortSignal, vivid: StdioConfig) {
  const run = async (name: string, args: Record<string, unknown>) => {
    const r = await runTimelineTool(name, dir, args, signal);
    return { content: [{ type: 'text' as const, text: r.text }], isError: !!r.isError };
  };
  return createSdkMcpServer({
    name: 'desk',
    version: '1.0.0',
    tools: [
      tool('timeline_create', desc('timeline_create'), { name: z.string(), preset: z.string().optional(), media, commands }, (a) => run('timeline_create', a)),
      tool('timeline_edit', desc('timeline_edit'), { project: z.string(), media, commands }, (a) => run('timeline_edit', a)),
      tool('timeline_render', desc('timeline_render'), { project: z.string(), output: z.string().optional() }, (a) => run('timeline_render', a)),
      // Each vivid_job_status poll was a full model step (ciao, 15/12: 21 polls, each rereading up to
      // 300k tokens of context): the app waits here and the model gets one answer.
      tool('vivid_wait_jobs', WAIT_JOBS_DESCRIPTION, {
        jobIds: z.array(z.string()).optional(), renderJobIds: z.array(z.string()).optional(),
        maxMinutes: z.number().optional().describe('Give up after this many minutes (default 10, max 20) and return the current status.'),
      }, async (a) => {
        try { return { content: [{ type: 'text' as const, text: await waitJobs((t, x) => callVividText(vivid, t, x, signal), a, signal) }] }; }
        catch (e) { return { content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }], isError: true }; }
      }),
      tool('trash_file', TRASH_DESCRIPTION, { paths: z.array(z.string()) }, async (a) => {
        const r = await trashFiles(dir, a.paths); return { content: [{ type: 'text' as const, text: r.text }], isError: !!r.isError };
      }),
      tool('restore_file', RESTORE_DESCRIPTION, { path: z.string().optional(), turn: z.string().optional() }, async (a) => {
        const r = restoreFile(dir, a); return { content: [{ type: 'text' as const, text: r.text }], isError: !!r.isError };
      }),
      tool('graphic_render', desc('graphic_render'), { composition: z.string(), project: z.string().optional(), startMs: z.number().optional(), trackId: z.string().optional(), output: z.string().optional() }, (a) => run('graphic_render', a)),
    ],
  });
}

// vivid-mcp ships JS only: the three helpers the local timeline tools reuse.
declare module 'vivid-mcp/dist/commands-schema.js' {
  import type { AiCommand } from 'vivid-editor-core';
  export function parseCommands(commands: unknown): AiCommand[];
  export const COMMAND_TYPES: string[];
}
declare module 'vivid-mcp/dist/editor.js' {
  import type { CanvasPreset, EditorState, HeadlessEditor } from 'vivid-editor-core';
  export function presetFor(id?: string): CanvasPreset | undefined;
  export function summarize(state: EditorState, extra?: Record<string, unknown>): Record<string, unknown>;
  export function subtitlesOf(editor: HeadlessEditor): Record<string, unknown> | undefined;
  export function analysisSecondsFor(state: Pick<EditorState, 'timelineClips'>, assetId: string): number | undefined;
}

import type { DeskApi } from '../preload/index';

export interface Media { url: string; kind: 'image' | 'video' | 'audio' | 'file'; assetId?: string; path?: string; tool?: string }
export type ChatItem =
  | { kind: 'user'; id: string; text: string; attachments: string[]; at: number }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; status: 'running' | 'done' | 'error' | 'denied'; output?: string; media?: Media[] }
  | { kind: 'error'; id: string; text: string }
  | { kind: 'turn'; id: string; costUsd: number; durationMs: number };
export interface Project { slug: string; name: string; createdAt: number; updatedAt: number; sessionId?: string; items: ChatItem[]; costUsd: number; busy?: boolean }
export interface ProjectSummary { slug: string; name: string; updatedAt: number }
export interface Settings {
  apiUrl: string; projectsDir: string; model: string; effort: 'low' | 'medium' | 'high' | 'xhigh'; confirmSpend: boolean;
  hasVividKey: boolean; hasAnthropicKey: boolean; vividKeySource: 'settings' | 'env' | 'none';
  models: { id: string; label: string }[];
}
export interface Account { name?: string; email?: string; plan?: string; credits?: number; error?: string }
export type AgentEvent =
  | { type: 'item'; slug: string; item: ChatItem }
  | { type: 'delta'; slug: string; id: string; text: string }
  | { type: 'busy'; slug: string; busy: boolean }
  | { type: 'permission'; slug: string; requestId: string; tool: string; input: unknown }
  | { type: 'cost'; slug: string; costUsd: number };

declare global { interface Window { desk: DeskApi } }

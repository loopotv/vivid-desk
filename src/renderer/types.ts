import type { DeskApi } from '../preload/index';

export interface Media { url: string; kind: 'image' | 'video' | 'audio' | 'file' | 'page' | 'text'; assetId?: string; path?: string; tool?: string; size?: number; /** Copy into 05-lavorazione: under way or failed (saved = path). */ save?: 'saving' | 'failed'; saveError?: string; /** Picker only: modification time and path inside the project. */ mtime?: number; rel?: string }
export type ChatItem =
  | { kind: 'user'; id: string; text: string; attachments: string[]; at: number }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; status: 'running' | 'waiting' | 'done' | 'error' | 'denied'; output?: string; media?: Media[] }
  | { kind: 'error'; id: string; text: string }
  | { kind: 'turn'; id: string; costUsd: number; durationMs: number; credits?: number; model?: string };
export interface Project { slug: string; name: string; createdAt: number; updatedAt: number; sessionId?: string; items: ChatItem[]; costUsd: number; credits?: number; /** Credits of the generations (sum over jobs, from main). */ jobTotal?: number; /** Results of chats closed with Nuova chat. */ pastMedia?: Media[]; dir?: string; busy?: boolean; /** Approvals the running turn is waiting for. */ perms?: Array<{ requestId: string; tool: string; input: unknown; reason: string; project?: string; spent?: number | null }>; /** Absolute path of the project folder (own or linked). */ folder?: string }
export interface ProjectSummary { slug: string; name: string; updatedAt: number; dir?: string; busy?: boolean; /** A turn waits for Procedi. */ waiting?: boolean }
export interface ModelOption { id: string; label: string; engine: 'claude' | 'vivid'; note?: string }
export interface DirEntry { name: string; path: string; isDir: boolean; size: number; mtime: number; count?: number }
export interface Settings {
  apiUrl: string; projectsDir: string; model: string; effort: 'low' | 'medium' | 'high' | 'xhigh'; confirmSpend: boolean;
  hasVividKey: boolean; hasAnthropicKey: boolean; claudeLogin: boolean; vividKeySource: 'settings' | 'env' | 'none'; advisor: string; executor: string; turnCreditCap: number; keyStorage: 'encrypted' | 'session'; keyNotice?: string;
  models: ModelOption[];
}
export interface Account { name?: string; email?: string; plan?: string; credits?: number; error?: string }
export type AgentEvent =
  | { type: 'item'; slug: string; item: ChatItem }
  | { type: 'delta'; slug: string; id: string; text: string }
  | { type: 'busy'; slug: string; busy: boolean }
  | { type: 'open'; slug: string }
  | { type: 'permission'; slug: string; requestId: string; tool: string; input: unknown; reason: string; project?: string; spent?: number | null }
  | { type: 'cost'; slug: string; costUsd: number; credits: number; jobCredits: number };

declare global { interface Window { desk: DeskApi } }

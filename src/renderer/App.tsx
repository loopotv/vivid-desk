import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { PREVIEW_SANDBOX } from '../shared/csp';
import type { Account, AgentEvent, ChatItem, DirEntry, Media, ModelOption, Project, ProjectSummary, Settings } from './types';
import { base, desk, errText, fileUrl, IMG, isDefaultName, srcOf, thumbUrl, titleFrom } from './util';
import { Thinking } from './Thinking';
import { Compare } from './tools/Compare';
import { Annotate } from './tools/Annotate';
import { TextStudio } from './tools/TextStudio';
import { mediaKey, showsResults, uniqueMedia } from '../shared/results';

const REVEAL = desk.platform === 'win32' ? 'Esplora risorse' : desk.platform === 'darwin' ? 'Finder' : 'Cartella';

const TOOL_LABEL: Record<string, string> = {
  vivid_generate_image: 'Genera immagine', vivid_generate_video: 'Genera video', vivid_generate_music: 'Genera musica',
  vivid_generate_voice: 'Genera voce', vivid_job_status: 'Stato job', vivid_wait_jobs: 'Attendo i job', Agent: 'Passo all\'esecutore', vivid_ask_advisor: 'Chiedo al consulente', turn_cap: 'continuo?', vivid_list_models: 'Modelli', vivid_whoami: 'Account',
  vivid_upload_file: 'Carica file', vivid_list_assets: 'Galleria', vivid_get_asset: 'Asset', vivid_retouch: 'Ritocco',
  vivid_upscale_image: 'Upscale immagine', vivid_upscale_video: 'Upscale video', vivid_transcribe: 'Trascrizione',
  vivid_edit_timeline: 'Modifica timeline', vivid_create_editor_project: 'Nuovo montaggio', vivid_render_project: 'Render',
  vivid_render_status: 'Stato render', vivid_analyze_product: 'Analisi prodotto', vivid_compare_product: 'Confronto prodotto',
  vivid_share_asset: 'Condividi', vivid_search_sounds: 'Cerca suoni', vivid_analyze_audio: 'Analisi audio', vivid_chat: 'Chiede a un altro modello',
  vivid_tool_schema: 'Legge lo schema di un tool',
  Read: 'Legge file', read_file: 'Legge file', Glob: 'Cerca file', list_files: 'Elenca file', Grep: 'Cerca nel testo', search_files: 'Cerca nel testo',
  Write: 'Scrive file', write_file: 'Scrive file', Edit: 'Modifica file', edit_file: 'Modifica file', move_file: 'Sposta file', Bash: 'Terminale', run_command: 'Terminale',
};
/** The one line that says what a tool call is about (file name, command…). */
function toolHint(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const p = i.file_path ?? i.path ?? i.pattern;
  if (['Read', 'read_file', 'Write', 'write_file', 'Edit', 'edit_file'].includes(name) && typeof p === 'string') return base(p);
  if (name === 'move_file' && typeof i.to === 'string') return `→ ${i.to}`;
  if (['Glob', 'Grep', 'list_files', 'search_files'].includes(name) && typeof i.pattern === 'string') return i.pattern;
  if ((name === 'Bash' || name === 'run_command') && typeof i.command === 'string') return i.command.length > 70 ? `${i.command.slice(0, 67)}…` : i.command;
  return '';
}
const VID = /\.(mp4|mov|webm|m4v)$/i; const AUD = /\.(mp3|wav|m4a|aac|ogg)$/i;
const PAGE = /\.html?$/i; const TEXT = /\.(md|txt|json|js|mjs|ts|css|csv|srt|vtt|ya?ml)$/i;
const localMedia = (path: string, extra: Partial<Media> = {}): Media | null => {
  const kind = IMG.test(path) ? 'image' : VID.test(path) ? 'video' : AUD.test(path) ? 'audio' : PAGE.test(path) ? 'page' : TEXT.test(path) ? 'text' : null;
  return kind ? { url: fileUrl(path), kind, path, ...extra } : null;
};
const fmtSize = (b?: number) => (b === undefined ? '' : b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const FINAL_DIR = /[\\/]06-definitivi[\\/]/;
const isFinal = (p?: string) => !!p && FINAL_DIR.test(p);
const label = (n: string) => TOOL_LABEL[n] ?? n.replace(/^vivid_/, '').replace(/_/g, ' ');

/* ---------- tiny, safe markdown: **bold**, `code`, [link](url), bare URLs, paragraphs ---------- */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)]+)/g;
  let last = 0; let m: RegExpExecArray | null; let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${i++}`;
    if (t.startsWith('**')) out.push(<strong key={k}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else if (t.startsWith('[')) { const mm = /\[([^\]]+)\]\(([^)]+)\)/.exec(t)!; out.push(<a key={k} onClick={() => desk.openUrl(mm[2])}>{mm[1]}</a>); }
    else out.push(<a key={k} onClick={() => desk.openUrl(t)}>{t.length > 60 ? `${t.slice(0, 57)}…` : t}</a>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
/**
 * Text for the user to paste somewhere (a caption, an email, a prompt): the model puts it in a
 * ```testo block; it shows as a box with Copia, copied exactly, without the "> " of a quote.
 */
function CopyBlock({ text, mono }: { text: string; mono?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = () => { void desk.copyText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); };
  return (
    <div className={`copy-block${mono ? ' is-code' : ''}`} data-copy-block>
      <button className="copy-btn" onClick={copy} title="Copia questo testo">{done ? 'Copiato ✓' : 'Copia'}</button>
      <div className="copy-text">{text}</div>
    </div>
  );
}
const PROSE = /^(|testo|text|txt|plain|markdown|md)$/i;
/** Fenced blocks first (an unclosed one, while the text streams, runs to the end), then paragraphs. */
function splitFences(text: string): Array<{ fence: false; text: string } | { fence: true; text: string; mono: boolean }> {
  const out: Array<{ fence: false; text: string } | { fence: true; text: string; mono: boolean }> = [];
  const lines = text.split('\n');
  let buf: string[] = []; let fence: { lang: string; lines: string[] } | null = null;
  for (const l of lines) {
    const m = /^\s*```\s*([\w-]*)\s*$/.exec(l);
    if (fence) {
      if (m && !m[1]) { out.push({ fence: true, text: fence.lines.join('\n'), mono: !PROSE.test(fence.lang) }); fence = null; } else fence.lines.push(l);
    } else if (m) { if (buf.length) out.push({ fence: false, text: buf.join('\n') }); buf = []; fence = { lang: m[1], lines: [] }; }
    else buf.push(l);
  }
  if (fence) out.push({ fence: true, text: fence.lines.join('\n'), mono: !PROSE.test(fence.lang) });
  if (buf.length) out.push({ fence: false, text: buf.join('\n') });
  return out;
}
function Markdown({ text }: { text: string }) {
  return <>{splitFences(text).map((part, n) => {
    if (part.fence) return <CopyBlock key={n} text={part.text.replace(/^\n+|\n+$/g, '')} mono={part.mono} />;
    return part.text.split(/\n{2,}/).map((b) => b.replace(/^\s*\n|\n\s*$/g, '')).filter((b) => b.trim()).map((b, i) => {
      const lines = b.split('\n');
      // A quote (older chats, or a model that forgets): copyable, without the "> ".
      if (lines.every((l) => /^\s*>/.test(l))) return <CopyBlock key={`${n}-${i}`} text={lines.map((l) => l.replace(/^\s*> ?/, '')).join('\n')} />;
      if (lines.every((l) => /^\s*([-*]|\d+\.)\s/.test(l))) {
        return <ul key={`${n}-${i}`}>{lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*([-*]|\d+\.)\s/, ''), `${n}-${i}-${j}`)}</li>)}</ul>;
      }
      return <p key={`${n}-${i}`}>{lines.map((l, j) => <span key={j}>{j > 0 && <br />}{inline(l, `${n}-${i}-${j}`)}</span>)}</p>;
    });
  })}</>;
}

/* ---------- media ---------- */
function MediaThumb({ m, onOpen, size = 'md' }: { m: Media; onOpen: (m: Media) => void; size?: 'sm' | 'md' }) {
  const [src, setSrc] = useState(srcOf(m));
  useEffect(() => setSrc(srcOf(m)), [m.path, m.url]);
  const fallback = () => { if (src !== m.url) setSrc(m.url); };
  return (
    <button className={`thumb thumb-${size} thumb-${m.kind}`} onClick={() => onOpen(m)} title={m.path ?? m.assetId ?? m.url}>
      {m.kind === 'image' && <img src={src} loading="lazy" draggable={false} onError={fallback} />}
      {m.kind === 'video' && <video src={src} muted playsInline preload="metadata" onError={fallback} onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} />}
      {m.kind === 'audio' && <span className="thumb-glyph">♪</span>}
      {m.kind === 'file' && <span className="thumb-glyph">⇩</span>}
      <span className="thumb-kind">{m.kind === 'image' ? 'IMG' : m.kind === 'video' ? 'VID' : m.kind === 'audio' ? 'AUD' : 'FILE'}</span>
      {isFinal(m.path) && <span className="thumb-final" title="In 06-definitivi">★</span>}
      {m.save === 'saving' && <span className="thumb-save saving" title="In download in 05-lavorazione">↓</span>}
      {m.save === 'failed' && <span className="thumb-save failed" title={`Download non riuscito: ${m.saveError ?? ''}. Aprila per riprovare.`}>!</span>}
    </button>
  );
}

function TextView({ url }: { url: string }) {
  const [text, setText] = useState('…');
  useEffect(() => { void fetch(url).then((r) => r.text()).then((t) => setText(t.length > 200_000 ? `${t.slice(0, 200_000)}\n…` : t)).catch((e) => setText(String(e))); }, [url]);
  return <pre className="lb-text">{text}</pre>;
}

export type ToolKind = 'compare' | 'annotate' | 'text';
interface LightboxProps {
  items: Media[]; index: number; slug?: string; tick: number;
  onIndex: (i: number) => void; onClose: () => void; onUse: (m: Media) => void; onMoved: (from: string, to: string | null) => void;
  onTool: (kind: ToolKind, m: Media) => void; onRetry: (m: Media) => void;
}
/** Where a VIVID result stands on disk: in download, saved in the project, or failed with a retry. */
function SaveState({ m, onRetry }: { m: Media; onRetry: (m: Media) => void }) {
  if (m.save === 'saving') return <span className="save-state saving">In download…</span>;
  if (m.save === 'failed') return <span className="save-state failed" title={m.saveError}>Download non riuscito{m.saveError ? `: ${m.saveError}` : ''} <button className="link" onClick={() => onRetry(m)}>Riprova download</button></span>;
  if (m.path && m.url && !m.url.startsWith('vdesk-')) return <span className="save-state saved" title={m.path}>Salvato</span>;
  return null;
}
function Lightbox({ items, index, slug, tick, onIndex, onClose, onUse, onMoved, onTool, onRetry }: LightboxProps) {
  const m = items[index];
  const [meta, setMeta] = useState('');
  const [sure, setSure] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => { setMeta(''); setSure(false); setErr(''); setNote(''); }, [m?.url, m?.path]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if ((e.target as HTMLElement)?.tagName === 'IFRAME') return;
      if (e.key === 'ArrowRight' && index < items.length - 1) onIndex(index + 1);
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose, onIndex, index, items.length]);
  if (!m) return null;
  const src = srcOf(m);
  const name = (m.path && base(m.path)) || m.assetId || '';
  const promote = async () => {
    if (!slug || !m.path) return;
    try { onMoved(m.path, await desk.files.promote(slug, m.path)); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const trash = async () => {
    if (!slug || !m.path) return;
    if (!sure) { setSure(true); return; }
    try { await desk.files.trash(slug, m.path); onMoved(m.path, null); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const share = async () => {
    try { const r = await desk.files.share({ path: m.path, url: m.path ? undefined : m.url }); if (r !== 'menu') setNote(r === 'copied' ? 'Copiata negli appunti' : 'Mostrata nella cartella'); }
    catch (e) { setErr(errText(e)); }
  };
  const copy = async () => { try { await desk.files.copy({ path: m.path, url: m.path ? undefined : m.url }); setNote('Copiata negli appunti'); } catch (e) { setErr(errText(e)); } };
  const wide = m.kind === 'page' || m.kind === 'text';
  const image = m.kind === 'image';
  return (
    <div className="lightbox" onClick={onClose}>
      {index > 0 && <button className="lb-nav lb-prev" onClick={(e) => { e.stopPropagation(); onIndex(index - 1); }} title="Precedente (←)">‹</button>}
      {index < items.length - 1 && <button className="lb-nav lb-next" onClick={(e) => { e.stopPropagation(); onIndex(index + 1); }} title="Successivo (→)">›</button>}
      <div className={`lightbox-stage ${wide ? 'lb-wide' : ''}`} onClick={(e) => e.stopPropagation()}>
        {m.kind === 'image' && <img key={src} src={src} onLoad={(e) => setMeta(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)} />}
        {m.kind === 'video' && <video key={src} src={src} controls autoPlay loop onLoadedMetadata={(e) => setMeta(`${e.currentTarget.videoWidth}×${e.currentTarget.videoHeight} · ${e.currentTarget.duration.toFixed(1)} s`)} />}
        {m.kind === 'audio' && <audio key={src} src={src} controls autoPlay onLoadedMetadata={(e) => setMeta(`${e.currentTarget.duration.toFixed(1)} s`)} />}
        {/* No origin, no top navigation, no pop-ups: the page cannot reach Desk. vdesk-file adds a CSP with no network to send to. */}
        {m.kind === 'page' && <iframe key={`${src}-${tick}`} src={src} className="lb-page" sandbox={PREVIEW_SANDBOX} />}
        {m.kind === 'text' && <TextView key={`${src}-${tick}`} url={src} />}
        {m.kind === 'file' && <p className="muted">Anteprima non disponibile.</p>}
        {(image || m.kind === 'video' || m.kind === 'audio') && (
          <div className="lb-tools">
            {image && <button onClick={() => onTool('compare', m)} title="Mettila accanto a un'altra immagine del progetto">◫ Confronta</button>}
            {image && slug && <button onClick={() => onTool('annotate', m)} title="Segna cosa correggere e mandalo al ritocco">✎ Segna</button>}
            {image && slug && <button onClick={() => onTool('text', m)} title="Aggiungi titoli e testi e crea una grafica">T Testo</button>}
            <span className="lb-tools-sep" />
            <button onClick={() => void share()} title={desk.platform === 'darwin' ? 'Messaggi, AirDrop, Mail, WhatsApp…' : 'Copia negli appunti e mostra il file'}>↗ Condividi</button>
            {image && <button onClick={() => void copy()} title="Copia l'immagine negli appunti">⧉ Copia</button>}
            {note && <span className="faint small lb-note">{note}</span>}
          </div>
        )}
        <div className="lightbox-bar">
          <span className="lb-name mono" title={m.path ?? m.url}>{name}</span>
          <span className="mono faint">{[meta, fmtSize(m.size), items.length > 1 ? `${index + 1} / ${items.length}` : ''].filter(Boolean).join(' · ')}</span>
          <SaveState m={m} onRetry={onRetry} />
          {err && <span className="err small">{err}</span>}
          <span className="spacer" />
          {(m.kind === 'image' || m.kind === 'video' || m.kind === 'audio') && <button className="ghost" onClick={() => onUse(m)}>Usa nel messaggio</button>}
          {m.path && slug && !isFinal(m.path) && (m.kind === 'image' || m.kind === 'video' || m.kind === 'audio') && <button className="ghost accent" onClick={promote} title="Sposta in 06-definitivi">★ Definitivo</button>}
          {m.path && slug && <button className="ghost" onClick={trash}>{sure ? 'Sicuro? Cestino' : 'Cestino'}</button>}
          {m.path && <button className="ghost" onClick={() => desk.files.reveal(m.path!)}>{REVEAL}</button>}
          <button className="ghost" onClick={() => (m.path ? desk.files.open(m.path) : desk.openUrl(m.url))}>Apri</button>
          <button className="ghost" onClick={onClose}>Chiudi</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- chat items ---------- */
function ToolRow({ item, onOpen, onRetry }: { item: Extract<ChatItem, { kind: 'tool' }>; onOpen: (m: Media) => void; onRetry: (m: Media) => void }) {
  const [open, setOpen] = useState(false);
  const failed = (item.media ?? []).filter((m) => m.save === 'failed');
  return (
    <div className={`tool tool-${item.status}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-dot" />
        <span className="tool-name">{label(item.name)}</span>
        {toolHint(item.name, item.input) && <span className="tool-hint mono">{toolHint(item.name, item.input)}</span>}
        <span className={item.status === 'waiting' ? 'tool-status wait' : 'tool-status'}>{item.status === 'running' ? 'in corso' : item.status === 'waiting' ? 'in attesa della tua conferma' : item.status === 'done' ? '' : item.status === 'denied' ? 'non approvato' : 'errore'}</span>
        <span className="tool-caret">{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="tool-body">
          <div className="tool-label">input</div>
          <pre>{JSON.stringify(item.input, null, 2)}</pre>
          {item.output && <><div className="tool-label">risultato</div><pre>{prettyJson(item.output)}</pre></>}
        </div>
      )}
      {!!item.media?.length && showsResults(item.name) && (
        <div className="tool-media">{item.media.map((m) => <MediaThumb key={mediaKey(m)} m={m} onOpen={onOpen} />)}</div>
      )}
      {failed.length > 0 && (
        <div className="tool-save-err">
          {failed.length === 1 ? 'Un risultato non è stato salvato' : `${failed.length} risultati non sono stati salvati`} in 05-lavorazione{failed[0].saveError ? `: ${failed[0].saveError}` : ''}.
          <button className="link" onClick={() => failed.forEach(onRetry)}>Riprova download</button>
        </div>
      )}
    </div>
  );
}
/**
 * "Speso in questo progetto": the model's steps AND the generations (0.6.4 showed the model only,
 * so a turn that took 15 credits from the balance read 3 here). Generations are counted from the
 * job status, once per job; one never checked (still running, or not polled) is not in yet.
 */
function ProjectCost({ project }: { project: Project }) {
  const it = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 2 });
  const model = project.credits ?? 0; const jobs = project.jobTotal ?? 0;
  const total = Math.round((model + jobs) * 100) / 100;
  const title = [
    'Speso in questo progetto',
    project.costUsd ? `modelli Claude: $${project.costUsd.toFixed(2)} (account Anthropic)` : '',
    model ? `modello VIVID: ${it(model)} crediti` : '',
    jobs ? `generazioni: ${it(jobs)} crediti` : '',
    'Le generazioni contano quando il job risulta finito.',
  ].filter(Boolean).join('\n');
  return <span className="faint mono small" title={title}>${project.costUsd.toFixed(2)}{total ? ` · ${it(total)} cr` : ''}</span>;
}

function prettyJson(s: string) { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } }

function Item({ item, onOpen, onRetry }: { item: ChatItem; onOpen: (m: Media) => void; onRetry: (m: Media) => void }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="msg-user">
          <div className="bubble">{item.text}</div>
          {item.attachments.length > 0 && <div className="attach-list">{item.attachments.map((a) => <span key={a} className="chip" title={a}>{base(a)}</span>)}</div>}
        </div>
      );
    case 'text':
      return item.text ? <div className="msg-text"><Markdown text={item.text} /></div> : null;
    case 'tool':
      return <ToolRow item={item} onOpen={onOpen} onRetry={onRetry} />;
    case 'error':
      return <div className="msg-error">{item.text}</div>;
    case 'turn':
      return <div className="turn-sep"><span>{turnLine(item)}</span></div>;
  }
}

/** What the running turn is doing right now, for the working indicator. */
function activity(items: ChatItem[]): { label: string; since?: number } {
  let start = items.length - 1;
  while (start >= 0 && items[start].kind !== 'user') start--;
  const since = start >= 0 ? (items[start] as Extract<ChatItem, { kind: 'user' }>).at : undefined;
  const turn = items.slice(start + 1);
  const running = [...turn].reverse().find((x): x is Extract<ChatItem, { kind: 'tool' }> => x.kind === 'tool' && x.status === 'running');
  if (running) return { label: `${label(running.name)}${toolHint(running.name, running.input) ? ` · ${toolHint(running.name, running.input)}` : ''}`, since };
  const last = turn[turn.length - 1];
  if (last?.kind === 'text' && last.text) return { label: 'Scrive', since };
  return { label: turn.length ? 'Sta pensando al prossimo passo' : 'Sta pensando', since };
}

const ref = (m: Media) => m.path ?? m.assetId ?? m.url;
/** The message the compare view prepares for "Controllo AI". */
function compareRequest(a: Media, b: Media): string {
  return [
    'Confronta queste due immagini con vivid_compare_product: A è il riferimento (il prodotto vero), B è quella da controllare.',
    `A: ${ref(a)}`,
    `B: ${ref(b)}`,
    '',
    'Elenca le differenze del prodotto in B rispetto ad A (colori, materiali, ricami e decorazioni, forma, lunghezza, proporzioni, chiusure, scritte e loghi), dalla più evidente, e per ognuna dimmi come la correggeresti con un ritocco. Non correggere ancora niente.',
  ].join('\n');
}

let MODEL_NAMES: Record<string, string> = {};
const modelName = (id: string) => MODEL_NAMES[id]
  // Models outside the menu (Haiku, used by the SDK for small chores): claude-haiku-5-5 → Haiku 5.5.
  ?? id.replace(/^claude-([a-z]+)-(\d+)-(\d+)$/, (_, n: string, a: string, b: string) => `${n[0].toUpperCase()}${n.slice(1)} ${a}.${b}`).replace(/^vivid:/, '');

/** 1,44 $ · 11 min 52 s · Fable 5.2 + Sonnet 5.5 */
function turnLine(t: { costUsd: number; durationMs: number; credits?: number; model?: string; models?: string[] }): string {
  const it = (n: number, d: number) => n.toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d });
  const cost = t.credits !== undefined ? `${it(t.credits, 2)} crediti` : `${it(t.costUsd, t.costUsd < 0.1 ? 3 : 2)} $`;
  const s = Math.round(t.durationMs / 1000);
  const time = s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}` : `${s} s`;
  const models = (t.models ?? (t.model ? [t.model] : [])).map(modelName).join(' + ');
  return [cost, time, models].filter(Boolean).join(' · ');
}

function ModelSelect({ models, value, onChange, className }: { models: ModelOption[]; value: string; onChange: (id: string) => void; className?: string }) {
  const claude = models.filter((m) => m.engine === 'claude');
  const vivid = models.filter((m) => m.engine === 'vivid');
  // The configured model stays visible when the catalogue does not list it (no key yet, offline).
  const unknown = value && !models.some((m) => m.id === value);
  return (
    <select className={className} value={value} onChange={(e) => onChange(e.target.value)} title="Modello">
      {unknown && <option value={value}>{modelName(value)} (da verificare)</option>}
      <optgroup label="Claude · abbonamento">{claude.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</optgroup>
      {vivid.length > 0 && <optgroup label="VIVID · crediti">{vivid.map((m) => <option key={m.id} value={m.id} title={m.note}>{m.label}</option>)}</optgroup>}
    </select>
  );
}

/* ---------- files of the project folder ---------- */
const glyph = (name: string) => (IMG.test(name) ? '◩' : VID.test(name) ? '▶' : AUD.test(name) ? '♪' : PAGE.test(name) ? '◈' : TEXT.test(name) ? '≡' : '·');
type Open = (items: Media[], index: number) => void;

/* ---------- drag and drop inside the file panel ---------- */
const DND = 'application/x-vdesk-path';
const isInternalDrag = (e: React.DragEvent) => e.dataTransfer.types.includes(DND);
const dragProps = (path: string) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => { e.dataTransfer.setData(DND, path); e.dataTransfer.effectAllowed = 'move'; },
});
type MoveErr = (msg: string | null) => void;
/** Makes a folder (tile, tree row, breadcrumb) accept files dragged from the panel. */
function useDropInto(slug: string, dir: string, onErr: MoveErr) {
  const [over, setOver] = useState(false);
  const props = {
    onDragOver: (e: React.DragEvent) => { if (!isInternalDrag(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; setOver(true); },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => {
      if (!isInternalDrag(e)) return;
      e.preventDefault(); e.stopPropagation(); setOver(false);
      const from = e.dataTransfer.getData(DND);
      if (!from || from === dir) return;
      desk.files.move(slug, from, dir).then(() => onErr(null), (x: unknown) => onErr(String(x instanceof Error ? x.message : x).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
    },
  };
  return { over, props };
}
function DirTile({ d, slug, onCd, onErr }: { d: DirEntry; slug: string; onCd: (p: string) => void; onErr: MoveErr }) {
  const { over, props } = useDropInto(slug, d.path, onErr);
  return (
    <button className={`ftile fdir ${over ? 'drop-on' : ''}`} onClick={() => onCd(d.path)} title={d.path} {...dragProps(d.path)} {...props}>
      <span className="fdir-icon" />
      <span className="ftile-name">{d.name}</span>
      <span className="ftile-sub">{d.count ? `${d.count} elementi` : 'vuota'}</span>
    </button>
  );
}
function Crumb({ path, slug, label, onCd, onErr }: { path: string; slug: string; label: string; onCd: (p: string) => void; onErr: MoveErr }) {
  const { over, props } = useDropInto(slug, path, onErr);
  return <button className={over ? 'drop-on' : ''} onClick={() => onCd(path)} title={path} {...props}>{label}</button>;
}

function FileNode({ e, depth, slug, onOpen, onAttach, tick, onErr }: { e: DirEntry; depth: number; slug: string; onOpen: Open; onAttach: (p: string) => void; tick: number; onErr: MoveErr }) {
  const drop = useDropInto(slug, e.path, onErr);
  const [open, setOpen] = useState(false);
  const [kids, setKids] = useState<DirEntry[] | null>(null);
  useEffect(() => { if (open) void desk.files.list(slug, e.path).then(setKids); }, [open, tick, slug, e.path]);
  const click = () => {
    if (e.isDir) { setOpen(!open); return; }
    const m = localMedia(e.path, { size: e.size });
    if (m) onOpen([m], 0); else void desk.files.open(e.path);
  };
  return (
    <>
      <div className={`fnode ${drop.over ? 'drop-on' : ''}`} style={{ paddingLeft: 8 + depth * 14 }} {...dragProps(e.path)} {...(e.isDir ? drop.props : {})}>
        <button className="fname" onClick={click} onDoubleClick={() => !e.isDir && desk.files.open(e.path)} title={e.path}>
          <span className="ficon">{e.isDir ? (open ? '▾' : '▸') : glyph(e.name)}</span>{e.name}
        </button>
        {!e.isDir && <button className="fadd" title="Allega al messaggio" onClick={() => onAttach(e.path)}>+</button>}
      </div>
      {open && kids?.map((k) => <FileNode key={k.path} e={k} depth={depth + 1} slug={slug} onOpen={onOpen} onAttach={onAttach} tick={tick} onErr={onErr} />)}
    </>
  );
}

/** Folder view: tiles for sub-folders, QuickLook thumbnails for media, newest first. */
function FileGrid({ cwd, slug, tick, onCd, onOpen, onAttach, onErr }: { cwd: string; slug: string; tick: number; onCd: (p: string) => void; onOpen: Open; onAttach: (p: string) => void; onErr: MoveErr }) {
  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  useEffect(() => { void desk.files.list(slug, cwd).then(setEntries); }, [slug, cwd, tick]);
  if (!entries) return null;
  const dirs = entries.filter((e) => e.isDir);
  const files = entries.filter((e) => !e.isDir).sort((a, b) => b.mtime - a.mtime);
  const viewable = files.map((f) => localMedia(f.path, { size: f.size })).filter((x): x is Media => !!x);
  const open = (f: DirEntry) => {
    const i = viewable.findIndex((x) => x.path === f.path);
    if (i >= 0) onOpen(viewable, i); else void desk.files.open(f.path);
  };
  if (!dirs.length && !files.length) return <p className="faint small fgrid-empty">Cartella vuota.</p>;
  return (
    <div className="fgrid">
      {dirs.map((d) => <DirTile key={d.path} d={d} slug={slug} onCd={onCd} onErr={onErr} />)}
      {files.map((f) => (
        <div key={f.path} className="ftile ffile" {...dragProps(f.path)}>
          <button className="ftile-hit" onClick={() => open(f)} onDoubleClick={() => desk.files.open(f.path)} title={f.path}>
            {IMG.test(f.name) || VID.test(f.name)
              ? <img className="ftile-img" src={thumbUrl(f.path, f.mtime)} loading="lazy" draggable={false} onError={(e) => { e.currentTarget.style.display = 'none'; }} />
              : <span className="ftile-glyph">{glyph(f.name)}<small>{f.name.split('.').pop()}</small></span>}
            {VID.test(f.name) && <span className="thumb-kind">VID</span>}
          </button>
          <div className="ftile-foot">
            <span className="ftile-name" title={f.name}>{f.name}</span>
            <button className="fadd" title="Allega al messaggio" onClick={() => onAttach(f.path)}>+</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function FilePanel({ project, tick, onOpen, onAttach }: { project: Project; tick: number; onOpen: Open; onAttach: (p: string) => void }) {
  const root = project.folder ?? project.dir ?? '';
  const [cwd, setCwd] = useState(root);
  const [view, setView] = useState<'grid' | 'tree'>(() => (localStorage.getItem('fileView') as 'grid' | 'tree') ?? 'grid');
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [layout, setLayout] = useState(true);
  const [moveErr, setMoveErr] = useState<string | null>(null);
  useEffect(() => { setCwd(root); }, [root]);
  useEffect(() => { void desk.projects.hasLayout(project.slug).then(setLayout); }, [project.slug, tick]);
  useEffect(() => { if (view === 'tree') void desk.files.list(project.slug).then(setEntries); }, [project.slug, tick, view]);
  const setV = (v: 'grid' | 'tree') => { setView(v); localStorage.setItem('fileView', v); };
  const rel = cwd.startsWith(root) ? cwd.slice(root.length).split(/[\\/]/).filter(Boolean) : [];
  const prepare = async () => { await desk.projects.applyLayout(project.slug); setLayout(true); };
  return (
    <div className="files">
      <div className="files-bar">
        <nav className="crumbs">
          <Crumb path={root} slug={project.slug} label={base(root) || 'cartella'} onCd={setCwd} onErr={setMoveErr} />
          {view === 'grid' && rel.map((part, i) => (
            <span key={i}><span className="faint"> / </span><Crumb path={[root, ...rel.slice(0, i + 1)].join(desk.sep)} slug={project.slug} label={part} onCd={setCwd} onErr={setMoveErr} /></span>
          ))}
        </nav>
        <span className="spacer" />
        <div className="seg">
          <button className={view === 'grid' ? 'on' : ''} onClick={() => setV('grid')} title="Galleria">▦</button>
          <button className={view === 'tree' ? 'on' : ''} onClick={() => setV('tree')} title="Elenco">☰</button>
        </div>
      </div>
      {moveErr && <p className="err small fmove-err" onClick={() => setMoveErr(null)}>{moveErr}</p>}
      {!layout && cwd === root && (
        <div className="layout-card">
          <div><strong>Prepara le cartelle</strong><p className="faint small">brief, brand kit, sorgenti, previz three.js, in lavorazione, definitivi, montaggio. I file che ci sono restano dove sono.</p></div>
          <button className="primary" onClick={() => void prepare()}>Crea</button>
        </div>
      )}
      {view === 'grid'
        ? <FileGrid cwd={cwd} slug={project.slug} tick={tick} onCd={setCwd} onOpen={onOpen} onAttach={onAttach} onErr={setMoveErr} />
        : entries.length === 0 ? <p className="faint small">Cartella vuota.</p> : entries.map((e) => <FileNode key={e.path} e={e} depth={0} slug={project.slug} onOpen={onOpen} onAttach={onAttach} tick={tick} onErr={setMoveErr} />)}
    </div>
  );
}

/* ---------- settings ---------- */
type KeyCheck = { ok: boolean; invalid?: boolean; info?: string; error?: string };
/** Same order as main: an executor helps only when it is cheaper than the director. */
const executorTier = (m: string) => (!m ? 9 : /haiku/.test(m) ? 0 : /sonnet/.test(m) ? 1 : 2);

function SettingsPanel({ settings, onClose, onSaved }: { settings: Settings; onClose: () => void; onSaved: (s: Settings) => void }) {
  const [vividKey, setVividKey] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [model, setModel] = useState(settings.model);
  const [effort, setEffort] = useState(settings.effort);
  const [confirmSpend, setConfirmSpend] = useState(settings.confirmSpend);
  const [advisor, setAdvisor] = useState(settings.advisor);
  const [executor, setExecutor] = useState(settings.executor);
  const [turnCap, setTurnCap] = useState(String(settings.turnCreditCap));
  /** Outcome of the last key check, per key: shown under the field. */
  const [checks, setChecks] = useState<{ vivid?: KeyCheck; anthropic?: KeyCheck }>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const vividModels = settings.models.filter((m) => m.engine === 'vivid');
  const isVivid = model.startsWith('vivid:');
  // The configured advisor stays visible when the catalogue does not list it (no key yet, offline).
  const advisorUnknown = !!advisor && !vividModels.some((m) => m.id === advisor);
  /**
   * New keys are checked before they are saved: a key the service refuses is not saved and the
   * panel says so; a check that cannot reach the service saves the key and says it is unverified.
   */
  const save = async () => {
    setSaving(true); setSaved(false);
    const next: typeof checks = {};
    if (vividKey) next.vivid = await desk.settings.checkKey('vivid', vividKey);
    if (anthropicKey) next.anthropic = await desk.settings.checkKey('anthropic', anthropicKey);
    setChecks(next);
    const patch: Record<string, unknown> = { model, effort, confirmSpend, advisor, executor };
    const cap = Number(turnCap.replace(',', '.'));
    if (turnCap.trim() !== '' && Number.isFinite(cap) && cap >= 0) patch.turnCreditCap = cap;
    if (vividKey && !next.vivid?.invalid) patch.vividKey = vividKey;
    if (anthropicKey && !next.anthropic?.invalid) patch.anthropicKey = anthropicKey;
    onSaved(await desk.settings.set(patch));
    setSaving(false);
    if (next.vivid && !next.vivid.invalid) setVividKey('');
    if (next.anthropic && !next.anthropic.invalid) setAnthropicKey('');
    // With a key checked the panel stays open on the verdict; otherwise it closes as before.
    if (next.vivid || next.anthropic) setSaved(true); else onClose();
  };
  const remove = async (kind: 'vivid' | 'anthropic') => {
    onSaved(await desk.settings.set(kind === 'vivid' ? { vividKey: '' } : { anthropicKey: '' }));
    setChecks((c) => ({ ...c, [kind]: { ok: true, info: 'Key rimossa' } }));
  };
  const verdict = (c?: KeyCheck) => c && (
    <span className={`key-check ${c.ok ? 'ok' : c.invalid ? 'bad' : 'warn'}`}>
      {c.ok ? `✓ ${c.info === 'Key rimossa' ? c.info : `Key valida${c.info ? ` · ${c.info}` : ''}`}` : c.invalid ? `✕ ${c.error}: non l'ho salvata` : `! ${c.error}. L'ho salvata senza verifica`}
    </span>
  );
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="eyebrow">Impostazioni</div>
        <div className="modal-body">
          {settings.keyStorage === 'session' && (
            <p className="key-session" data-key-session>
              {settings.keyNotice ?? 'Questo computer non può cifrare le key: quelle che inserisci valgono solo finché Desk resta aperto e non vengono scritte sul disco.'}
            </p>
          )}
          <label>API key VIVID
            <input type="password" placeholder={settings.hasVividKey ? (settings.vividKeySource === 'env' ? 'presa da VIVID_API_KEY' : settings.keyStorage === 'session' ? '•••• solo per questa sessione' : '•••• salvata') : 'vk_…'} value={vividKey} onChange={(e) => setVividKey(e.target.value)} />
            <small>Da vividai.tv → Impostazioni → API key. {settings.keyStorage === 'session' ? 'Non viene salvata: vale fino alla chiusura di Desk.' : desk.platform === 'darwin' ? 'Resta cifrata nel portachiavi del Mac.' : desk.platform === 'win32' ? 'Resta cifrata con la protezione dati di Windows.' : 'Resta cifrata sul computer.'}</small>
            {verdict(checks.vivid)}
            {settings.vividKeySource === 'settings' && <button className="link" onClick={() => void remove('vivid')}>Rimuovi la key salvata</button>}
          </label>
          <label>API key Anthropic {settings.claudeLogin ? '(facoltativa)' : '(per i modelli Claude)'}
            <input type="password" placeholder={settings.hasAnthropicKey ? (settings.keyStorage === 'session' ? '•••• solo per questa sessione' : '•••• salvata') : 'sk-ant-…'} value={anthropicKey} onChange={(e) => setAnthropicKey(e.target.value)} />
            <small>{settings.claudeLogin ? "Vuota = usa l'accesso di Claude Code già fatto su questo computer." : 'Da console.anthropic.com. Senza key usa i modelli VIVID, pagati in crediti.'}</small>
            {verdict(checks.anthropic)}
            {settings.hasAnthropicKey && <button className="link" onClick={() => void remove('anthropic')}>Rimuovi la key salvata</button>}
          </label>
          <div className="row2">
            <label>Modello
              <ModelSelect models={settings.models} value={model} onChange={setModel} />
              <small>{isVivid ? `Pagato in crediti VIVID${settings.models.find((m) => m.id === model)?.note ? ` (${settings.models.find((m) => m.id === model)?.note})` : ''}.` : settings.hasAnthropicKey ? 'Con la tua API key Anthropic.' : settings.claudeLogin ? 'Con il tuo accesso Claude.' : 'Serve la API key Anthropic qui sopra.'}</small>
            </label>
            <label>Ragionamento
              <select value={effort} onChange={(e) => setEffort(e.target.value as Settings['effort'])}>
                <option value="low">basso</option><option value="medium">medio</option><option value="high">alto</option><option value="xhigh">molto alto</option>
              </select>
            </label>
          </div>
          {isVivid && (
            <label>Consulente
              <select value={advisor} onChange={(e) => setAdvisor(e.target.value)}>
                <option value="">nessuno</option>
                {advisorUnknown && <option value={advisor}>{modelName(advisor)} (da verificare)</option>}
                {vividModels.filter((m) => m.id !== model).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
              <small>{advisor && advisor !== model ? `Il modello che lavora gli chiede le decisioni creative e quelle che costano: il lavoro di routine resta sul modello economico.${advisorUnknown ? ' Non è ancora nel catalogo che vedo: lo verifico quando la key VIVID funziona.' : ''}` : 'Il modello lavora e decide da solo.'}</small>
            </label>
          )}
          {!isVivid && (
            <label>Esecutore
              <select value={executor} onChange={(e) => setExecutor(e.target.value)}>
                <option value="">nessuno</option>
                {settings.models.filter((m) => m.engine === 'claude').map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
              <small>{executorTier(executor) < executorTier(model) ? `${modelName(model)} fa da regista: capisce la richiesta, sceglie inquadrature e prompt, giudica i risultati. ${modelName(executor)} fa i passaggi di routine (attese, download, file, montaggio) con un contesto suo, molto più piccolo.` : executor ? 'Non è più economico del modello scelto: il modello lavora da solo.' : 'Il modello fa tutto da solo.'}</small>
            </label>
          )}
          <label>Avvisami dopo
            <span className="cap-row"><input type="number" min={0} step={5} value={turnCap} onChange={(e) => setTurnCap(e.target.value)} /> crediti per turno</span>
            <small>{Number(turnCap) > 0 ? `Tra una chiamata e l'altra controllo il saldo: passati ${turnCap} crediti (modelli e generazioni insieme) ti chiedo se continuare, anche in modalità automatica. È un avviso, non un blocco: la chiamata che supera la soglia è già spesa. Se il saldo non si legge, ogni generazione chiede conferma.` : 'Nessun avviso: il turno va avanti finché non ha finito.'}</small>
          </label>
          <label className="check"><input type="checkbox" checked={confirmSpend} onChange={(e) => setConfirmSpend(e.target.checked)} /> Chiedimi conferma prima di ogni generazione che spende crediti</label>
          <small>I passaggi del modello VIVID e le domande al consulente spendono crediti senza chiedere ogni volta: contano nell'avviso qui sopra e nel totale del progetto.</small>
          <small className="faint mono">Progetti in {settings.projectsDir}</small>
        </div>
        <div className="modal-actions">
          {saved && <span className="faint small">Impostazioni salvate.</span>}
          <span className="spacer" />
          <button className="ghost" onClick={onClose}>{saved ? 'Chiudi' : 'Annulla'}</button>
          <button className="primary" disabled={saving} onClick={() => void save()}>{saving ? 'Verifico…' : 'Salva'}</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- app ---------- */
interface Permission { requestId: string; tool: string; input: unknown; reason: string; project?: string; spent?: number | null }
const isSpend = (reason: string) => reason.startsWith('Spende crediti');

const STARTERS = [
  'Ho una foto del prodotto: fammi 3 scatti per la scheda e-commerce su fondo chiaro',
  'Trasforma la mia ultima immagine in un video verticale di 6 secondi',
  'Fammi vedere gli ultimi 12 asset della galleria',
  'Quanti crediti ho e quanto costa un video con Seedance 2.5?',
  'Guarda le foto di questa cartella e dimmi quali sono buone per la scheda prodotto',
];

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);
  /** After a renderer crash the window is reopened: say so, and that the work went on. */
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => { void desk.notice().then(setNotice); }, []);
  const [perms, setPerms] = useState<Permission[]>([]);
  /**
   * The composer belongs to the project on screen: text and attachments are kept per project
   * ('' = the blank "Nuovo progetto" screen). In 0.6.4 one shared draft followed the user from
   * client A to client B, files included.
   */
  const [drafts, setDrafts] = useState<Record<string, { text: string; files: string[] }>>({});
  const draftKey = project?.slug ?? '';
  const draft = drafts[draftKey]?.text ?? '';
  const attachments = drafts[draftKey]?.files ?? [];
  const editDraft = (key: string, fn: (d: { text: string; files: string[] }) => { text: string; files: string[] }) =>
    setDrafts((all) => ({ ...all, [key]: fn(all[key] ?? { text: '', files: [] }) }));
  const setDraft = (v: string | ((t: string) => string), key = draftKey) => editDraft(key, (d) => ({ ...d, text: typeof v === 'function' ? v(d.text) : v }));
  const setAttachments = (v: string[] | ((f: string[]) => string[]), key = draftKey) => editDraft(key, (d) => ({ ...d, files: typeof v === 'function' ? v(d.files) : v }));
  const [dragging, setDragging] = useState(false);
  const [lightbox, setLightbox] = useState<{ items: Media[]; index: number } | null>(null);
  const [tool, setTool] = useState<{ kind: ToolKind; m: Media } | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // Column widths, dragged on the borders like VS Code; saved between sessions.
  const SIDE = 236, GAL = 340, CHAT_MIN = 380;
  const stored = (k: string, d: number) => { const v = Number(localStorage.getItem(k)); return Number.isFinite(v) && v > 0 ? v : d; };
  const [sideW, setSideW] = useState(() => stored('sideWidth', SIDE));
  const [galW, setGalW] = useState(() => stored('galleryWidth', localStorage.getItem('wideGallery') === '1' ? Math.round(innerWidth * 0.48) : GAL));
  const wide = galW >= 480;
  const fit = useCallback((side: number, gal: number) => {
    const s = Math.min(420, Math.max(180, side));
    const g = Math.min(innerWidth - s - CHAT_MIN, Math.max(260, gal));
    return [s, Math.max(260, g)] as const;
  }, []);
  useEffect(() => { localStorage.setItem('sideWidth', String(sideW)); localStorage.setItem('galleryWidth', String(galW)); }, [sideW, galW]);
  useEffect(() => {
    const onResize = () => { const [s, g] = fit(sideW, galW); setSideW(s); setGalW(g); };
    addEventListener('resize', onResize); return () => removeEventListener('resize', onResize);
  }, [sideW, galW, fit]);
  const [resizing, setResizing] = useState(false);
  const startResize = (which: 'side' | 'gal') => (e: ReactPointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX, s0 = sideW, g0 = galW;
    setResizing(true);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      const [s, g] = which === 'side' ? fit(s0 + dx, g0) : fit(s0, g0 - dx);
      setSideW(s); setGalW(g);
    };
    const up = () => { setResizing(false); removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };
  const [showSettings, setShowSettings] = useState(false);
  const moreRef = useRef<HTMLDetailsElement>(null);
  const [tab, setTab] = useState<'media' | 'files'>('media');
  const [fileTick, setFileTick] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const slugRef = useRef<string | null>(null);
  slugRef.current = project?.slug ?? null;

  const refreshAccount = useCallback(() => { void desk.account().then(setAccount); }, []);
  const refreshProjects = useCallback(() => { void desk.projects.list().then(setProjects); }, []);

  /** Leaving a project that never got a message: it goes (folder untouched → Trash). */
  const leave = useCallback(async (next: string | null) => {
    const prev = slugRef.current;
    if (prev && prev !== next && (await desk.projects.discardIfEmpty(prev).catch(() => false))) refreshProjects();
  }, [refreshProjects]);

  const openProject = useCallback(async (slug: string) => {
    void leave(slug);
    const p = (await desk.projects.get(slug)) as Project;
    setProject(p); setBusy(!!p.busy); setPerms(p.perms ?? []);
    localStorage.setItem('lastProject', slug);
  }, []);

  useEffect(() => {
    void desk.settings.get().then((s: Settings) => { setSettings(s); if (!s.hasVividKey) setShowSettings(true); });
    refreshAccount();
    // Empty projects left by older versions ("Progetto 04 dic" never used) go first.
    void desk.projects.prune(localStorage.getItem('lastProject') ?? undefined).catch(() => 0).then(() => desk.projects.list()).then((list: ProjectSummary[]) => {
      setProjects(list);
      const last = localStorage.getItem('lastProject');
      const pick = list.find((p) => p.slug === last) ?? list[0];
      if (pick) void openProject(pick.slug);
    });
  }, [openProject, refreshAccount]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => desk.agent.onEvent((raw) => {
    const e = raw as AgentEvent;
    if (e.type === 'open') { if (e.slug !== slugRef.current) void openProject(e.slug); return; }
    if (e.type === 'permission' || e.type === 'busy') refreshProjects();
    if (e.slug !== slugRef.current) return;
    if (e.type === 'item') {
      setProject((p) => {
        if (!p) return p;
        const items = [...p.items];
        const i = items.findIndex((x) => x.id === e.item.id);
        if (i >= 0) items[i] = e.item; else items.push(e.item);
        return { ...p, items };
      });
    } else if (e.type === 'delta') {
      setProject((p) => p && ({ ...p, items: p.items.map((x) => (x.id === e.id && x.kind === 'text' ? { ...x, text: x.text + e.text } : x)) }));
    } else if (e.type === 'busy') {
      setBusy(e.busy);
      if (!e.busy) { setPerms([]); refreshAccount(); refreshProjects(); setFileTick((x) => x + 1); }
    } else if (e.type === 'permission') {
      setPerms((ps) => [...ps, { requestId: e.requestId, tool: e.tool, input: e.input, reason: e.reason, project: e.project, spent: e.spent }]);
    } else if (e.type === 'cost') {
      setProject((p) => p && ({ ...p, costUsd: e.costUsd, credits: e.credits, jobTotal: e.jobCredits }));
    }
  }), [refreshAccount, refreshProjects, openProject]);

  // The open project's folder is watched: new files show up without "Aggiorna".
  useEffect(() => { void desk.files.watch(project?.slug ?? null); }, [project?.slug]);
  useEffect(() => desk.files.onChanged((slug) => { if (slug === slugRef.current) setFileTick((x) => x + 1); }), []);

  // The chat follows the newest message unless the user scrolled up to read; then a button brings it back.
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const toBottom = useCallback(() => {
    const el = scroller.current; if (!el) return;
    stick.current = true; setAway(false);
    el.style.scrollBehavior = 'auto'; el.scrollTop = el.scrollHeight; el.style.scrollBehavior = '';
  }, []);
  const onScroll = () => {
    const el = scroller.current; if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = near; setAway(!near);
  };
  useEffect(() => { if (stick.current) toBottom(); }, [project?.items, perms, busy, toBottom]);
  useEffect(() => { stick.current = true; requestAnimationFrame(toBottom); }, [project?.slug, toBottom]);
  // Images and previews grow the thread after they load: keep following.
  useEffect(() => {
    const el = scroller.current?.querySelector('.thread');
    if (!el) return;
    const ro = new ResizeObserver(() => { if (stick.current) toBottom(); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [project?.slug, toBottom]);

  const media = useMemo(() => {
    const all: Media[] = [];
    // Older chats may still hold catalogue lookups saved as results: leave them out.
    // Results of earlier chats (closed with Nuova chat) stay in the panel.
    all.push(...(project?.pastMedia ?? []));
    for (const it of project?.items ?? []) if (it.kind === 'tool' && it.media && showsResults(it.name)) all.push(...it.media);
    return uniqueMedia(all);
  }, [project?.items, project?.pastMedia]);

  const openMedia = (m: Media) => {
    const i = media.findIndex((x) => mediaKey(x) === mediaKey(m));
    setLightbox(i >= 0 ? { items: media, index: i } : { items: [m], index: 0 });
  };
  const openList = (items: Media[], index: number) => setLightbox({ items, index });
  /** "Riprova download": main fetches the same asset again; the rows update as it goes. */
  const retry = async (m: Media) => {
    if (!project) return;
    const p = (await desk.results.retry(project.slug, mediaKey(m))) as Project;
    setProject((cur) => (cur && cur.slug === p.slug ? { ...cur, items: p.items, pastMedia: p.pastMedia } : cur));
    setFileTick((x) => x + 1);
  };
  /** A file was promoted (to = new path) or trashed (to = null): previews follow it. */
  const onMoved = async (from: string, to: string | null) => {
    setLightbox((lb) => {
      if (!lb) return lb;
      const items = to ? lb.items.map((x) => (x.path === from ? { ...x, path: to, ...(x.url.startsWith('vdesk-file:') ? { url: fileUrl(to) } : {}) } : x)) : lb.items.filter((x) => x.path !== from);
      if (!items.length) return null;
      return { items, index: Math.min(lb.index, items.length - 1) };
    });
    if (project) { const p = (await desk.projects.get(project.slug)) as Project; setProject((cur) => (cur && cur.slug === p.slug ? { ...cur, items: p.items } : cur)); }
    setFileTick((x) => x + 1);
  };
  const toggleWide = () => { const [s, g] = fit(sideW, wide ? GAL : Math.round(innerWidth * 0.48)); setSideW(s); setGalW(g); };

  if (settings) MODEL_NAMES = Object.fromEntries(settings.models.map((m) => [m.id, m.label]));
  const setModel = async (id: string) => setSettings(await desk.settings.set({ model: id }));
  /**
   * Automatic = spending calls go ahead without asking. The ones already waiting in THIS project
   * go ahead too (main approves them); waiting ones in other projects still need their own yes.
   */
  const setAuto = async (on: boolean) => {
    setSettings(await desk.settings.set({ confirmSpend: !on }, project?.slug));
    if (on) setPerms((ps) => ps.filter((p) => p.reason !== 'Spende crediti'));  // the blind-cap ones keep asking
    refreshProjects();
  };

  const newChat = async () => { if (project) setProject(await desk.projects.newSession(project.slug)); };

  const openFolder = async () => {
    const p = (await desk.projects.openFolder()) as Project | null;
    if (!p) return;
    void leave(p.slug);
    refreshProjects();
    setProject(p); setBusy(false); setPerms([]); setTab('files');
    localStorage.setItem('lastProject', p.slug);
  };

  /**
   * A new project exists only once it has a first message: until then the screen is
   * blank, and the first sentence becomes its name (and folder).
   */
  const newProject = async () => {
    await leave(null);
    setProject(null); setBusy(false); setPerms([]); setTab('media');
    localStorage.removeItem('lastProject');
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  const submit = async (text = draft) => {
    const t = text.trim();
    if (!t || busy) return;
    let p = project;
    if (!p) {
      p = (await desk.projects.create(titleFrom(t))) as Project;
      setProject(p); refreshProjects(); localStorage.setItem('lastProject', p.slug);
    } else if (!p.dir && !p.items.some((x) => x.kind === 'user') && isDefaultName(p.name)) {
      // An old-style "Progetto 04 dic" gets its name from the first message too.
      const name = titleFrom(t);
      void desk.projects.rename(p.slug, name).then(refreshProjects);
      setProject({ ...p, name });
    }
    // The draft that was sent is the one on screen: the blank screen's ('') when it made the project.
    const sent = attachments;
    setDrafts((all) => { const { [draftKey]: _gone, [p!.slug]: _new, ...rest } = all; return rest; });
    stick.current = true;
    await desk.agent.send(p.slug, t, sent);
  };

  /** scope 'turn': this call and every spending call of the same turn, in this project only. */
  const answer = (requestId: string, ok: boolean, scope: 'once' | 'turn' = 'once') => {
    if (!project) return;
    void desk.agent.permission(project.slug, requestId, ok, scope);
    setPerms((ps) => ps.filter((x) => x.requestId !== requestId && !(scope === 'turn' && ok && isSpend(x.reason))));
    setTimeout(refreshProjects, 100);
  };

  /** A tool hands the chat a ready message: it waits in the composer, the user reads it and sends it. */
  const toComposer = (text: string, files: string[]) => {
    setDraft(text);
    setAttachments((a) => [...new Set([...a, ...files])]);
    requestAnimationFrame(() => { const el = composerRef.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  };

  const useMedia = (m: Media) => {
    if (m.path) setAttachments((a) => [...new Set([...a, m.path!])]);
    else setDraft((d) => `${d}${d && !d.endsWith(' ') ? ' ' : ''}[asset ${m.assetId ?? m.url}] `);
    setLightbox(null);
  };

  const attach = (paths: string[], key = draftKey) => { if (paths.length) setAttachments((a) => [...new Set([...a, ...paths])], key); };

  /** Files with a path on disk are attached as they are; bytes with no file behind them are saved first. */
  const attachFiles = async (files: File[]) => {
    // Saving pasted bytes takes a moment: the files go to the draft they were dropped on, even if the user moved on.
    const key = draftKey;
    const out: string[] = [];
    for (const [i, f] of files.entries()) {
      const path = desk.files.pathOf(f);
      if (path) { out.push(path); continue; }
      if (!f.size) continue;
      const ext = f.name.match(/\.[a-z0-9]{2,5}$/i)?.[0] ?? `.${(f.type.split('/')[1] || 'bin').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '')}`;
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
      const name = f.name && f.name !== `image${ext}` ? f.name : `incollata-${stamp}${files.length > 1 ? `-${i + 1}` : ''}${ext}`;
      try { out.push(await desk.files.attachBytes(project?.slug ?? null, name, new Uint8Array(await f.arrayBuffer()))); } catch (err) { console.warn('attach', err); }
    }
    attach(out, key);
    if (out.length && key === (slugRef.current ?? '')) requestAnimationFrame(() => composerRef.current?.focus());
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDragging(false);
    if (isInternalDrag(e)) return;
    void attachFiles(Array.from(e.dataTransfer.files));
  };

  /**
   * Paste: files copied in Finder/Explorer arrive as paths, a screenshot or a copied picture as
   * bytes. Text, including text copied with a picture of itself (Word, Excel), pastes as text.
   */
  const onPaste = (e: React.ClipboardEvent) => {
    const t = e.target as HTMLElement;
    if ((t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) && t !== composerRef.current) return;
    const fromOs = desk.files.clipPaths();
    if (fromOs.length) { e.preventDefault(); attach(fromOs); return; }
    const files = Array.from(e.clipboardData.items).filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter((f): f is File => !!f);
    if (!files.length) return;
    if (e.clipboardData.getData('text/plain').trim()) return;
    e.preventDefault();
    void attachFiles(files);
  };

  return (
    <div className={`app ${wide ? 'wide' : ''} ${resizing ? 'resizing' : ''}`} style={{ gridTemplateColumns: `${sideW}px minmax(${CHAT_MIN}px, 1fr) ${galW}px` }} onDragOver={(e) => { e.preventDefault(); if (!isInternalDrag(e)) setDragging(true); }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }} onDrop={onDrop} onPaste={onPaste}>
      <div className="splitter" style={{ left: sideW - 3 }} onPointerDown={startResize('side')} onDoubleClick={() => { const [s, g] = fit(SIDE, galW); setSideW(s); setGalW(g); }} title="Trascina per allargare · doppio clic: misura iniziale" />
      <div className="splitter" style={{ right: galW - 3 }} onPointerDown={startResize('gal')} onDoubleClick={() => { const [s, g] = fit(sideW, GAL); setSideW(s); setGalW(g); }} title="Trascina per allargare · doppio clic: misura iniziale" />
      <aside className="side">
        <div className="brand"><span className="wordmark">VIVID</span><span className="brand-sub">desk</span></div>
        <div className="new-row">
          <button className="new" onClick={newProject}>+ Nuovo progetto</button>
          <button className="new" onClick={openFolder} title="Lavora dentro una cartella che hai già, come in VSCode">Apri cartella…</button>
        </div>
        <nav className="plist">
          {projects.map((p) => (
            <button key={p.slug} className={`pitem ${p.slug === project?.slug ? 'on' : ''}`} onClick={() => openProject(p.slug)} title={p.dir}>
              <span>{p.dir && <span className="pfolder">▣ </span>}{p.name}</span>
              {p.waiting ? <em className="pwait" title="Aspetta la tua conferma">conferma</em> : p.busy ? <em className="pbusy" title="Sta lavorando" /> : null}
              <small>{new Date(p.updatedAt).toLocaleDateString('it-IT', { day: '2-digit', month: 'short' })}</small>
            </button>
          ))}
        </nav>
        <div className="acct">
          {account && !account.error && <>
            <div className="credits"><span className="credits-n">{account.credits?.toLocaleString('it-IT', { maximumFractionDigits: 2 })}</span><span className="faint"> crediti</span></div>
            <div className="faint small">{account.name ?? account.email} · {account.plan}</div>
          </>}
          {account?.error && <div className="err small">VIVID: {account.error}</div>}
          <button className="link" onClick={() => setShowSettings(true)}>Impostazioni</button>
        </div>
      </aside>

      <main className="center">
        {notice && (
          <div className="desk-notice" role="status" data-desk-notice>
            <span>{notice} Il lavoro in corso è continuato: la chat qui sotto è aggiornata.</span>
            <button className="link" onClick={() => setNotice(null)}>Chiudi</button>
          </div>
        )}
        <header className="top">
          {project ? (
            <input className="ptitle" value={project.name} onChange={(e) => setProject({ ...project, name: e.target.value })}
              onBlur={(e) => { void desk.projects.rename(project.slug, e.target.value).then(refreshProjects); }} />
          ) : <span className="ptitle">VIVID Desk</span>}
          <span className="spacer" />
          {project && <>
            {settings && <ModelSelect className="model-pick" models={settings.models} value={settings.model} onChange={(id) => void setModel(id)} />}
            <ProjectCost project={project} />
            <button className="ghost top-wide" onClick={() => desk.projects.reveal(project.slug)}>{REVEAL}</button>
            <button className="ghost top-wide" disabled={busy} onClick={() => void newChat()}>Nuova chat</button>
            {/* Narrow chat column: the secondary actions fold into a menu (styles.css, container query). */}
            <details className="top-more" ref={moreRef}>
              <summary className="ghost" title="Altre azioni">⋯</summary>
              <div className="top-menu">
                <button onClick={() => { moreRef.current?.removeAttribute('open'); void desk.projects.reveal(project.slug); }}>Mostra in {REVEAL}</button>
                <button disabled={busy} onClick={() => { moreRef.current?.removeAttribute('open'); void newChat(); }}>Nuova chat</button>
              </div>
            </details>
          </>}
        </header>

        <div className="scroll" ref={scroller} onScroll={onScroll}>
          {(!project || project.items.length === 0) && (
            <div className="empty">
              <div className="eyebrow">VIVID Desk</div>
              <h1>Cosa <em>creiamo</em> oggi?</h1>
              <p className="muted">Trascina qui foto, video o audio, oppure apri una cartella: il modello lavora sui suoi file e con i tuoi strumenti VIVID, e ti mostra i risultati a destra.</p>
              <div className="starters">{STARTERS.map((s) => <button key={s} onClick={() => setDraft(s)}>{s}</button>)}</div>
            </div>
          )}
          <div className="thread">
            {project?.items.map((it) => <Item key={it.id} item={it} onOpen={openMedia} onRetry={(m) => void retry(m)} />)}
            {busy && perms.length === 0 && <Thinking {...activity(project?.items ?? [])} />}
          </div>
        </div>

        <div className="composer">
          {away && <button className="to-bottom" onClick={toBottom} title="Vai all'ultimo messaggio">↓</button>}
          {perms.length > 0 && (
            <div className="perm-dock">
              {perms.map((p) => (
                <div key={p.requestId} className="perm">
                  <div className="perm-head"><span className="perm-dot" />Serve la tua conferma per continuare</div>
                  <div className="perm-title">{p.reason}: <strong>{label(p.tool)}</strong></div>
                  {isSpend(p.reason) && (
                    <div className="perm-facts small">
                      <span>Progetto <strong>{p.project ?? project?.name}</strong></span>
                      <span>{typeof p.spent === 'number' ? `Questo turno ha speso finora ${p.spent.toLocaleString('it-IT', { maximumFractionDigits: 2 })} crediti${settings?.turnCreditCap ? ` (avviso dopo ${settings.turnCreditCap})` : ''}` : 'Il costo della chiamata dipende da modello e durata: lo trovi nei Dettagli e nel listino modelli'}</span>
                    </div>
                  )}
                  <details><summary>Dettagli</summary><pre>{typeof (p.input as { command?: unknown })?.command === 'string' ? (p.input as { command: string }).command : JSON.stringify(p.input, null, 2)}</pre></details>
                  <div className="perm-actions">
                    <button className="ghost" onClick={() => answer(p.requestId, false)}>No</button>
                    {isSpend(p.reason) && <button className="ghost" onClick={() => answer(p.requestId, true, 'turn')} title="Questa e le prossime chiamate che spendono crediti, solo in questo progetto e solo fino alla fine di questo turno. Il prossimo messaggio torna a chiedere. Per procedere sempre c'è Automatica.">Per questo turno</button>}
                    <button className="primary go" onClick={() => answer(p.requestId, true)}>{isSpend(p.reason) ? 'Solo questa volta' : 'Procedi'}</button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {attachments.length > 0 && (
            <div className="attach-list">{attachments.map((a) => <span key={a} className="chip" title={a}>{base(a)}<button onClick={() => setAttachments((x) => x.filter((y) => y !== a))}>×</button></span>)}</div>
          )}
          <div className="composer-row">
            <button className="ghost icon" title="Allega file (puoi anche trascinarli qui o incollarli con ⌘V)" onClick={async () => { const key = draftKey; attach((await desk.files.pick()) as string[], key); }}>+</button>
            <textarea ref={composerRef} value={draft} placeholder={project ? 'Scrivi a VIVID…' : 'Scrivi a VIVID: la prima frase dà il nome al progetto'} rows={1}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} />
            {busy
              ? <button className="stop" onClick={() => project && desk.agent.stop(project.slug)}>Ferma</button>
              : <button className="primary" disabled={!draft.trim()} onClick={() => void submit()}>Invia</button>}
          </div>
          {settings && (
            <div className="composer-meta">
                <button className={`auto ${settings.confirmSpend ? '' : 'on'}`} onClick={() => void setAuto(settings.confirmSpend)}
                  title={settings.confirmSpend ? 'Ora chiede conferma prima di ogni generazione che spende crediti e di ogni comando da terminale. Clic: da qui in poi procede da solo, in tutti i progetti (le conferme già in attesa negli altri progetti restano da dare lì). Il modello VIVID e il consulente spendono a ogni passaggio senza chiedere.' : 'Procede da solo con le generazioni che spendono crediti e con i comandi da terminale. Chiede comunque per i comandi che possono toccare il computer fuori dal progetto (amministratore, cancellazioni di cartelle, scritture fuori dalla cartella, script scaricati, chiavi, installazioni, git push) e quando non riesce a leggere il saldo. Clic: torna a chiedere conferma.'}>
                  <span className="auto-knob" />Automatica
                </button>
            </div>
          )}
        </div>
      </main>

      <aside className="gallery">
        <div className="tabs">
          <button className={tab === 'media' ? 'on' : ''} onClick={() => setTab('media')}>Risultati{media.length ? ` · ${media.length}` : ''}</button>
          <button className={tab === 'files' ? 'on' : ''} onClick={() => setTab('files')}>File</button>
          <span className="spacer" />
          <button className="widen" onClick={toggleWide} title={wide ? 'Stringi il pannello' : 'Allarga il pannello'}>{wide ? '›' : '‹'}</button>
        </div>
        {tab === 'media' && (media.length === 0 ? <p className="faint small">Qui compaiono immagini, video e audio che VIVID restituisce in questo progetto.</p> : (
          <div className="grid">{media.map((m) => <MediaThumb key={mediaKey(m)} m={m} onOpen={openMedia} />)}</div>
        ))}
        {tab === 'files' && (project
          ? <FilePanel project={project} tick={fileTick} onOpen={openList} onAttach={(p) => setAttachments((a) => [...new Set([...a, p])])} />
          : <p className="faint small">Apri un progetto o una cartella.</p>)}
      </aside>

      {dragging && <div className="dropzone"><span>Rilascia per allegare</span></div>}
      {lightbox && <Lightbox items={lightbox.items.map((x) => media.find((y) => mediaKey(y) === mediaKey(x)) ?? x)} index={lightbox.index} onRetry={(m) => void retry(m)} slug={project?.slug} tick={fileTick} onIndex={(index) => setLightbox((lb) => lb && { ...lb, index })} onClose={() => setLightbox(null)} onUse={useMedia} onMoved={(f, t) => void onMoved(f, t)}
        onTool={(kind, m) => { setLightbox(null); setTool({ kind, m }); }} />}
      {tool && (
        <div className="tool-layer">
          {tool.kind === 'compare' && <Compare slug={project?.slug} left={tool.m} remote={media} onClose={() => setTool(null)}
            onAsk={(a, b) => { toComposer(compareRequest(a, b), [a.path, b.path].filter((x): x is string => !!x)); setTool(null); }} />}
          {tool.kind === 'annotate' && project && <Annotate m={tool.m} slug={project.slug} onClose={() => setTool(null)}
            onSend={(text, files) => { toComposer(text, files); setTool(null); setFileTick((x) => x + 1); }} />}
          {tool.kind === 'text' && project && <TextStudio m={tool.m} slug={project.slug} onClose={() => { setTool(null); setFileTick((x) => x + 1); }}
            onUse={(path) => { setAttachments((a) => [...new Set([...a, path])]); setTool(null); setFileTick((x) => x + 1); requestAnimationFrame(() => composerRef.current?.focus()); }} />}
        </div>
      )}
      {showSettings && settings && <SettingsPanel settings={settings} onClose={() => setShowSettings(false)} onSaved={(s) => { setSettings(s); refreshAccount(); }} />}
    </div>
  );
}

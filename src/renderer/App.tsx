import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Account, AgentEvent, ChatItem, DirEntry, Media, ModelOption, Project, ProjectSummary, Settings } from './types';

const desk = window.desk;

const TOOL_LABEL: Record<string, string> = {
  vivid_generate_image: 'Genera immagine', vivid_generate_video: 'Genera video', vivid_generate_music: 'Genera musica',
  vivid_generate_voice: 'Genera voce', vivid_job_status: 'Stato job', vivid_list_models: 'Modelli', vivid_whoami: 'Account',
  vivid_upload_file: 'Carica file', vivid_list_assets: 'Galleria', vivid_get_asset: 'Asset', vivid_retouch: 'Ritocco',
  vivid_upscale_image: 'Upscale immagine', vivid_upscale_video: 'Upscale video', vivid_transcribe: 'Trascrizione',
  vivid_edit_timeline: 'Modifica timeline', vivid_create_editor_project: 'Nuovo montaggio', vivid_render_project: 'Render',
  vivid_render_status: 'Stato render', vivid_analyze_product: 'Analisi prodotto', vivid_compare_product: 'Confronto prodotto',
  vivid_share_asset: 'Condividi', vivid_search_sounds: 'Cerca suoni', vivid_analyze_audio: 'Analisi audio', vivid_chat: 'Chiede a un altro modello',
  vivid_tool_schema: 'Legge lo schema di un tool',
  Read: 'Legge file', read_file: 'Legge file', Glob: 'Cerca file', list_files: 'Elenca file', Grep: 'Cerca nel testo', search_files: 'Cerca nel testo',
  Write: 'Scrive file', write_file: 'Scrive file', Edit: 'Modifica file', edit_file: 'Modifica file', Bash: 'Terminale', run_command: 'Terminale',
};
/** The one line that says what a tool call is about (file name, command…). */
function toolHint(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const p = i.file_path ?? i.path ?? i.pattern;
  if (['Read', 'read_file', 'Write', 'write_file', 'Edit', 'edit_file'].includes(name) && typeof p === 'string') return p.split('/').pop() ?? '';
  if (['Glob', 'Grep', 'list_files', 'search_files'].includes(name) && typeof i.pattern === 'string') return i.pattern;
  if ((name === 'Bash' || name === 'run_command') && typeof i.command === 'string') return i.command.length > 70 ? `${i.command.slice(0, 67)}…` : i.command;
  return '';
}
const IMG = /\.(png|jpe?g|webp|gif|avif)$/i; const VID = /\.(mp4|mov|webm|m4v)$/i; const AUD = /\.(mp3|wav|m4a|aac|ogg)$/i;
const fileUrl = (path: string) => `vdesk-file://local${path.split('/').map(encodeURIComponent).join('/')}`;
const localMedia = (path: string): Media | null => {
  const kind = IMG.test(path) ? 'image' : VID.test(path) ? 'video' : AUD.test(path) ? 'audio' : null;
  return kind ? { url: fileUrl(path), kind, path } : null;
};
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
function Markdown({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);
  return <>{blocks.map((b, i) => {
    const lines = b.split('\n');
    if (lines.every((l) => /^\s*([-*]|\d+\.)\s/.test(l))) {
      return <ul key={i}>{lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*([-*]|\d+\.)\s/, ''), `${i}-${j}`)}</li>)}</ul>;
    }
    return <p key={i}>{lines.map((l, j) => <span key={j}>{j > 0 && <br />}{inline(l, `${i}-${j}`)}</span>)}</p>;
  })}</>;
}

/* ---------- media ---------- */
function MediaThumb({ m, onOpen, size = 'md' }: { m: Media; onOpen: (m: Media) => void; size?: 'sm' | 'md' }) {
  return (
    <button className={`thumb thumb-${size} thumb-${m.kind}`} onClick={() => onOpen(m)} title={m.assetId ?? m.url}>
      {m.kind === 'image' && <img src={m.url} loading="lazy" draggable={false} />}
      {m.kind === 'video' && <video src={m.url} muted playsInline preload="metadata" onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} />}
      {m.kind === 'audio' && <span className="thumb-glyph">♪</span>}
      {m.kind === 'file' && <span className="thumb-glyph">⇩</span>}
      <span className="thumb-kind">{m.kind === 'image' ? 'IMG' : m.kind === 'video' ? 'VID' : m.kind === 'audio' ? 'AUD' : 'FILE'}</span>
    </button>
  );
}

function Lightbox({ m, onClose, onUse }: { m: Media; onClose: () => void; onUse: (m: Media) => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="lightbox" onClick={onClose}>
      <div className="lightbox-stage" onClick={(e) => e.stopPropagation()}>
        {m.kind === 'image' && <img src={m.url} />}
        {m.kind === 'video' && <video src={m.url} controls autoPlay loop />}
        {m.kind === 'audio' && <audio src={m.url} controls autoPlay />}
        {m.kind === 'file' && <p className="muted">Anteprima non disponibile.</p>}
        <div className="lightbox-bar">
          <span className="mono faint">{m.assetId ?? ''}</span>
          <span className="spacer" />
          <button className="ghost" onClick={() => onUse(m)}>Usa nel messaggio</button>
          {m.path && <button className="ghost" onClick={() => desk.files.reveal(m.path!)}>Mostra nel Finder</button>}
          <button className="ghost" onClick={() => (m.url.startsWith('vdesk-file:') && m.path ? desk.files.open(m.path) : desk.openUrl(m.url))}>Apri</button>
          <button className="ghost" onClick={onClose}>Chiudi</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- chat items ---------- */
function ToolRow({ item, onOpen }: { item: Extract<ChatItem, { kind: 'tool' }>; onOpen: (m: Media) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`tool tool-${item.status}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-dot" />
        <span className="tool-name">{label(item.name)}</span>
        {toolHint(item.name, item.input) && <span className="tool-hint mono">{toolHint(item.name, item.input)}</span>}
        <span className="tool-status">{item.status === 'running' ? 'in corso' : item.status === 'done' ? '' : item.status === 'denied' ? 'non approvato' : 'errore'}</span>
        <span className="tool-caret">{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="tool-body">
          <div className="tool-label">input</div>
          <pre>{JSON.stringify(item.input, null, 2)}</pre>
          {item.output && <><div className="tool-label">risultato</div><pre>{prettyJson(item.output)}</pre></>}
        </div>
      )}
      {!!item.media?.length && (
        <div className="tool-media">{item.media.map((m) => <MediaThumb key={m.url} m={m} onOpen={onOpen} />)}</div>
      )}
    </div>
  );
}
function prettyJson(s: string) { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; } }

function Item({ item, onOpen }: { item: ChatItem; onOpen: (m: Media) => void }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="msg-user">
          <div className="bubble">{item.text}</div>
          {item.attachments.length > 0 && <div className="attach-list">{item.attachments.map((a) => <span key={a} className="chip" title={a}>{a.split('/').pop()}</span>)}</div>}
        </div>
      );
    case 'text':
      return item.text ? <div className="msg-text"><Markdown text={item.text} /></div> : null;
    case 'tool':
      return <ToolRow item={item} onOpen={onOpen} />;
    case 'error':
      return <div className="msg-error">{item.text}</div>;
    case 'turn':
      return <div className="turn-sep"><span>{item.credits !== undefined ? `${item.credits.toLocaleString('it-IT')} crediti` : `$${item.costUsd.toFixed(3)}`} · {(item.durationMs / 1000).toFixed(0)} s{item.model ? ` · ${modelName(item.model)}` : ''}</span></div>;
  }
}

let MODEL_NAMES: Record<string, string> = {};
const modelName = (id: string) => MODEL_NAMES[id] ?? id.replace(/^vivid:/, '');

function ModelSelect({ models, value, onChange, className }: { models: ModelOption[]; value: string; onChange: (id: string) => void; className?: string }) {
  const claude = models.filter((m) => m.engine === 'claude');
  const vivid = models.filter((m) => m.engine === 'vivid');
  return (
    <select className={className} value={value} onChange={(e) => onChange(e.target.value)} title="Modello">
      <optgroup label="Claude · abbonamento">{claude.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</optgroup>
      {vivid.length > 0 && <optgroup label="VIVID · crediti">{vivid.map((m) => <option key={m.id} value={m.id} title={m.note}>{m.label}</option>)}</optgroup>}
    </select>
  );
}

/* ---------- files of the project folder ---------- */
function FileNode({ e, depth, slug, onOpen, onAttach, tick }: { e: DirEntry; depth: number; slug: string; onOpen: (m: Media) => void; onAttach: (p: string) => void; tick: number }) {
  const [open, setOpen] = useState(false);
  const [kids, setKids] = useState<DirEntry[] | null>(null);
  useEffect(() => { if (open) void desk.files.list(slug, e.path).then(setKids); }, [open, tick, slug, e.path]);
  const click = () => {
    if (e.isDir) { setOpen(!open); return; }
    const m = localMedia(e.path);
    if (m) onOpen(m); else void desk.files.open(e.path);
  };
  return (
    <>
      <div className="fnode" style={{ paddingLeft: 8 + depth * 14 }}>
        <button className="fname" onClick={click} onDoubleClick={() => !e.isDir && desk.files.open(e.path)} title={e.path}>
          <span className="ficon">{e.isDir ? (open ? '▾' : '▸') : IMG.test(e.name) ? '◩' : VID.test(e.name) ? '▶' : AUD.test(e.name) ? '♪' : '·'}</span>{e.name}
        </button>
        {!e.isDir && <button className="fadd" title="Allega al messaggio" onClick={() => onAttach(e.path)}>+</button>}
      </div>
      {open && kids?.map((k) => <FileNode key={k.path} e={k} depth={depth + 1} slug={slug} onOpen={onOpen} onAttach={onAttach} tick={tick} />)}
    </>
  );
}
function FilePanel({ project, tick, onOpen, onAttach }: { project: Project; tick: number; onOpen: (m: Media) => void; onAttach: (p: string) => void }) {
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [local, setLocal] = useState(0);
  useEffect(() => { void desk.files.list(project.slug).then(setEntries); }, [project.slug, tick, local]);
  return (
    <div className="files">
      <div className="files-bar">
        <span className="mono faint small" title={project.dir}>{(project.dir ?? '').split('/').slice(-2).join('/') || 'cartella del progetto'}</span>
        <span className="spacer" />
        <button className="link" onClick={() => setLocal((x) => x + 1)}>Aggiorna</button>
      </div>
      {entries.length === 0 ? <p className="faint small">Cartella vuota.</p> : entries.map((e) => <FileNode key={e.path} e={e} depth={0} slug={project.slug} onOpen={onOpen} onAttach={onAttach} tick={tick + local} />)}
    </div>
  );
}

/* ---------- settings ---------- */
function SettingsPanel({ settings, onClose, onSaved }: { settings: Settings; onClose: () => void; onSaved: (s: Settings) => void }) {
  const [vividKey, setVividKey] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [model, setModel] = useState(settings.model);
  const [effort, setEffort] = useState(settings.effort);
  const [confirmSpend, setConfirmSpend] = useState(settings.confirmSpend);
  const save = async () => {
    const patch: Record<string, unknown> = { model, effort, confirmSpend };
    if (vividKey) patch.vividKey = vividKey;
    if (anthropicKey) patch.anthropicKey = anthropicKey;
    onSaved(await desk.settings.set(patch));
    onClose();
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="eyebrow">Impostazioni</div>
        <label>API key VIVID
          <input type="password" placeholder={settings.hasVividKey ? (settings.vividKeySource === 'env' ? 'presa da VIVID_API_KEY' : '•••• salvata') : 'vk_…'} value={vividKey} onChange={(e) => setVividKey(e.target.value)} />
          <small>Da vividai.tv → Impostazioni → API key. Resta cifrata nel portachiavi del Mac.</small>
        </label>
        <label>API key Anthropic (facoltativa)
          <input type="password" placeholder={settings.hasAnthropicKey ? '•••• salvata' : 'sk-ant-…'} value={anthropicKey} onChange={(e) => setAnthropicKey(e.target.value)} />
          <small>Vuota = usa l'accesso di Claude Code già fatto su questo Mac.</small>
          {settings.hasAnthropicKey && <button className="link" onClick={async () => onSaved(await desk.settings.set({ anthropicKey: '' }))}>Rimuovi la key salvata</button>}
        </label>
        <div className="row2">
          <label>Modello
            <ModelSelect models={settings.models} value={model} onChange={setModel} />
            <small>{settings.models.find((m) => m.id === model)?.engine === 'vivid' ? `Pagato in crediti VIVID${settings.models.find((m) => m.id === model)?.note ? ` (${settings.models.find((m) => m.id === model)?.note})` : ''}.` : 'Con il tuo accesso Claude.'}</small>
          </label>
          <label>Ragionamento
            <select value={effort} onChange={(e) => setEffort(e.target.value as Settings['effort'])}>
              <option value="low">basso</option><option value="medium">medio</option><option value="high">alto</option><option value="xhigh">molto alto</option>
            </select>
          </label>
        </div>
        <label className="check"><input type="checkbox" checked={confirmSpend} onChange={(e) => setConfirmSpend(e.target.checked)} /> Chiedimi conferma prima di ogni chiamata che spende crediti</label>
        <small className="faint mono">Progetti in {settings.projectsDir}</small>
        <div className="modal-actions"><button className="ghost" onClick={onClose}>Annulla</button><button className="primary" onClick={save}>Salva</button></div>
      </div>
    </div>
  );
}

/* ---------- app ---------- */
interface Permission { requestId: string; tool: string; input: unknown; reason: string }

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
  const [perms, setPerms] = useState<Permission[]>([]);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [lightbox, setLightbox] = useState<Media | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [tab, setTab] = useState<'media' | 'files'>('media');
  const [fileTick, setFileTick] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const slugRef = useRef<string | null>(null);
  slugRef.current = project?.slug ?? null;

  const refreshAccount = useCallback(() => { void desk.account().then(setAccount); }, []);
  const refreshProjects = useCallback(() => { void desk.projects.list().then(setProjects); }, []);

  const openProject = useCallback(async (slug: string) => {
    const p = (await desk.projects.get(slug)) as Project;
    setProject(p); setBusy(!!p.busy); setPerms([]);
    localStorage.setItem('lastProject', slug);
  }, []);

  useEffect(() => {
    void desk.settings.get().then((s: Settings) => { setSettings(s); if (!s.hasVividKey) setShowSettings(true); });
    refreshAccount();
    void desk.projects.list().then((list: ProjectSummary[]) => {
      setProjects(list);
      const last = localStorage.getItem('lastProject');
      const pick = list.find((p) => p.slug === last) ?? list[0];
      if (pick) void openProject(pick.slug);
    });
  }, [openProject, refreshAccount]);

  useEffect(() => desk.agent.onEvent((raw) => {
    const e = raw as AgentEvent;
    if (e.slug !== slugRef.current) { if (e.type === 'busy' && !e.busy) refreshProjects(); return; }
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
      setPerms((ps) => [...ps, { requestId: e.requestId, tool: e.tool, input: e.input, reason: e.reason }]);
    } else if (e.type === 'cost') {
      setProject((p) => p && ({ ...p, costUsd: e.costUsd, credits: e.credits }));
    }
  }), [refreshAccount, refreshProjects]);

  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 240) el.scrollTop = el.scrollHeight;
  }, [project?.items, perms]);

  const media = useMemo(() => {
    const all: Media[] = [];
    for (const it of project?.items ?? []) if (it.kind === 'tool' && it.media) all.push(...it.media);
    const seen = new Set<string>();
    return all.reverse().filter((m) => (seen.has(m.url) ? false : (seen.add(m.url), true)));
  }, [project?.items]);

  if (settings) MODEL_NAMES = Object.fromEntries(settings.models.map((m) => [m.id, m.label]));
  const setModel = async (id: string) => setSettings(await desk.settings.set({ model: id }));

  const openFolder = async () => {
    const p = (await desk.projects.openFolder()) as Project | null;
    if (!p) return;
    refreshProjects();
    setProject(p); setBusy(false); setPerms([]); setTab('files');
    localStorage.setItem('lastProject', p.slug);
  };

  const newProject = async () => {
    const name = `Progetto ${new Date().toLocaleDateString('it-IT', { day: '2-digit', month: 'short' })}`;
    const p = (await desk.projects.create(name)) as Project;
    refreshProjects();
    setProject(p); setBusy(false); setPerms([]);
    localStorage.setItem('lastProject', p.slug);
  };

  const submit = async (text = draft) => {
    const t = text.trim();
    if (!t || busy) return;
    let p = project;
    if (!p) { p = (await desk.projects.create(t.slice(0, 40))) as Project; setProject(p); refreshProjects(); }
    setDraft(''); setAttachments([]);
    await desk.agent.send(p.slug, t, attachments);
  };

  const answer = (requestId: string, ok: boolean) => {
    if (!project) return;
    void desk.agent.permission(project.slug, requestId, ok);
    setPerms((ps) => ps.filter((x) => x.requestId !== requestId));
  };

  const useMedia = (m: Media) => {
    if (m.url.startsWith('vdesk-file:') && m.path) setAttachments((a) => [...new Set([...a, m.path!])]);
    else setDraft((d) => `${d}${d && !d.endsWith(' ') ? ' ' : ''}[asset ${m.assetId ?? m.url}] `);
    setLightbox(null);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDragging(false);
    const paths = Array.from(e.dataTransfer.files).map((f) => desk.files.pathOf(f)).filter(Boolean);
    setAttachments((a) => [...new Set([...a, ...paths])]);
  };

  return (
    <div className="app" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }} onDrop={onDrop}>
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
        <header className="top">
          {project ? (
            <input className="ptitle" value={project.name} onChange={(e) => setProject({ ...project, name: e.target.value })}
              onBlur={(e) => { void desk.projects.rename(project.slug, e.target.value).then(refreshProjects); }} />
          ) : <span className="ptitle">VIVID Desk</span>}
          <span className="spacer" />
          {project && <>
            {settings && <ModelSelect className="model-pick" models={settings.models} value={settings.model} onChange={(id) => void setModel(id)} />}
            <span className="faint mono small" title="Speso in questo progetto">${project.costUsd.toFixed(2)}{project.credits ? ` · ${project.credits.toLocaleString('it-IT', { maximumFractionDigits: 2 })} cr` : ''}</span>
            <button className="ghost" onClick={() => desk.projects.reveal(project.slug)}>Finder</button>
            <button className="ghost" disabled={busy} onClick={async () => setProject(await desk.projects.newSession(project.slug))}>Nuova chat</button>
          </>}
        </header>

        <div className="scroll" ref={scroller}>
          {(!project || project.items.length === 0) && (
            <div className="empty">
              <div className="eyebrow">VIVID Desk</div>
              <h1>Cosa <em>creiamo</em> oggi?</h1>
              <p className="muted">Trascina qui foto, video o audio, oppure apri una cartella: il modello lavora sui suoi file e con i tuoi strumenti VIVID, e ti mostra i risultati a destra.</p>
              <div className="starters">{STARTERS.map((s) => <button key={s} onClick={() => setDraft(s)}>{s}</button>)}</div>
            </div>
          )}
          <div className="thread">
            {project?.items.map((it) => <Item key={it.id} item={it} onOpen={setLightbox} />)}
            {perms.map((p) => (
              <div key={p.requestId} className="perm">
                <div className="perm-title">{p.reason}: <strong>{label(p.tool)}</strong></div>
                <pre>{typeof (p.input as { command?: unknown })?.command === 'string' ? (p.input as { command: string }).command : JSON.stringify(p.input, null, 2)}</pre>
                <div className="perm-actions"><button className="ghost" onClick={() => answer(p.requestId, false)}>No</button><button className="primary" onClick={() => answer(p.requestId, true)}>Procedi</button></div>
              </div>
            ))}
            {busy && perms.length === 0 && <div className="working"><span /><span /><span /></div>}
          </div>
        </div>

        <div className="composer">
          {attachments.length > 0 && (
            <div className="attach-list">{attachments.map((a) => <span key={a} className="chip" title={a}>{a.split('/').pop()}<button onClick={() => setAttachments((x) => x.filter((y) => y !== a))}>×</button></span>)}</div>
          )}
          <div className="composer-row">
            <button className="ghost icon" title="Allega" onClick={async () => { const ps = (await desk.files.pick()) as string[]; setAttachments((a) => [...new Set([...a, ...ps])]); }}>+</button>
            <textarea value={draft} placeholder="Scrivi a VIVID…" rows={1}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} />
            {busy
              ? <button className="stop" onClick={() => project && desk.agent.stop(project.slug)}>Ferma</button>
              : <button className="primary" disabled={!draft.trim()} onClick={() => void submit()}>Invia</button>}
          </div>
        </div>
      </main>

      <aside className="gallery">
        <div className="tabs">
          <button className={tab === 'media' ? 'on' : ''} onClick={() => setTab('media')}>Risultati{media.length ? ` · ${media.length}` : ''}</button>
          <button className={tab === 'files' ? 'on' : ''} onClick={() => setTab('files')}>File</button>
        </div>
        {tab === 'media' && (media.length === 0 ? <p className="faint small">Qui compaiono immagini, video e audio che VIVID restituisce in questo progetto.</p> : (
          <div className="grid">{media.map((m) => <MediaThumb key={m.url} m={m} onOpen={setLightbox} />)}</div>
        ))}
        {tab === 'files' && (project
          ? <FilePanel project={project} tick={fileTick} onOpen={setLightbox} onAttach={(p) => setAttachments((a) => [...new Set([...a, p])])} />
          : <p className="faint small">Apri un progetto o una cartella.</p>)}
      </aside>

      {dragging && <div className="dropzone"><span>Rilascia per allegare</span></div>}
      {lightbox && <Lightbox m={lightbox} onClose={() => setLightbox(null)} onUse={useMedia} />}
      {showSettings && settings && <SettingsPanel settings={settings} onClose={() => setShowSettings(false)} onSaved={(s) => { setSettings(s); refreshAccount(); }} />}
    </div>
  );
}

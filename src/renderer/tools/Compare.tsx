import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode, type WheelEvent as RWheelEvent } from 'react';
import type { Media } from '../types';
import { desk, fileUrl, nameOf, srcOf, thumbUrl } from '../util';

type View = { s: number; x: number; y: number };
const ONE: View = { s: 1, x: 0, y: 0 };
const keyOf = (m: Media) => m.path ?? m.url;

/** Images to compare against: every picture in the project folder, plus results still only online. */
export function useImagePool(slug: string | undefined, remote: Media[]) {
  const [pool, setPool] = useState<Media[] | null>(null);
  useEffect(() => {
    let live = true;
    const online = remote.filter((m) => m.kind === 'image' && !m.path);
    if (!slug) { setPool(online); return; }
    void desk.files.images(slug).then((list) => {
      if (!live) return;
      setPool([...list.map((f): Media => ({ url: fileUrl(f.path), path: f.path, kind: 'image', size: f.size, mtime: f.mtime, rel: f.rel })), ...online]);
    });
    return () => { live = false; };
  }, [slug, remote]);
  return pool;
}

export function Picker({ pool, exclude, onPick, onCancel, title, extra }: { pool: Media[] | null; exclude?: string; onPick: (m: Media) => void; onCancel?: () => void; title: string; extra?: ReactNode }) {
  const [q, setQ] = useState('');
  const list = (pool ?? []).filter((m) => (m.path ?? m.url) !== exclude && (!q || (m.rel ?? nameOf(m)).toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="cmp-picker">
      <div className="cmp-picker-head">
        <strong>{title}</strong>
        <input autoFocus placeholder="Cerca per nome o cartella…" value={q} onChange={(e) => setQ(e.target.value)} />
        {extra}
        {onCancel && <button className="ghost" onClick={onCancel}>Annulla</button>}
      </div>
      {pool === null ? <p className="faint small">Cerco le immagini del progetto…</p>
        : list.length === 0 ? <p className="faint small">Nessuna immagine{q ? ' con questo nome' : ' nel progetto'}.</p>
        : (
          <div className="cmp-picker-grid">
            {list.map((m) => (
              <button key={m.path ?? m.url} className="cmp-pick" onClick={() => onPick(m)} title={m.path ?? m.url}>
                <img src={m.path ? thumbUrl(m.path, m.mtime, 240) : m.url} loading="lazy" draggable={false} />
                <span className="mono">{m.rel ?? nameOf(m)}</span>
              </button>
            ))}
          </div>
        )}
    </div>
  );
}

interface CompareProps { slug?: string; left: Media; right?: Media; remote: Media[]; onClose: () => void; onAsk: (a: Media, b: Media) => void }

/**
 * Two pictures side by side with zoom and pan locked together (wheel = zoom at the
 * pointer, drag = pan, double click = fit), or one over the other with a curtain.
 */
export function Compare({ slug, left, right, remote, onClose, onAsk }: CompareProps) {
  const pool = useImagePool(slug, remote);
  const [a, setA] = useState<Media>(left);
  const [b, setB] = useState<Media | undefined>(right);
  const [picking, setPicking] = useState<'a' | 'b' | null>(right ? null : 'b');
  const [mode, setMode] = useState<'side' | 'curtain'>(() => (localStorage.getItem('compareMode') as 'side' | 'curtain') ?? 'side');
  const [view, setView] = useState<View>(ONE);
  const [cut, setCut] = useState(0.5);
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => { localStorage.setItem('compareMode', mode); setView(ONE); }, [mode]);

  /** A stays put as the reference; B walks through every other picture. Zoom and pan are kept, so the same detail can be checked image after image. */
  const others = useMemo(() => (pool ?? []).filter((m) => keyOf(m) !== keyOf(a)), [pool, a]);
  const at = b ? others.findIndex((m) => keyOf(m) === keyOf(b)) : -1;
  const step = useCallback((d: number) => {
    if (!others.length) return;
    const i = at < 0 ? (d > 0 ? 0 : others.length - 1) : (at + d + others.length) % others.length;
    setB(others[i]);
  }, [others, at]);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => { strip.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); }, [at]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') { if (e.key === 'Escape') setPicking(null); return; }
      if (e.key === 'Escape') { if (picking && b) setPicking(null); else onClose(); }
      if (e.key === '0') setView(ONE);
      if (!picking && (e.key === 'ArrowRight' || e.key === 'ArrowDown')) { e.preventDefault(); step(1); }
      if (!picking && (e.key === 'ArrowLeft' || e.key === 'ArrowUp')) { e.preventDefault(); step(-1); }
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [onClose, picking, b, step]);

  /** Zoom keeps the point under the cursor still; the same transform drives every pane. */
  const onWheel = useCallback((e: RWheelEvent<HTMLDivElement>) => {
    const pane = (e.target as HTMLElement).closest('.cmp-pane') as HTMLElement | null;
    if (!pane) return;
    const r = pane.getBoundingClientRect();
    const cx = e.clientX - r.left, cy = e.clientY - r.top;
    setView((v) => {
      const s = Math.min(16, Math.max(1, v.s * Math.exp(-e.deltaY * 0.0018)));
      if (s === 1) return ONE;
      const k = s / v.s;
      return { s, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
    });
  }, []);
  const onPanStart = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.cmp-handle')) return;
    const x0 = e.clientX, y0 = e.clientY, v0 = view;
    if (v0.s === 1) return;
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    const move = (ev: PointerEvent) => setView({ ...v0, x: v0.x + ev.clientX - x0, y: v0.y + ev.clientY - y0 });
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };
  const onCutStart = (e: RPointerEvent<HTMLDivElement>) => {
    e.stopPropagation(); e.preventDefault();
    const pane = stage.current?.querySelector('.cmp-pane') as HTMLElement | null;
    if (!pane) return;
    const r = pane.getBoundingClientRect();
    const move = (ev: PointerEvent) => setCut(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)));
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    move(e.nativeEvent); addEventListener('pointermove', move); addEventListener('pointerup', up);
  };
  const tf = { transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` };

  const head = (side: 'a' | 'b', m: Media | undefined, tag: string) => (
    <button className="cmp-name" onClick={() => setPicking(side)} title="Cambia immagine">
      <span className="cmp-tag">{tag}</span><span className="mono">{m ? (m.rel ?? nameOf(m)) : 'scegli…'}</span><span className="faint">⇄</span>
    </button>
  );

  return (
    <div className="cmp" onClick={(e) => e.stopPropagation()}>
      <div className="cmp-bar">
        {head('a', a, 'A')}
        <div className="cmp-b">
          <button className="ghost cmp-step" onClick={() => step(-1)} disabled={others.length < 2} title="Immagine precedente (←)">‹</button>
          {head('b', b, 'B')}
          <button className="ghost cmp-step" onClick={() => step(1)} disabled={others.length < 2} title="Immagine successiva (→)">›</button>
          {at >= 0 && <span className="mono faint small">{at + 1}/{others.length}</span>}
        </div>
        <span className="spacer" />
        <div className="seg">
          <button className={mode === 'side' ? 'on' : ''} onClick={() => setMode('side')} title="Affiancate">◫ Affiancate</button>
          <button className={mode === 'curtain' ? 'on' : ''} onClick={() => setMode('curtain')} title="Una sopra l'altra, con la tendina">◧ Tendina</button>
        </div>
        <span className="mono faint small cmp-zoom" onClick={() => setView(ONE)} title="Doppio clic o 0: adatta">{Math.round(view.s * 100)}%</span>
        {b && <button className="ghost accent" onClick={() => onAsk(a, b)} title="Prepara il messaggio: VIVID confronta B con A e dice cosa correggere">Controllo AI</button>}
        <button className="ghost" onClick={onClose}>Chiudi</button>
      </div>
      {picking ? (
        <Picker pool={pool} exclude={(picking === 'a' ? b : a)?.path ?? (picking === 'a' ? b : a)?.url} title={picking === 'a' ? 'Immagine A (di riferimento)' : 'Con quale immagine la confronto?'}
          onPick={(m) => { if (picking === 'a') setA(m); else setB(m); setPicking(null); setView(ONE); }}
          onCancel={b ? () => setPicking(null) : undefined} />
      ) : b && (
        <div ref={stage} className={`cmp-stage cmp-${mode}`} onWheel={onWheel} onPointerDown={onPanStart} onDoubleClick={() => setView(ONE)} style={{ cursor: view.s > 1 ? 'grab' : 'zoom-in' }}>
          {mode === 'side' ? (
            <>
              <div className="cmp-pane"><img src={srcOf(a)} style={tf} draggable={false} /></div>
              <div className="cmp-pane"><img src={srcOf(b)} style={tf} draggable={false} /></div>
            </>
          ) : (
            <div className="cmp-pane">
              <img src={srcOf(a)} style={tf} draggable={false} />
              <div className="cmp-over" style={{ clipPath: `inset(0 0 0 ${cut * 100}%)` }}><img src={srcOf(b)} style={tf} draggable={false} /></div>
              <div className="cmp-handle" style={{ left: `${cut * 100}%` }} onPointerDown={onCutStart}><span>A</span><i /><span>B</span></div>
            </div>
          )}
        </div>
      )}
      {!picking && b && others.length > 1 && (
        <div className="cmp-strip" ref={strip}>
          <div className="cmp-strip-ref" title={`A, il riferimento: ${a.rel ?? nameOf(a)}`}>
            <img src={a.path ? thumbUrl(a.path, a.mtime, 160) : a.url} draggable={false} /><span className="cmp-tag">A</span>
          </div>
          <i className="cmp-strip-sep" />
          {others.map((m) => (
            <button key={keyOf(m)} className={keyOf(m) === keyOf(b) ? 'on' : ''} onClick={() => setB(m)} title={m.rel ?? nameOf(m)}>
              <img src={m.path ? thumbUrl(m.path, m.mtime, 160) : m.url} loading="lazy" draggable={false} />
            </button>
          ))}
        </div>
      )}
      {!picking && b && <p className="cmp-hint faint small">A resta ferma · ← →: cambia B · rotella: zoom sul punto · trascina: sposta · doppio clic: adatta{mode === 'curtain' ? ' · trascina la linea per scoprire A o B' : ''}</p>}
    </div>
  );
}

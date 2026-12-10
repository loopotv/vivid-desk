import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { Media } from '../types';
import { canvasBytes, desk, errText, loadImage, nameOf, stem } from '../util';

type Pt = [number, number];
/** Points are fractions of the image (0–1), the brush size a fraction of its width. */
interface Stroke { tool: 'brush' | 'rect'; size: number; pts: Pt[] }
interface Mark { id: number; strokes: Stroke[]; note: string }

const COLORS = ['#ff3d70', '#4fd1ff', '#ffd166', '#b388ff', '#5cf2a6', '#ff9a4d'];
const colorOf = (id: number) => COLORS[(id - 1) % COLORS.length];

function bbox(m: Mark) {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const s of m.strokes) for (const [x, y] of s.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}

/** One mark's area, opaque, in `color`, on a W×H context. `grow` widens it (masks get a margin). */
function paintMark(ctx: CanvasRenderingContext2D, m: Mark, W: number, H: number, color: string, grow = 0) {
  ctx.fillStyle = color; ctx.strokeStyle = color; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const s of m.strokes) {
    if (s.tool === 'rect' && s.pts.length >= 2) {
      const [[ax, ay], [bx, by]] = [s.pts[0], s.pts[s.pts.length - 1]];
      const g = grow * W;
      ctx.fillRect(Math.min(ax, bx) * W - g, Math.min(ay, by) * H - g, Math.abs(bx - ax) * W + 2 * g, Math.abs(by - ay) * H + 2 * g);
      continue;
    }
    const w = (s.size + 2 * grow) * W;
    ctx.lineWidth = w;
    ctx.beginPath();
    s.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * W, y * H) : ctx.moveTo(x * W, y * H)));
    if (s.pts.length === 1) { ctx.arc(s.pts[0][0] * W, s.pts[0][1] * H, w / 2, 0, Math.PI * 2); ctx.fill(); } else ctx.stroke();
  }
}

/** Translucent marks with their numbers, over whatever is already on ctx. */
function drawMarks(ctx: CanvasRenderingContext2D, marks: Mark[], W: number, H: number, badge: number) {
  const off = document.createElement('canvas'); off.width = W; off.height = H;
  const o = off.getContext('2d')!;
  for (const m of marks) {
    if (!m.strokes.length) continue;
    o.clearRect(0, 0, W, H);
    paintMark(o, m, W, H, colorOf(m.id));
    ctx.save(); ctx.globalAlpha = 0.42; ctx.drawImage(off, 0, 0); ctx.restore();
  }
  for (const m of marks) {
    if (!m.strokes.length) continue;
    const { x0, y0 } = bbox(m);
    const cx = Math.max(badge, x0 * W), cy = Math.max(badge, y0 * H);
    ctx.beginPath(); ctx.arc(cx, cy, badge, 0, Math.PI * 2);
    ctx.fillStyle = colorOf(m.id); ctx.fill();
    ctx.lineWidth = Math.max(1, badge * 0.14); ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.stroke();
    ctx.fillStyle = '#0b0b0b'; ctx.font = `800 ${Math.round(badge * 1.15)}px Montserrat, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(m.id), cx, cy + badge * 0.06);
  }
}

interface AnnotateProps { m: Media; slug: string; onClose: () => void; onSend: (text: string, attachments: string[]) => void }

/**
 * Paint over what is wrong, number by number, and say what it should be. Each mark
 * becomes a black-and-white mask for vivid_retouch; a marked copy shows the model where.
 */
export function Annotate({ m, slug, onClose, onSend }: AnnotateProps) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [err, setErr] = useState('');
  const [marks, setMarks] = useState<Mark[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [tool, setTool] = useState<'brush' | 'rect'>('brush');
  const [size, setSize] = useState(0.035);
  const [box, setBox] = useState({ w: 0, h: 0, left: 0, top: 0 });
  const [saving, setSaving] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<{ id: number; stroke: Stroke } | null>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);

  useEffect(() => {
    let revoke = () => {};
    loadImage(m).then((r) => { revoke = r.revoke; setImg(r.img); }, (e) => setErr(errText(e)));
    return () => revoke();
  }, [m.path, m.url]);

  // The picture fits the stage; the canvas sits exactly on it.
  useLayoutEffect(() => {
    const el = stage.current; if (!el || !img) return;
    const fit = () => {
      const W = el.clientWidth, H = el.clientHeight;
      const k = Math.min(W / img.naturalWidth, H / img.naturalHeight);
      const w = Math.floor(img.naturalWidth * k), h = Math.floor(img.naturalHeight * k);
      setBox({ w, h, left: Math.floor((W - w) / 2), top: Math.floor((H - h) / 2) });
    };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(el);
    return () => ro.disconnect();
  }, [img]);

  const redraw = useCallback(() => {
    const c = canvas.current; if (!c || !box.w) return;
    const dpr = devicePixelRatio || 1;
    c.width = Math.round(box.w * dpr); c.height = Math.round(box.h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    drawMarks(ctx, marks, c.width, c.height, 11 * dpr);
    if (cursor && tool === 'brush') {
      ctx.beginPath(); ctx.arc(cursor[0] * c.width, cursor[1] * c.height, (size * c.width) / 2, 0, Math.PI * 2);
      ctx.lineWidth = dpr; ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.stroke();
    }
  }, [marks, box, cursor, size, tool]);
  useEffect(redraw, [redraw]);

  const at = (e: { clientX: number; clientY: number }): Pt => {
    const r = canvas.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  const down = (e: RPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    const p = at(e);
    const stroke: Stroke = { tool, size, pts: [p] };
    // While a note is open, new paint goes to the same mark; otherwise it starts the next one.
    const id = active ?? (marks.reduce((n, x) => Math.max(n, x.id), 0) + 1);
    drawing.current = { id, stroke };
    setMarks((ms) => (ms.some((x) => x.id === id) ? ms.map((x) => (x.id === id ? { ...x, strokes: [...x.strokes, stroke] } : x)) : [...ms, { id, strokes: [stroke], note: '' }]));
    setActive(id);
  };
  const move = (e: RPointerEvent<HTMLCanvasElement>) => {
    const p = at(e); setCursor(p);
    const d = drawing.current; if (!d) return;
    if (d.stroke.tool === 'rect') d.stroke.pts = [d.stroke.pts[0], p];
    else d.stroke.pts.push(p);
    setMarks((ms) => [...ms]);
  };
  const up = () => { drawing.current = null; };

  const undo = useCallback(() => {
    setMarks((ms) => {
      const last = [...ms].reverse().find((x) => x.strokes.length);
      if (!last) return ms;
      const strokes = last.strokes.slice(0, -1);
      return strokes.length ? ms.map((x) => (x.id === last.id ? { ...x, strokes } : x)) : ms.filter((x) => x.id !== last.id);
    });
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === 'TEXTAREA';
      if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !typing) { e.preventDefault(); undo(); }
      if (e.key === 'Escape') { if (active !== null) setActive(null); else onClose(); }
      if (!typing && e.key === 'b') setTool('brush');
      if (!typing && e.key === 'r') setTool('rect');
      if (!typing && (e.key === '[' || e.key === ']')) setSize((s) => Math.min(0.2, Math.max(0.005, s * (e.key === ']' ? 1.25 : 0.8))));
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [undo, active, onClose]);

  const setNote = (id: number, note: string) => setMarks((ms) => ms.map((x) => (x.id === id ? { ...x, note } : x)));
  const remove = (id: number) => { setMarks((ms) => ms.filter((x) => x.id !== id)); if (active === id) setActive(null); };
  const ready = marks.length > 0 && marks.every((x) => x.strokes.length && x.note.trim());

  const send = async () => {
    if (!img || !ready) return;
    setSaving(true); setErr('');
    try {
      const W = img.naturalWidth, H = img.naturalHeight;
      const name = stem(nameOf(m));
      // Masks at the picture's own size: white = edit, with a small margin around the paint.
      const masks: string[] = [];
      for (const mk of marks) {
        const c = document.createElement('canvas'); c.width = W; c.height = H;
        const ctx = c.getContext('2d')!;
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
        paintMark(ctx, mk, W, H, '#fff', 0.006);
        masks.push(await desk.files.save(slug, 'segni', `${name}-segno-${mk.id}-maschera.png`, await canvasBytes(c)));
      }
      // The marked copy the model looks at: at most 2400 px on the long side.
      const k = Math.min(1, 2400 / Math.max(W, H));
      const pc = document.createElement('canvas'); pc.width = Math.round(W * k); pc.height = Math.round(H * k);
      const pctx = pc.getContext('2d')!;
      pctx.drawImage(img, 0, 0, pc.width, pc.height);
      drawMarks(pctx, marks, pc.width, pc.height, Math.max(16, pc.width * 0.016));
      const preview = await desk.files.save(slug, 'segni', `${name}-segni.jpg`, await canvasBytes(pc, 'image/jpeg', 0.9));
      const source = m.path ?? m.assetId ?? m.url;
      const lines = marks.map((mk, i) => `${mk.id}. ${mk.note.trim()}\n   maschera: ${masks[i]}`);
      const text = [
        `Ritocca questa immagine con vivid_retouch, un segno alla volta, ogni volta sul risultato del segno precedente.`,
        `Immagine: ${source}`,
        ``,
        ...lines,
        ``,
        `Per ogni segno passa la sua maschera come mask e scrivi il prompt partendo dalla nota. Fuori dalle maschere non deve cambiare niente. I segni numerati sono visibili in ${preview}. Alla fine fammi vedere il risultato accanto all'originale.`,
      ].join('\n');
      onSend(text, [preview]);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setSaving(false);
    }
  };

  const activeMark = marks.find((x) => x.id === active && x.strokes.length);
  const pop = activeMark && box.w ? (() => { const b = bbox(activeMark); return { left: box.left + Math.min(b.x1 * box.w + 14, box.w - 250), top: box.top + Math.max(0, Math.min(b.y0 * box.h, box.h - 150)) }; })() : null;

  return (
    <div className="tool-screen" onClick={(e) => e.stopPropagation()}>
      <div className="ts-bar">
        <span className="ts-title">Segna da correggere</span>
        <span className="mono faint small">{nameOf(m)}</span>
        <span className="spacer" />
        <div className="seg">
          <button className={tool === 'brush' ? 'on' : ''} onClick={() => setTool('brush')} title="Pennello (B)">● Pennello</button>
          <button className={tool === 'rect' ? 'on' : ''} onClick={() => setTool('rect')} title="Riquadro (R)">▭ Riquadro</button>
        </div>
        {tool === 'brush' && <label className="ts-range" title="Misura del pennello ([ e ])">
          <input type="range" min={0.005} max={0.2} step={0.001} value={size} onChange={(e) => setSize(Number(e.target.value))} />
        </label>}
        <button className="ghost" onClick={undo} disabled={!marks.length} title="Annulla l'ultimo tratto (⌘Z)">Annulla</button>
        <button className="ghost" onClick={onClose}>Chiudi</button>
      </div>
      <div className="ts-body">
        <div className="ts-stage" ref={stage}>
          {!img && !err && <p className="faint small ts-loading">Carico l'immagine…</p>}
          {err && <p className="err small ts-loading">{err}</p>}
          {img && box.w > 0 && <>
            <img className="ts-img" src={img.src} style={{ left: box.left, top: box.top, width: box.w, height: box.h }} draggable={false} />
            <canvas ref={canvas} className="ts-canvas" style={{ left: box.left, top: box.top, width: box.w, height: box.h, cursor: tool === 'brush' ? 'none' : 'crosshair' }}
              onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => setCursor(null)} />
            {pop && activeMark && (
              <div className="mark-pop" style={pop} onPointerDown={(e) => e.stopPropagation()}>
                <div className="mark-pop-head"><span className="mark-dot" style={{ background: colorOf(activeMark.id) }}>{activeMark.id}</span>Cosa va corretto qui?</div>
                <textarea autoFocus rows={3} value={activeMark.note} placeholder="es. il ricamo è rosa antico, non rosso; le roselline sono più piccole"
                  onChange={(e) => setNote(activeMark.id, e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); setActive(null); } }} />
                <div className="mark-pop-actions">
                  <span className="faint small">Puoi continuare a dipingere su questo segno</span>
                  <button className="ghost" onClick={() => remove(activeMark.id)}>Elimina</button>
                  <button className="primary" onClick={() => setActive(null)}>Fatto</button>
                </div>
              </div>
            )}
          </>}
        </div>
        <aside className="ts-side">
          <div className="eyebrow">Segni</div>
          {marks.length === 0 && <p className="faint small">Dipingi sopra quello che non va (o traccia un riquadro) e scrivi cosa deve diventare. Ogni segno è un ritocco separato: il resto dell'immagine non cambia.</p>}
          {marks.map((mk) => (
            <div key={mk.id} className={`mark-row ${active === mk.id ? 'on' : ''}`} onClick={() => setActive(mk.id)}>
              <span className="mark-dot" style={{ background: colorOf(mk.id) }}>{mk.id}</span>
              <textarea rows={2} value={mk.note} placeholder="Cosa va corretto…" onChange={(e) => setNote(mk.id, e.target.value)} />
              <button className="mark-x" onClick={(e) => { e.stopPropagation(); remove(mk.id); }} title="Elimina il segno">×</button>
            </div>
          ))}
          <span className="spacer" />
          {err && img && <p className="err small">{err}</p>}
          <button className="primary" disabled={!ready || saving} onClick={() => void send()}
            title={ready ? 'Salva maschere e copia segnata, e prepara il messaggio per il ritocco' : 'Ogni segno ha bisogno di una nota'}>
            {saving ? 'Preparo…' : `Manda al ritocco${marks.length > 1 ? ` (${marks.length})` : ''}`}
          </button>
          <small className="faint">Il messaggio resta nella chat da inviare: lo puoi rileggere prima. Ogni ritocco costa da 2 a 12 crediti secondo il modello.</small>
        </aside>
      </div>
    </div>
  );
}

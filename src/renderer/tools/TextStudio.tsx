import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { Media } from '../types';
import { canvasBytes, desk, errText, loadImage, nameOf, stem } from '../util';

/* Everything is stored in fractions of the canvas, so preview and export draw the same picture at any size. */
interface Box { color: string; opacity: number; pad: number; radius: number }
interface Layer {
  id: string; text: string; font: string; weight: number; italic: boolean; upper: boolean;
  /** Font size as a fraction of the canvas height. */ size: number;
  color: string; align: 'left' | 'center' | 'right';
  /** Centre of the text block, fractions of width/height. */ x: number; y: number;
  spacing: number; lineHeight: number; shadow: boolean; box: Box | null;
}
type Ratio = 'orig' | '1:1' | '4:5' | '9:16' | '16:9';
interface Doc { ratio: Ratio; zoom: number; ox: number; oy: number; shade: 'none' | 'bottom' | 'top' | 'full'; layers: Layer[] }

/** Font → weights it has (Google Fonts, loaded in index.html). */
export const FONTS: Record<string, number[]> = {
  'Montserrat': [500, 600, 800, 900],
  'Playfair Display': [400, 700, 900],
  'Bodoni Moda': [400, 700, 900],
  'DM Serif Display': [400],
  'Instrument Serif': [400],
  'Cormorant Garamond': [400, 600, 700],
  'Bebas Neue': [400],
  'Anton': [400],
  'Archivo Black': [400],
  'Syne': [500, 700, 800],
  'Unbounded': [400, 700, 900],
  'Caveat': [500, 700],
  'Source Serif 4': [300, 400, 600],
};
const SWATCHES = ['#ffffff', '#0b0b0b', '#f3eee8', '#e6b596', '#ff3d70', '#d4af37', '#1f3a5f', '#2f5d50'];
const RATIOS: Array<[Ratio, string]> = [['orig', 'Originale'], ['1:1', '1:1'], ['4:5', '4:5'], ['9:16', '9:16'], ['16:9', '16:9']];

let seq = 0;
const nid = () => `t${Date.now().toString(36)}${seq++}`;
const PRESETS: Record<string, () => Omit<Layer, 'id'>> = {
  Titolo: () => ({ text: 'NUOVA COLLEZIONE', font: 'Bebas Neue', weight: 400, italic: false, upper: true, size: 0.1, color: '#ffffff', align: 'center', x: 0.5, y: 0.78, spacing: 0.04, lineHeight: 0.95, shadow: true, box: null }),
  Sottotitolo: () => ({ text: 'Fatto a mano in Italia', font: 'Playfair Display', weight: 400, italic: true, upper: false, size: 0.042, color: '#ffffff', align: 'center', x: 0.5, y: 0.87, spacing: 0, lineHeight: 1.15, shadow: true, box: null }),
  Badge: () => ({ text: '-30%', font: 'Montserrat', weight: 900, italic: false, upper: true, size: 0.05, color: '#0b0b0b', align: 'center', x: 0.82, y: 0.12, spacing: 0.02, lineHeight: 1, shadow: false, box: { color: '#ffffff', opacity: 1, pad: 0.45, radius: 0.25 } }),
  Pulsante: () => ({ text: 'SCOPRI ORA', font: 'Montserrat', weight: 800, italic: false, upper: true, size: 0.032, color: '#ffffff', align: 'center', x: 0.5, y: 0.92, spacing: 0.16, lineHeight: 1, shadow: false, box: { color: '#0b0b0b', opacity: 0.85, pad: 0.8, radius: 1 } }),
};

const spec = (l: Layer, px: number) => `${l.italic ? 'italic ' : ''}${l.weight} ${px}px "${l.font}"`;
const rgba = (hex: string, a: number) => { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`; };

/** Output size: the picture's own resolution, cropped to the format; at least 1080 on the short side. */
function outSize(doc: Doc, iw: number, ih: number) {
  let W = iw, H = ih;
  if (doc.ratio !== 'orig') {
    const [a, b] = doc.ratio.split(':').map(Number); const r = a / b;
    if (iw / ih > r) { H = ih; W = Math.round(ih * r); } else { W = iw; H = Math.round(iw / r); }
  }
  const k = Math.min(Math.max(1, 1080 / Math.min(W, H)), 4096 / Math.max(W, H));
  return { W: Math.round(W * k), H: Math.round(H * k) };
}

type Hit = { id: string; x: number; y: number; w: number; h: number };
/** Draws the whole graphic on a W×H context; returns the text boxes (canvas pixels) for hit testing. */
function draw(ctx: CanvasRenderingContext2D, W: number, H: number, doc: Doc, img: HTMLImageElement): Hit[] {
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const s = Math.max(W / iw, H / ih) * doc.zoom;
  const dw = iw * s, dh = ih * s;
  const dx = -(dw - W) * (doc.ox + 1) / 2, dy = -(dh - H) * (doc.oy + 1) / 2;
  ctx.clearRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, dx, dy, dw, dh);
  if (doc.shade !== 'none') {
    const g = doc.shade === 'full' ? null : ctx.createLinearGradient(0, doc.shade === 'bottom' ? H : 0, 0, doc.shade === 'bottom' ? H * 0.45 : H * 0.55);
    if (g) { g.addColorStop(0, 'rgba(0,0,0,.62)'); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; } else ctx.fillStyle = 'rgba(0,0,0,.32)';
    ctx.fillRect(0, 0, W, H);
  }
  const hits: Hit[] = [];
  for (const l of doc.layers) {
    const px = l.size * H;
    ctx.save();
    ctx.font = spec(l, px);
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${l.spacing * px}px`;
    const lines = (l.upper ? l.text.toUpperCase() : l.text).split('\n');
    const widths = lines.map((t) => ctx.measureText(t).width - (t ? l.spacing * px : 0));
    const bw = Math.max(1, ...widths), lh = px * l.lineHeight, bh = lh * lines.length;
    const cx = l.x * W, cy = l.y * H;
    const left = cx - bw / 2, top = cy - bh / 2;
    const pad = l.box ? l.box.pad * px : 0;
    if (l.box) {
      ctx.fillStyle = rgba(l.box.color, l.box.opacity);
      ctx.beginPath();
      ctx.roundRect(left - pad, top - pad * 0.7, bw + pad * 2, bh + pad * 1.4, Math.min(l.box.radius * px, (bh + pad * 1.4) / 2));
      ctx.fill();
    }
    if (l.shadow) { ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = px * 0.18; ctx.shadowOffsetY = px * 0.04; }
    ctx.fillStyle = l.color; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    lines.forEach((t, i) => {
      const x = l.align === 'left' ? left : l.align === 'right' ? left + bw - widths[i] : left + (bw - widths[i]) / 2;
      ctx.fillText(t, x, top + lh * (i + 0.5));
    });
    ctx.restore();
    hits.push({ id: l.id, x: left - pad, y: top - pad * 0.7, w: bw + pad * 2, h: bh + pad * 1.4 });
  }
  return hits;
}

interface TextStudioProps { m: Media; slug: string; onClose: () => void; onUse: (path: string) => void }

export function TextStudio({ m, slug, onClose, onUse }: TextStudioProps) {
  const key = `textstudio:${m.path ?? m.url}`;
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [err, setErr] = useState('');
  const [doc, setDoc] = useState<Doc>(() => {
    try { const d = JSON.parse(localStorage.getItem(key) ?? '') as Doc; if (Array.isArray(d.layers)) return d; } catch { /* new */ }
    return { ratio: 'orig', zoom: 1, ox: 0, oy: 0, shade: 'none', layers: [] };
  });
  const [sel, setSel] = useState<string | null>(null);
  const [fontTick, setFontTick] = useState(0);
  const [view, setView] = useState({ w: 0, h: 0 });
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [guides, setGuides] = useState<{ v: boolean; h: boolean }>({ v: false, h: false });
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hits = useRef<Hit[]>([]);
  const textBox = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let revoke = () => {};
    loadImage(m).then((r) => { revoke = r.revoke; setImg(r.img); }, (e) => setErr(errText(e)));
    return () => revoke();
  }, [m.path, m.url]);
  useEffect(() => { localStorage.setItem(key, JSON.stringify(doc)); setSaved(null); }, [doc, key]);
  // Canvas text needs the web font loaded first, or it draws in the fallback font.
  useEffect(() => {
    void Promise.all(doc.layers.map((l) => document.fonts.load(spec(l, 40), l.text || 'A'))).then(() => setFontTick((t) => t + 1));
  }, [doc.layers.map((l) => `${l.font}/${l.weight}/${l.italic}`).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const size = img ? outSize(doc, img.naturalWidth, img.naturalHeight) : { W: 1, H: 1 };
  useLayoutEffect(() => {
    const el = stage.current; if (!el || !img) return;
    const fit = () => { const k = Math.min((el.clientWidth - 40) / size.W, (el.clientHeight - 40) / size.H); setView({ w: Math.floor(size.W * k), h: Math.floor(size.H * k) }); };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(el);
    return () => ro.disconnect();
  }, [img, size.W, size.H]);

  useEffect(() => {
    const c = canvas.current; if (!c || !img || !view.w) return;
    const dpr = devicePixelRatio || 1;
    c.width = Math.round(view.w * dpr); c.height = Math.round(view.h * dpr);
    const ctx = c.getContext('2d')!;
    hits.current = draw(ctx, c.width, c.height, doc, img);
    const h = hits.current.find((x) => x.id === sel);
    ctx.save();
    if (h) { ctx.setLineDash([6 * dpr, 4 * dpr]); ctx.lineWidth = dpr; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeRect(h.x - 4 * dpr, h.y - 4 * dpr, h.w + 8 * dpr, h.h + 8 * dpr); }
    ctx.setLineDash([]); ctx.strokeStyle = 'rgba(255, 61, 112, .9)'; ctx.lineWidth = dpr;
    if (guides.v) { ctx.beginPath(); ctx.moveTo(c.width / 2, 0); ctx.lineTo(c.width / 2, c.height); ctx.stroke(); }
    if (guides.h) { ctx.beginPath(); ctx.moveTo(0, c.height / 2); ctx.lineTo(c.width, c.height / 2); ctx.stroke(); }
    ctx.restore();
  }, [doc, img, view, sel, fontTick, guides]);

  const patch = (id: string, p: Partial<Layer>) => setDoc((d) => ({ ...d, layers: d.layers.map((l) => (l.id === id ? { ...l, ...p } : l)) }));
  const add = (preset: keyof typeof PRESETS) => {
    const l = { id: nid(), ...PRESETS[preset]() };
    setDoc((d) => ({ ...d, layers: [...d.layers, l] }));
    setSel(l.id);
    requestAnimationFrame(() => textBox.current?.select());
  };
  const del = (id: string) => { setDoc((d) => ({ ...d, layers: d.layers.filter((l) => l.id !== id) })); setSel(null); };
  const dup = (id: string) => {
    const l = doc.layers.find((x) => x.id === id); if (!l) return;
    const c = { ...l, id: nid(), y: Math.min(0.95, l.y + 0.06), box: l.box && { ...l.box } };
    setDoc((d) => ({ ...d, layers: [...d.layers, c] })); setSel(c.id);
  };

  /** Drag a text to move it (snaps to the centre lines); drag the background to reframe the photo. */
  const down = (e: RPointerEvent<HTMLCanvasElement>) => {
    if (!img) return;
    const c = e.currentTarget; const r = c.getBoundingClientRect(); const dpr = c.width / r.width;
    const px = (e.clientX - r.left) * dpr, py = (e.clientY - r.top) * dpr;
    const hit = [...hits.current].reverse().find((h) => px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h);
    try { c.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    const x0 = e.clientX, y0 = e.clientY;
    if (hit) {
      setSel(hit.id);
      const l = doc.layers.find((x) => x.id === hit.id)!; const lx = l.x, ly = l.y;
      const move = (ev: PointerEvent) => {
        let x = lx + (ev.clientX - x0) / r.width, y = ly + (ev.clientY - y0) / r.height;
        const v = Math.abs(x - 0.5) < 0.012, h = Math.abs(y - 0.5) < 0.012;
        if (v) x = 0.5; if (h) y = 0.5;
        setGuides({ v, h });
        patch(hit.id, { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) });
      };
      const up = () => { setGuides({ v: false, h: false }); removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
      return;
    }
    setSel(null);
    const W = r.width, H = r.height, iw = img.naturalWidth, ih = img.naturalHeight;
    const s = Math.max(W / iw, H / ih) * doc.zoom;
    const fx = iw * s - W, fy = ih * s - H; const ox = doc.ox, oy = doc.oy;
    if (fx < 1 && fy < 1) return;
    const move = (ev: PointerEvent) => setDoc((d) => ({
      ...d,
      ox: fx >= 1 ? Math.min(1, Math.max(-1, ox - (2 * (ev.clientX - x0)) / fx)) : d.ox,
      oy: fy >= 1 ? Math.min(1, Math.max(-1, oy - (2 * (ev.clientY - y0)) / fy)) : d.oy,
    }));
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const typing = ['TEXTAREA', 'INPUT', 'SELECT'].includes((e.target as HTMLElement)?.tagName);
      if (e.key === 'Escape') { if (sel && !typing) setSel(null); else if (!typing) onClose(); else (e.target as HTMLElement).blur(); }
      if (!typing && sel && (e.key === 'Backspace' || e.key === 'Delete')) del(sel);
      if (!typing && sel && e.key.startsWith('Arrow')) {
        e.preventDefault();
        const st = e.shiftKey ? 0.02 : 0.004;
        const l = doc.layers.find((x) => x.id === sel); if (!l) return;
        patch(sel, { x: l.x + (e.key === 'ArrowRight' ? st : e.key === 'ArrowLeft' ? -st : 0), y: l.y + (e.key === 'ArrowDown' ? st : e.key === 'ArrowUp' ? -st : 0) });
      }
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  });

  const exportIt = useCallback(async () => {
    if (!img) return;
    setBusy(true); setErr('');
    try {
      await Promise.all(doc.layers.map((l) => document.fonts.load(spec(l, 40), l.text || 'A')));
      const c = document.createElement('canvas'); c.width = size.W; c.height = size.H;
      draw(c.getContext('2d')!, size.W, size.H, doc, img);
      const tag = doc.ratio === 'orig' ? '' : `-${doc.ratio.replace(':', 'x')}`;
      const p = await desk.files.save(slug, 'grafiche', `${stem(nameOf(m))}-grafica${tag}.jpg`, await canvasBytes(c, 'image/jpeg', 0.93));
      setSaved(p);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }, [img, doc, size.W, size.H, slug, m]);

  const share = async (p: string) => {
    try { const r = await desk.files.share({ path: p }); if (r !== 'menu') setNote(r === 'copied' ? 'Copiata negli appunti: incollala nell\'app che vuoi.' : 'Ecco il file nella cartella.'); }
    catch (e) { setErr(errText(e)); }
  };
  const copy = async (p: string) => { try { await desk.files.copy({ path: p }); setNote('Copiata negli appunti.'); } catch (e) { setErr(errText(e)); } };

  const l = doc.layers.find((x) => x.id === sel);
  return (
    <div className="tool-screen" onClick={(e) => e.stopPropagation()}>
      <div className="ts-bar">
        <span className="ts-title">Testo e grafica</span>
        <span className="mono faint small">{nameOf(m)} · {size.W}×{size.H}</span>
        <span className="spacer" />
        <div className="seg">{RATIOS.map(([r, lab]) => <button key={r} className={doc.ratio === r ? 'on' : ''} onClick={() => setDoc((d) => ({ ...d, ratio: r, ox: 0, oy: 0 }))}>{lab}</button>)}</div>
        <button className="ghost" onClick={onClose}>Chiudi</button>
      </div>
      <div className="ts-body">
        <div className="ts-stage ts-center" ref={stage}>
          {!img && !err && <p className="faint small">Carico l'immagine…</p>}
          {err && !img && <p className="err small">{err}</p>}
          {img && view.w > 0 && <canvas ref={canvas} className="ts-graphic" style={{ width: view.w, height: view.h }} onPointerDown={down}
            onDoubleClick={() => { if (sel) textBox.current?.focus(); }} />}
        </div>
        <aside className="ts-side">
          <div className="eyebrow">Aggiungi</div>
          <div className="ts-presets">{Object.keys(PRESETS).map((p) => <button key={p} className="ghost" onClick={() => add(p as keyof typeof PRESETS)}>+ {p}</button>)}</div>

          {l ? (
            <div className="ts-props">
              <textarea ref={textBox} rows={3} value={l.text} onChange={(e) => patch(l.id, { text: e.target.value })} />
              <div className="ts-row">
                <select value={l.font} onChange={(e) => { const w = FONTS[e.target.value]; patch(l.id, { font: e.target.value, weight: w.includes(l.weight) ? l.weight : w[w.length - 1] }); }} style={{ fontFamily: `"${l.font}"` }}>
                  {Object.keys(FONTS).map((f) => <option key={f} value={f} style={{ fontFamily: `"${f}"` }}>{f}</option>)}
                </select>
                <select value={l.weight} onChange={(e) => patch(l.id, { weight: Number(e.target.value) })} disabled={FONTS[l.font].length < 2}>
                  {FONTS[l.font].map((w) => <option key={w} value={w}>{w}</option>)}
                </select>
              </div>
              <label className="ts-slider">Misura<input type="range" min={0.012} max={0.3} step={0.001} value={l.size} onChange={(e) => patch(l.id, { size: Number(e.target.value) })} /></label>
              <label className="ts-slider">Spaziatura<input type="range" min={-0.05} max={0.5} step={0.005} value={l.spacing} onChange={(e) => patch(l.id, { spacing: Number(e.target.value) })} /></label>
              <label className="ts-slider">Interlinea<input type="range" min={0.7} max={2} step={0.01} value={l.lineHeight} onChange={(e) => patch(l.id, { lineHeight: Number(e.target.value) })} /></label>
              <div className="ts-row ts-colors">
                {SWATCHES.map((c) => <button key={c} className={`sw ${l.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => patch(l.id, { color: c })} title={c} />)}
                <input type="color" value={l.color} onChange={(e) => patch(l.id, { color: e.target.value })} title="Altro colore" />
              </div>
              <div className="ts-row">
                <div className="seg">{(['left', 'center', 'right'] as const).map((a) => <button key={a} className={l.align === a ? 'on' : ''} onClick={() => patch(l.id, { align: a })}>{a === 'left' ? '⇤' : a === 'center' ? '↔' : '⇥'}</button>)}</div>
                <div className="seg">
                  <button className={l.upper ? 'on' : ''} onClick={() => patch(l.id, { upper: !l.upper })} title="Maiuscolo">AA</button>
                  <button className={l.italic ? 'on' : ''} onClick={() => patch(l.id, { italic: !l.italic })} title="Corsivo"><em>I</em></button>
                  <button className={l.shadow ? 'on' : ''} onClick={() => patch(l.id, { shadow: !l.shadow })} title="Ombra">◐</button>
                  <button className={l.box ? 'on' : ''} onClick={() => patch(l.id, { box: l.box ? null : { color: '#0b0b0b', opacity: 0.8, pad: 0.6, radius: 0.3 } })} title="Fondo dietro il testo">▬</button>
                </div>
              </div>
              {l.box && (
                <div className="ts-boxprops">
                  <input type="color" value={l.box.color} onChange={(e) => patch(l.id, { box: { ...l.box!, color: e.target.value } })} title="Colore del fondo" />
                  <label className="ts-slider">Opacità<input type="range" min={0.1} max={1} step={0.01} value={l.box.opacity} onChange={(e) => patch(l.id, { box: { ...l.box!, opacity: Number(e.target.value) } })} /></label>
                  <label className="ts-slider">Margine<input type="range" min={0.1} max={1.6} step={0.01} value={l.box.pad} onChange={(e) => patch(l.id, { box: { ...l.box!, pad: Number(e.target.value) } })} /></label>
                  <label className="ts-slider">Angoli<input type="range" min={0} max={1} step={0.01} value={l.box.radius} onChange={(e) => patch(l.id, { box: { ...l.box!, radius: Number(e.target.value) } })} /></label>
                </div>
              )}
              <div className="ts-row">
                <button className="ghost" onClick={() => dup(l.id)}>Duplica</button>
                <button className="ghost" onClick={() => del(l.id)}>Elimina</button>
              </div>
            </div>
          ) : (
            <div className="ts-props">
              <p className="faint small">{doc.layers.length ? 'Clicca un testo per modificarlo. Trascina la foto per inquadrarla.' : 'Aggiungi un testo. I testi si spostano trascinandoli (si agganciano al centro); la foto si inquadra trascinando lo sfondo.'}</p>
              <label className="ts-slider">Zoom foto<input type="range" min={1} max={3} step={0.01} value={doc.zoom} onChange={(e) => setDoc((d) => ({ ...d, zoom: Number(e.target.value) }))} /></label>
              <label className="ts-slider">Sfumatura
                <select value={doc.shade} onChange={(e) => setDoc((d) => ({ ...d, shade: e.target.value as Doc['shade'] }))}>
                  <option value="none">nessuna</option><option value="bottom">scura in basso</option><option value="top">scura in alto</option><option value="full">velo su tutta</option>
                </select>
              </label>
            </div>
          )}

          <span className="spacer" />
          {err && img && <p className="err small">{err}</p>}
          {note && <p className="faint small">{note}</p>}
          {saved ? (
            <div className="ts-saved">
              <span className="mono small" title={saved}>Salvata: {saved.split(/[\\/]/).slice(-2).join('/')}</span>
              <div className="ts-row">
                <button className="primary" onClick={() => void share(saved)}>{desk.platform === 'darwin' ? 'Condividi…' : 'Condividi'}</button>
                <button className="ghost" onClick={() => void copy(saved)}>Copia</button>
                <button className="ghost" onClick={() => desk.files.reveal(saved)}>Mostra</button>
                <button className="ghost" onClick={() => onUse(saved)}>Usa nel messaggio</button>
              </div>
            </div>
          ) : (
            <button className="primary" disabled={!img || busy} onClick={() => void exportIt()}>{busy ? 'Esporto…' : `Esporta JPG ${size.W}×${size.H}`}</button>
          )}
        </aside>
      </div>
    </div>
  );
}

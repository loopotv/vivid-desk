import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent as RDragEvent, type PointerEvent as RPointerEvent } from 'react';
import type { Media } from '../types';
import { canvasBytes, desk, errText, IMG, loadImage, nameOf, stem } from '../util';
import { Picker, useImagePool } from './Compare';

/* Everything is stored in fractions of the canvas, so preview and export draw the same picture at any size. */
interface Box { color: string; opacity: number; pad: number; radius: number }
interface TextLayer {
  /** Absent in docs saved before images and shapes existed. */ kind?: 'text';
  id: string; text: string; font: string; weight: number; italic: boolean; upper: boolean;
  /** Font size as a fraction of the canvas height. */ size: number;
  color: string; align: 'left' | 'center' | 'right';
  /** Point the block hangs from, fractions of width/height: its centre, or its left/right edge with `anchor`. */ x: number; y: number;
  anchor?: 'left' | 'center' | 'right';
  /** Widest the block may get, fraction of the canvas width: the text shrinks to fit (presets work on every format). */ fit?: number;
  spacing: number; lineHeight: number; shadow: boolean; box: Box | null;
}
/** A picture on top of the photo (logo, second product, texture), by path. */
interface ImageLayer { kind: 'image'; id: string; src: string; name: string; x: number; y: number; /** Width, fraction of the canvas width. */ w: number; opacity: number; radius: number; shadow: boolean }
/** Hairline frames, rules and solid panels for the preset layouts. */
interface ShapeLayer { kind: 'shape'; id: string; shape: 'frame' | 'line' | 'rect'; x: number; y: number; w: number; h: number; color: string; opacity: number; /** Line weight, fraction of the canvas height. */ stroke: number }
type Layer = TextLayer | ImageLayer | ShapeLayer;
const isText = (l: Layer): l is TextLayer => !l.kind || l.kind === 'text';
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

/** Stable empty list: a fresh [] each render would re-run the pool loader forever. */
const NO_REMOTE: Media[] = [];
let seq = 0;
const nid = () => `t${Date.now().toString(36)}${seq++}`;
type New<T> = Omit<T, 'id'>;
const PRESETS: Record<string, () => New<TextLayer>> = {
  Titolo: () => ({ text: 'NUOVA COLLEZIONE', font: 'Bebas Neue', weight: 400, italic: false, upper: true, size: 0.1, color: '#ffffff', align: 'center', x: 0.5, y: 0.78, spacing: 0.04, lineHeight: 0.95, shadow: true, box: null }),
  Sottotitolo: () => ({ text: 'Fatto a mano in Italia', font: 'Playfair Display', weight: 400, italic: true, upper: false, size: 0.042, color: '#ffffff', align: 'center', x: 0.5, y: 0.87, spacing: 0, lineHeight: 1.15, shadow: true, box: null }),
  Badge: () => ({ text: '-30%', font: 'Montserrat', weight: 900, italic: false, upper: true, size: 0.05, color: '#0b0b0b', align: 'center', x: 0.82, y: 0.12, spacing: 0.02, lineHeight: 1, shadow: false, box: { color: '#ffffff', opacity: 1, pad: 0.45, radius: 0.25 } }),
  Pulsante: () => ({ text: 'SCOPRI ORA', font: 'Montserrat', weight: 800, italic: false, upper: true, size: 0.032, color: '#ffffff', align: 'center', x: 0.5, y: 0.92, spacing: 0.16, lineHeight: 1, shadow: false, box: { color: '#0b0b0b', opacity: 0.85, pad: 0.8, radius: 1 } }),
};

const T = (p: Partial<TextLayer> & Pick<TextLayer, 'text' | 'font' | 'size' | 'y'>): New<TextLayer> => ({
  weight: 400, italic: false, upper: false, color: '#ffffff', align: 'center', x: 0.5, spacing: 0, lineHeight: 1.1, shadow: false, box: null, ...p,
});
const S = (p: Partial<ShapeLayer> & Pick<ShapeLayer, 'shape'>): New<ShapeLayer> => ({ kind: 'shape', x: 0.5, y: 0.5, w: 0.2, h: 0.2, color: '#ffffff', opacity: 1, stroke: 0.002, ...p });

/** Finished layouts: they replace texts and shapes, imported pictures stay. Sizes are fractions, so they hold on every format. */
interface Template { name: string; shade: Doc['shade']; layers: () => Array<New<TextLayer> | New<ShapeLayer>> }
const TEMPLATES: Template[] = [
  { name: 'Copertina', shade: 'bottom', layers: () => [
    T({ text: 'MAISON', font: 'Bodoni Moda', weight: 900, size: 0.15, y: 0.1, spacing: 0.02, fit: 0.88, shadow: true }),
    T({ text: 'AUTUNNO · INVERNO 2026', font: 'Montserrat', weight: 600, size: 0.019, y: 0.19, spacing: 0.32, fit: 0.8 }),
    T({ text: 'La villa\ndegli affreschi', font: 'Instrument Serif', italic: true, size: 0.072, y: 0.85, x: 0.07, anchor: 'left', align: 'left', lineHeight: 0.98, fit: 0.7, shadow: true }),
  ] },
  { name: 'Editoriale', shade: 'bottom', layers: () => [
    T({ text: 'CAPITOLO 01', font: 'Montserrat', weight: 600, size: 0.018, y: 0.755, x: 0.07, anchor: 'left', align: 'left', spacing: 0.35 }),
    T({ text: 'Fiori appassiti', font: 'Playfair Display', italic: true, size: 0.08, y: 0.815, x: 0.07, anchor: 'left', align: 'left', fit: 0.86, shadow: true }),
    S({ shape: 'line', x: 0.13, y: 0.873, w: 0.12, h: 0, stroke: 0.0022 }),
    T({ text: 'Pizzo avorio, luce di Sicilia.', font: 'Source Serif 4', weight: 300, size: 0.026, y: 0.915, x: 0.07, anchor: 'left', align: 'left', fit: 0.86 }),
  ] },
  { name: 'Lancio', shade: 'bottom', layers: () => [
    T({ text: 'NUOVA COLLEZIONE', font: 'Bebas Neue', size: 0.105, y: 0.74, spacing: 0.035, lineHeight: 0.95, fit: 0.9, upper: true, shadow: true }),
    T({ text: 'Disponibile dal 12 dicembre', font: 'Playfair Display', italic: true, size: 0.036, y: 0.825, fit: 0.86, shadow: true }),
    T({ text: 'SCOPRI ORA', font: 'Montserrat', weight: 800, size: 0.026, y: 0.905, spacing: 0.18, upper: true, color: '#0b0b0b', box: { color: '#ffffff', opacity: 1, pad: 0.9, radius: 1 } }),
  ] },
  { name: 'Promo', shade: 'full', layers: () => [
    T({ text: '−30%', font: 'Anton', size: 0.22, y: 0.44, fit: 0.8, shadow: true, lineHeight: 1 }),
    T({ text: 'SOLO PER 48 ORE', font: 'Montserrat', weight: 800, size: 0.026, y: 0.575, spacing: 0.3, upper: true, color: '#0b0b0b', box: { color: '#ffffff', opacity: 1, pad: 0.7, radius: 0.15 } }),
    T({ text: 'su tutta la collezione', font: 'Instrument Serif', italic: true, size: 0.045, y: 0.65, fit: 0.8, shadow: true }),
  ] },
  { name: 'Minimal', shade: 'none', layers: () => [
    T({ text: 'MAISON', font: 'Montserrat', weight: 500, size: 0.02, y: 0.055, spacing: 0.65, upper: true, shadow: true }),
    T({ text: 'maison.it', font: 'Montserrat', weight: 500, size: 0.016, y: 0.955, spacing: 0.2, shadow: true }),
  ] },
  { name: 'Galleria', shade: 'none', layers: () => [
    S({ shape: 'frame', w: 0.92, h: 0.94, stroke: 0.0024, opacity: 0.9 }),
    T({ text: 'N° 07 — Abito in pizzo', font: 'Cormorant Garamond', weight: 600, italic: true, size: 0.03, y: 0.915, fit: 0.8, shadow: true }),
  ] },
  { name: 'Citazione', shade: 'full', layers: () => [
    T({ text: '“Il silenzio\ndi una villa\naddormentata.”', font: 'Cormorant Garamond', italic: true, size: 0.072, y: 0.46, lineHeight: 1.05, fit: 0.82, shadow: true }),
    S({ shape: 'line', y: 0.615, w: 0.08, h: 0, stroke: 0.002 }),
    T({ text: 'COLLEZIONE 2026', font: 'Montserrat', weight: 600, size: 0.017, y: 0.655, spacing: 0.4 }),
  ] },
  { name: 'Scheda', shade: 'bottom', layers: () => [
    T({ text: 'NUOVO', font: 'Montserrat', weight: 800, size: 0.02, y: 0.075, x: 0.07, anchor: 'left', spacing: 0.22, upper: true, color: '#0b0b0b', box: { color: '#ffffff', opacity: 1, pad: 0.7, radius: 1 } }),
    T({ text: 'Abito in pizzo', font: 'Playfair Display', weight: 700, size: 0.046, y: 0.86, x: 0.07, anchor: 'left', align: 'left', fit: 0.6, shadow: true }),
    T({ text: '€ 290', font: 'Montserrat', weight: 800, size: 0.036, y: 0.92, x: 0.07, anchor: 'left', align: 'left', color: '#e6b596', shadow: true }),
    T({ text: 'ACQUISTA', font: 'Montserrat', weight: 800, size: 0.022, y: 0.92, x: 0.93, anchor: 'right', spacing: 0.2, upper: true, box: { color: '#ffffff', opacity: 0, pad: 0.8, radius: 1 } }),
    S({ shape: 'line', x: 0.85, y: 0.945, w: 0.13, h: 0, stroke: 0.0018 }),
  ] },
];

const spec = (l: TextLayer, px: number) => `${l.italic ? 'italic ' : ''}${l.weight} ${px}px "${l.font}"`;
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

/** `ring`: only the outline is grabbable (a frame around the whole picture must not swallow every click). */
type Hit = { id: string; x: number; y: number; w: number; h: number; ring?: number };
/** Draws the whole graphic on a W×H context; returns the text boxes (canvas pixels) for hit testing. */
function draw(ctx: CanvasRenderingContext2D, W: number, H: number, doc: Doc, img: HTMLImageElement, pics: Map<string, HTMLImageElement>): Hit[] {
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
    if (l.kind === 'image') {
      const p = pics.get(l.src);
      const dw = l.w * W, dh = p ? (dw * p.naturalHeight) / p.naturalWidth : dw;
      const left = l.x * W - dw / 2, top = l.y * H - dh / 2;
      if (p) {
        ctx.save();
        ctx.globalAlpha = l.opacity;
        if (l.shadow) { ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = dw * 0.06; ctx.shadowOffsetY = dw * 0.015; }
        if (l.radius > 0) {
          // The shadow belongs to the rounded shape, so draw it once on the clip's outline, then the picture inside.
          ctx.beginPath(); ctx.roundRect(left, top, dw, dh, l.radius * Math.min(dw, dh) / 2);
          if (l.shadow) { ctx.fillStyle = 'rgba(0,0,0,1)'; ctx.fill(); ctx.shadowColor = 'transparent'; }
          ctx.clip();
        }
        ctx.drawImage(p, left, top, dw, dh);
        ctx.restore();
      }
      hits.push({ id: l.id, x: left, y: top, w: dw, h: dh });
      continue;
    }
    if (l.kind === 'shape') {
      const sw = Math.max(1, l.stroke * H), w = l.w * W, h = l.shape === 'line' ? sw : l.h * H;
      const left = l.x * W - w / 2, top = l.y * H - h / 2;
      ctx.save();
      ctx.globalAlpha = l.opacity;
      if (l.shape === 'frame') { ctx.strokeStyle = l.color; ctx.lineWidth = sw; ctx.strokeRect(left, top, w, h); }
      else { ctx.fillStyle = l.color; ctx.fillRect(left, top, w, h); }
      ctx.restore();
      // A thin line or frame is hard to grab: give it a few pixels of slack.
      const g = Math.max(6, H * 0.008);
      hits.push(l.shape === 'frame'
        ? { id: l.id, x: left - g, y: top - g, w: w + 2 * g, h: h + 2 * g, ring: g * 2 }
        : { id: l.id, x: left - g, y: top - g, w: w + 2 * g, h: h + 2 * g });
      continue;
    }
    let px = l.size * H;
    ctx.save();
    const measure = () => {
      ctx.font = spec(l, px);
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${l.spacing * px}px`;
      return lines.map((t) => ctx.measureText(t).width - (t ? l.spacing * px : 0));
    };
    const lines = (l.upper ? l.text.toUpperCase() : l.text).split('\n');
    let widths = measure();
    if (l.fit && Math.max(...widths) > l.fit * W) { px *= (l.fit * W) / Math.max(...widths); widths = measure(); }
    const bw = Math.max(1, ...widths), lh = px * l.lineHeight, bh = lh * lines.length;
    const cx = l.x * W, cy = l.y * H;
    const left = l.anchor === 'left' ? cx : l.anchor === 'right' ? cx - bw : cx - bw / 2, top = cy - bh / 2;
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
  const [picking, setPicking] = useState(false);
  const [dropping, setDropping] = useState(false);
  const pool = useImagePool(picking ? slug : undefined, NO_REMOTE);
  /** Imported pictures, decoded once: path → image. */
  const pics = useRef(new Map<string, HTMLImageElement>());
  const revokes = useRef<Array<() => void>>([]);
  const [picTick, setPicTick] = useState(0);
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
  const texts = doc.layers.filter(isText);
  // Canvas text needs the web font loaded first, or it draws in the fallback font.
  useEffect(() => {
    void Promise.all(texts.map((l) => document.fonts.load(spec(l, 40), l.text || 'A'))).then(() => setFontTick((t) => t + 1));
  }, [texts.map((l) => `${l.font}/${l.weight}/${l.italic}`).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  // The preset thumbnails use fonts no layer may use yet.
  useEffect(() => {
    void Promise.all(TEMPLATES.flatMap((t) => t.layers().filter((l): l is New<TextLayer> => !('kind' in l) || l.kind !== 'shape')).map((l) => document.fonts.load(spec(l as TextLayer, 40), l.text))).then(() => setFontTick((t) => t + 1));
  }, []);
  const loadPic = useCallback(async (src: string) => {
    if (pics.current.has(src)) return;
    const r = await loadImage({ path: src, url: '' });
    pics.current.set(src, r.img); revokes.current.push(r.revoke);
  }, []);
  const picSrcs = doc.layers.flatMap((l) => (l.kind === 'image' ? [l.src] : [])).join('\n');
  useEffect(() => {
    const missing = picSrcs.split('\n').filter((x) => x && !pics.current.has(x));
    if (!missing.length) return;
    void Promise.all(missing.map((x) => loadPic(x).catch((e) => setErr(`Non riesco ad aprire ${x.split(/[\\/]/).pop()}: ${errText(e)}`)))).then(() => setPicTick((t) => t + 1));
  }, [picSrcs, loadPic]);
  useEffect(() => () => revokes.current.forEach((r) => r()), []);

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
    hits.current = draw(ctx, c.width, c.height, doc, img, pics.current);
    const h = hits.current.find((x) => x.id === sel);
    ctx.save();
    if (h) { ctx.setLineDash([6 * dpr, 4 * dpr]); ctx.lineWidth = dpr; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeRect(h.x - 4 * dpr, h.y - 4 * dpr, h.w + 8 * dpr, h.h + 8 * dpr); }
    ctx.setLineDash([]); ctx.strokeStyle = 'rgba(255, 61, 112, .9)'; ctx.lineWidth = dpr;
    if (guides.v) { ctx.beginPath(); ctx.moveTo(c.width / 2, 0); ctx.lineTo(c.width / 2, c.height); ctx.stroke(); }
    if (guides.h) { ctx.beginPath(); ctx.moveTo(0, c.height / 2); ctx.lineTo(c.width, c.height / 2); ctx.stroke(); }
    ctx.restore();
  }, [doc, img, view, sel, fontTick, guides, picTick]);

  const patch = <L extends Layer>(id: string, p: Partial<L>) => setDoc((d) => ({ ...d, layers: d.layers.map((l) => (l.id === id ? ({ ...l, ...p } as Layer) : l)) }));
  const add = (preset: keyof typeof PRESETS) => {
    const l = { id: nid(), ...PRESETS[preset]() };
    setDoc((d) => ({ ...d, layers: [...d.layers, l] }));
    setSel(l.id);
    requestAnimationFrame(() => textBox.current?.select());
  };
  const addShape = (shape: ShapeLayer['shape']) => {
    const l: ShapeLayer = { id: nid(), ...S(shape === 'frame' ? { shape, w: 0.9, h: 0.92 } : shape === 'line' ? { shape, w: 0.2, h: 0 } : { shape, w: 0.5, h: 0.12, color: '#0b0b0b', opacity: 0.6 }) };
    setDoc((d) => ({ ...d, layers: [...d.layers, l] })); setSel(l.id);
  };
  const addPicture = async (path: string) => {
    try {
      await loadPic(path);
      const p = pics.current.get(path)!;
      // A logo-sized picture by default; a big photo lands as an inset a third of the width.
      const w = Math.min(0.34, Math.max(0.12, (p.naturalWidth / (img?.naturalWidth || p.naturalWidth)) * 0.6));
      const l: ImageLayer = { kind: 'image', id: nid(), src: path, name: path.split(/[\\/]/).pop() ?? 'immagine', x: 0.5, y: 0.5, w, opacity: 1, radius: 0, shadow: false };
      setDoc((d) => ({ ...d, layers: [...d.layers, l] })); setSel(l.id); setPicTick((t) => t + 1);
    } catch (e) { setErr(errText(e)); }
  };
  /** Pictures from outside the project are copied into it first: the graphic keeps working if the original moves. */
  const importBytes = async (name: string, bytes: Uint8Array) => addPicture(await desk.files.attachBytes(slug, name, bytes));
  const fromComputer = async () => {
    setPicking(false);
    const paths = ((await desk.files.pick()) as string[]).filter((x) => IMG.test(x));
    for (const x of paths) {
      try { const { bytes } = await desk.media.bytes({ path: x }); await importBytes(x.split(/[\\/]/).pop() ?? 'immagine.png', bytes); }
      catch (e) { setErr(errText(e)); }
    }
  };
  const onDrop = async (e: RDragEvent) => {
    e.preventDefault(); setDropping(false);
    for (const f of Array.from(e.dataTransfer.files).filter((x) => x.type.startsWith('image/') || IMG.test(x.name))) {
      try { await importBytes(f.name, new Uint8Array(await f.arrayBuffer())); } catch (err2) { setErr(errText(err2)); }
    }
  };
  const applyTemplate = (t: Template) => {
    setDoc((d) => ({ ...d, shade: t.shade, layers: [...d.layers.filter((l) => l.kind === 'image'), ...t.layers().map((l) => ({ ...l, id: nid() }) as Layer)] }));
    setSel(null);
  };
  const del = (id: string) => { setDoc((d) => ({ ...d, layers: d.layers.filter((l) => l.id !== id) })); setSel(null); };
  const dup = (id: string) => {
    const l = doc.layers.find((x) => x.id === id); if (!l) return;
    const c = { ...structuredClone(l), id: nid(), y: Math.min(0.95, l.y + 0.06) };
    setDoc((d) => ({ ...d, layers: [...d.layers, c] })); setSel(c.id);
  };
  /** Layers draw in order: later ones on top. */
  const reorder = (id: string, dir: 1 | -1) => setDoc((d) => {
    const i = d.layers.findIndex((l) => l.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= d.layers.length) return d;
    const layers = [...d.layers]; [layers[i], layers[j]] = [layers[j]!, layers[i]!];
    return { ...d, layers };
  });

  /** Drag a text to move it (snaps to the centre lines); drag the background to reframe the photo. */
  const down = (e: RPointerEvent<HTMLCanvasElement>) => {
    if (!img) return;
    const c = e.currentTarget; const r = c.getBoundingClientRect(); const dpr = c.width / r.width;
    const px = (e.clientX - r.left) * dpr, py = (e.clientY - r.top) * dpr;
    const inside = (h: Hit) => px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h;
    const hit = [...hits.current].reverse().find((h) => inside(h) && (!h.ring || px < h.x + h.ring || px > h.x + h.w - h.ring || py < h.y + h.ring || py > h.y + h.h - h.ring));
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
      if (picking) { if (e.key === 'Escape' && !typing) setPicking(false); return; }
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
      await Promise.all(doc.layers.filter(isText).map((l) => document.fonts.load(spec(l, 40), l.text || 'A')));
      await Promise.all(doc.layers.flatMap((l) => (l.kind === 'image' ? [loadPic(l.src)] : [])));
      const c = document.createElement('canvas'); c.width = size.W; c.height = size.H;
      draw(c.getContext('2d')!, size.W, size.H, doc, img, pics.current);
      const tag = doc.ratio === 'orig' ? '' : `-${doc.ratio.replace(':', 'x')}`;
      const p = await desk.files.save(slug, 'grafiche', `${stem(nameOf(m))}-grafica${tag}.jpg`, await canvasBytes(c, 'image/jpeg', 0.93));
      setSaved(p);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  }, [img, doc, size.W, size.H, slug, m, loadPic]);

  const share = async (p: string) => {
    try { const r = await desk.files.share({ path: p }); if (r !== 'menu') setNote(r === 'copied' ? 'Copiata negli appunti: incollala nell\'app che vuoi.' : 'Ecco il file nella cartella.'); }
    catch (e) { setErr(errText(e)); }
  };
  const copy = async (p: string) => { try { await desk.files.copy({ path: p }); setNote('Copiata negli appunti.'); } catch (e) { setErr(errText(e)); } };

  const cur = doc.layers.find((x) => x.id === sel);
  const l = cur && isText(cur) ? cur : undefined;
  const pic = cur?.kind === 'image' ? cur : undefined;
  const shp = cur?.kind === 'shape' ? cur : undefined;
  const order = cur && (
    <div className="ts-row">
      <button className="ghost" onClick={() => dup(cur.id)}>Duplica</button>
      <button className="ghost" onClick={() => reorder(cur.id, 1)} title="Porta sopra gli altri livelli">↑ Avanti</button>
      <button className="ghost" onClick={() => reorder(cur.id, -1)} title="Porta sotto">↓ Dietro</button>
      <button className="ghost" onClick={() => del(cur.id)}>Elimina</button>
    </div>
  );
  return (
    <div className="tool-screen" onClick={(e) => e.stopPropagation()}>
      <div className="ts-bar">
        <span className="ts-title">Testo e grafica</span>
        <span className="mono faint small">{nameOf(m)} · {size.W}×{size.H}</span>
        <span className="spacer" />
        <div className="seg">{RATIOS.map(([r, lab]) => <button key={r} className={doc.ratio === r ? 'on' : ''} onClick={() => setDoc((d) => ({ ...d, ratio: r, ox: 0, oy: 0 }))}>{lab}</button>)}</div>
        <button className="ghost" onClick={onClose}>Chiudi</button>
      </div>
      <div className="ts-body ts-body-3">
        <aside className="ts-tpl">
          <div className="eyebrow">Grafiche</div>
          <p className="faint small">Un clic applica l'impaginato: sostituisce testi e forme, le immagini importate restano.</p>
          {img && TEMPLATES.map((t) => <TemplateThumb key={t.name} t={t} img={img} doc={doc} size={size} tick={fontTick} onPick={() => applyTemplate(t)} />)}
        </aside>
        <div className={`ts-stage ts-center ${dropping ? 'ts-drop' : ''}`} ref={stage}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }}
          onDragLeave={() => setDropping(false)} onDrop={(e) => void onDrop(e)}>
          {dropping && <div className="ts-drop-hint">Rilascia per aggiungere l'immagine</div>}
          {picking && (
            <div className="ts-picker">
              <Picker pool={pool} exclude={m.path} title="Quale immagine aggiungo?" onPick={(x) => { setPicking(false); if (x.path) void addPicture(x.path); }} onCancel={() => setPicking(false)}
                extra={<button className="primary" onClick={() => void fromComputer()}>Dal computer…</button>} />
            </div>
          )}
          {!img && !err && <p className="faint small">Carico l'immagine…</p>}
          {err && !img && <p className="err small">{err}</p>}
          {img && view.w > 0 && <canvas ref={canvas} className="ts-graphic" style={{ width: view.w, height: view.h }} onPointerDown={down}
            onDoubleClick={() => { if (sel) textBox.current?.focus(); }} />}
        </div>
        <aside className="ts-side">
          <div className="eyebrow">Aggiungi</div>
          <div className="ts-presets">
            {Object.keys(PRESETS).map((p) => <button key={p} className="ghost" onClick={() => add(p as keyof typeof PRESETS)}>+ {p}</button>)}
            <button className="ghost" onClick={() => setPicking(true)} title="Un logo, un'altra foto, una texture: dal progetto o dal computer (o trascinala sulla foto)">+ Immagine</button>
            <button className="ghost" onClick={() => addShape('frame')}>+ Cornice</button>
            <button className="ghost" onClick={() => addShape('line')}>+ Linea</button>
            <button className="ghost" onClick={() => addShape('rect')}>+ Fascia</button>
          </div>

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
              {order}
            </div>
          ) : pic ? (
            <div className="ts-props">
              <span className="mono small faint" title={pic.src}>{pic.name}</span>
              <label className="ts-slider">Larghezza<input type="range" min={0.03} max={1.2} step={0.005} value={pic.w} onChange={(e) => patch<ImageLayer>(pic.id, { w: Number(e.target.value) })} /></label>
              <label className="ts-slider">Opacità<input type="range" min={0.05} max={1} step={0.01} value={pic.opacity} onChange={(e) => patch<ImageLayer>(pic.id, { opacity: Number(e.target.value) })} /></label>
              <label className="ts-slider">Angoli<input type="range" min={0} max={1} step={0.01} value={pic.radius} onChange={(e) => patch<ImageLayer>(pic.id, { radius: Number(e.target.value) })} /></label>
              <div className="ts-row">
                <div className="seg">
                  <button className={pic.shadow ? 'on' : ''} onClick={() => patch<ImageLayer>(pic.id, { shadow: !pic.shadow })} title="Ombra">◐ Ombra</button>
                  <button onClick={() => patch<ImageLayer>(pic.id, { x: 0.5, y: 0.5 })} title="Al centro">⊕ Centra</button>
                </div>
              </div>
              {order}
            </div>
          ) : shp ? (
            <div className="ts-props">
              <div className="ts-row ts-colors">
                {SWATCHES.map((c) => <button key={c} className={`sw ${shp.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => patch<ShapeLayer>(shp.id, { color: c })} title={c} />)}
                <input type="color" value={shp.color} onChange={(e) => patch<ShapeLayer>(shp.id, { color: e.target.value })} title="Altro colore" />
              </div>
              <label className="ts-slider">Larghezza<input type="range" min={0.02} max={1} step={0.005} value={shp.w} onChange={(e) => patch<ShapeLayer>(shp.id, { w: Number(e.target.value) })} /></label>
              {shp.shape !== 'line' && <label className="ts-slider">Altezza<input type="range" min={0.02} max={1} step={0.005} value={shp.h} onChange={(e) => patch<ShapeLayer>(shp.id, { h: Number(e.target.value) })} /></label>}
              {shp.shape !== 'rect' && <label className="ts-slider">Spessore<input type="range" min={0.0008} max={0.02} step={0.0002} value={shp.stroke} onChange={(e) => patch<ShapeLayer>(shp.id, { stroke: Number(e.target.value) })} /></label>}
              <label className="ts-slider">Opacità<input type="range" min={0.05} max={1} step={0.01} value={shp.opacity} onChange={(e) => patch<ShapeLayer>(shp.id, { opacity: Number(e.target.value) })} /></label>
              {order}
            </div>
          ) : (
            <div className="ts-props">
              <p className="faint small">{doc.layers.length ? 'Clicca un livello per modificarlo. Trascina la foto per inquadrarla.' : 'Scegli una grafica a sinistra, oppure aggiungi testi, immagini e forme. Si spostano trascinandoli (si agganciano al centro); la foto si inquadra trascinando lo sfondo. Puoi trascinare un file sulla foto.'}</p>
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

/** A preset drawn on the current photo and format, so the choice is made on the real picture. */
function TemplateThumb({ t, img, doc, size, tick, onPick }: { t: Template; img: HTMLImageElement; doc: Doc; size: { W: number; H: number }; tick: number; onPick: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const w = 150 * (devicePixelRatio || 1), h = Math.round((w * size.H) / size.W);
    c.width = w; c.height = h;
    const layers = t.layers().map((l, i) => ({ ...l, id: `p${i}` }) as Layer);
    draw(c.getContext('2d')!, w, h, { ...doc, shade: t.shade, layers }, img, new Map());
  }, [t, img, doc.ratio, doc.zoom, doc.ox, doc.oy, size.W, size.H, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <button className="ts-tpl-item" onClick={onPick} title={`Applica «${t.name}»`}>
      <canvas ref={ref} style={{ aspectRatio: `${size.W} / ${size.H}` }} />
      <span>{t.name}</span>
    </button>
  );
}

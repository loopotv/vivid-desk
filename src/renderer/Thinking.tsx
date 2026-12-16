import { useEffect, useRef, useState } from 'react';

/**
 * What the model is doing while a turn runs: a bundle of thin iridescent lines that drift and
 * braid with soft trails, the current activity and the seconds elapsed.
 */
export function Thinking({ label, since }: { label: string; since?: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = since ? Math.max(0, Math.round((now - since) / 1000)) : 0;
  const time = s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s} s`;
  return (
    <div className="thinking" role="status" aria-live="polite">
      <IrisLines />
      <span className="thinking-label">{label}</span>
      {since !== undefined && <span className="thinking-time mono">{time}</span>}
    </div>
  );
}

const W = 76, H = 38;
const LINES = 6;
// The brand iris runs from cyan (190°) through lilac and pink to peach (390° = 30°).
const iris = (u: number) => `hsl(${190 + 200 * (0.5 + 0.5 * Math.sin(u))}, 95%, 66%)`;

/**
 * Canvas 2D only, one small bitmap redrawn per frame. No CSS filters or blend layers: those made
 * the compositor allocate memory every frame in 0.7.0 (see styles.css, .thinking).
 */
function IrisLines() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.scale(dpr, dpr);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const lines = Array.from({ length: LINES }, (_, i) => ({ k: i / (LINES - 1), seed: i * 1.1 }));
    let raf = 0;
    const t0 = performance.now();

    const draw = (ms: number) => {
      const t = Math.max(0, ms - t0) / 1000;
      // Fade what is there instead of clearing it: the lines leave a short trail.
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = still ? 'rgba(0,0,0,1)' : 'rgba(0,0,0,.2)';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineWidth = 1;
      ctx.lineCap = 'round';
      ctx.globalAlpha = 0.5;
      lines.forEach((l, i) => {
        // The hue slides along the bundle and over time, so every line keeps changing colour.
        const c0 = iris(t * 0.9 + i * 0.7);
        const c1 = iris(t * 0.9 + i * 0.7 + 1.8);
        const grad = ctx.createLinearGradient(0, 0, W, 0);
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(0.3, c0);
        grad.addColorStop(0.75, c1);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.strokeStyle = grad;
        const a = t * 1.1 + l.seed;
        const spread = (l.k - 0.5) * 2; // -1..1: lines fan out above and below the axis
        ctx.beginPath();
        for (let x = 0; x <= W; x += 2) {
          const u = x / W;
          const env = Math.sin(u * Math.PI); // pinched at the ends, open in the middle
          const y = H / 2 + env * H * (
            0.2 * Math.sin(u * 4.6 + a)
            + 0.14 * spread * Math.cos(u * 2.1 - t * 0.7)
            + 0.08 * Math.sin(u * 9 - a * 1.6));
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      });
      ctx.globalAlpha = 1;
      if (!still) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} className="iris-lines" style={{ width: W, height: H }} aria-hidden="true" />;
}

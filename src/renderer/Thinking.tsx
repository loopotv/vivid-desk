import { useEffect, useState } from 'react';

/**
 * What the model is doing while a turn runs: a glass bead with iridescent light
 * turning inside it on three axes, the current activity and the seconds elapsed.
 */
export function Thinking({ label, since }: { label: string; since?: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = since ? Math.max(0, Math.round((now - since) / 1000)) : 0;
  const time = s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s} s`;
  return (
    <div className="thinking" role="status" aria-live="polite">
      <div className="orb" aria-hidden="true">
        <div className="orb-core"><i /><i /><i /></div>
        <div className="orb-glass" />
      </div>
      <span className="thinking-label">{label}</span>
      {since !== undefined && <span className="thinking-time mono">{time}</span>}
    </div>
  );
}

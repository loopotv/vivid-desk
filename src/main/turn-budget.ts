/**
 * Per-turn credit cap (06/12/2026). What a turn spent = VIVID balance at its start − balance now,
 * so model steps and generations count alike, on both engines. Past the cap the turn asks
 * before going on: yes grants another `cap` credits, no stops every later spending call
 * without asking again. Automatic mode does not answer this question.
 */

export const TURN_CAP_TOOL = 'turn_cap';

export type Ask = (tool: string, input: unknown, reason: string) => Promise<boolean>;

const fmt = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 2 });

export interface TurnBudget {
  /** true = go on; false = the user chose to stop at the cap (asked once per turn). */
  check(): Promise<boolean>;
  readonly stopped: boolean;
}

export function turnBudget(cap: number, ask: Ask, balance: () => Promise<number | null>): TurnBudget {
  const start = cap > 0 ? balance() : Promise.resolve(null);
  let limit = cap;
  let stopped = false;
  const run = async (): Promise<boolean> => {
    if (stopped) return false;
    const s = await start;
    if (s === null) return true; // no cap, or the balance could not be read: never block on that
    const now = await balance();
    if (now === null) return true;
    const spent = Math.round((s - now) * 100) / 100;
    if (spent < limit) return true;
    const ok = await ask(TURN_CAP_TOOL, { spesi: spent, tetto: limit }, `Questo turno ha già speso ${fmt(spent)} crediti (tetto ${fmt(limit)})`);
    if (ok) limit = spent + cap; else stopped = true;
    return ok;
  };
  // Parallel tool calls ask one at a time: the second sees the first one's answer.
  let chain: Promise<boolean> = Promise.resolve(true);
  return {
    check: () => (chain = chain.then(run, run)),
    get stopped() { return stopped; },
  };
}

/** The VIVID balance of the key, or null when it cannot be read. */
export async function vividBalance(apiUrl: string, key: string | undefined): Promise<number | null> {
  if (!key) return null;
  try {
    const r = await fetch(`${apiUrl}/api/me`, { headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(8000) });
    const j = (await r.json()) as { data?: { credits?: unknown } };
    return typeof j.data?.credits === 'number' ? j.data.credits : null;
  } catch {
    return null;
  }
}

export const CAP_STOP = 'Mi sono fermato al tetto di crediti del turno. Scrivi "continua" per riprendere da qui.';
export const CAP_DENIED = "Tetto di crediti del turno raggiunto e l'utente ha scelto di fermarsi: niente altre chiamate che spendono in questo turno.";

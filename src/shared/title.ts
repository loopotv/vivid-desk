/** "Ho una foto del prodotto: fammi 3 scatti…" → "Ho una foto del prodotto". */
export function titleFrom(text: string): string {
  const first = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?:;])\s/)[0].replace(/[.!?:;,]+$/, '');
  if (first.length <= 44) return first.charAt(0).toUpperCase() + first.slice(1);
  const cut = first.slice(0, 44);
  const at = cut.lastIndexOf(' ');
  const t = (at > 20 ? cut.slice(0, at) : cut).replace(/[\s,;:–-]+$/, '');
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}…`;
}

/** The name new projects used to get before they had a first message ("Progetto 04 dic", "Progetto 04 dic 2"). */
export const isDefaultName = (name: string) => /^Progetto \d{1,2} \S+( \d+)?$/.test(name.trim());

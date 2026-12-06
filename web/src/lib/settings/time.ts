// The edition's time as typed into one text field (app-6, A1). People type 0930, 9:30 or
// 09:30; each is the same whole time. Anything else, a part left out or out of range, is no
// time: nothing is sent and the saved time comes back, said beside the field (N4).

/** `text` as HH:MM when it is one whole valid time of day, else null. */
export function readTime(text: string): string | null {
  const t = text.trim();
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(t) ?? /^(\d{1,2})(\d{2})$/.exec(t);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** What leaving the field (Enter or blur) does: send a new whole time once, or put the saved one back. */
export function settleTime(text: string, saved: string): { send: string | null; restore: boolean } {
  const t = readTime(text);
  if (!t) return { send: null, restore: true };
  return { send: t === saved ? null : t, restore: false };
}

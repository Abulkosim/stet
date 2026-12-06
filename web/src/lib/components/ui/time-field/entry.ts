// What the time field does when it is left (N4): a whole time the reader typed is sent; a
// field left with a part cleared sends nothing, and the last saved time comes back, said.
export type Entry = { kind: 'none' } | { kind: 'time'; hhmm: string } | { kind: 'incomplete' };

export function settle(entry: Entry, saved: string): { send: string | null; restore: boolean } {
	if (entry.kind === 'incomplete') return { send: null, restore: true };
	if (entry.kind === 'time' && entry.hhmm !== saved) return { send: entry.hhmm, restore: false };
	return { send: null, restore: false };
}

// Links kept on this device to send later (review 4, F11): shared with no connection, or
// before the device had the key. Kept in localStorage, sent once there is a connection and
// the key, then dropped. A link the server refuses for itself (not a public address) is
// dropped and said; one refused for the moment (no key, no answer) stays.

import { isPublicHttpUrl } from '../../../shared/settings.ts';

const KEY = 'stet:outbox';
const MAX = 50;

export interface Kept {
	url: string;
	at: string;
}
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type Tried = { status: 'sent' } | { status: 'later' } | { status: 'refused'; why: string };

export class Outbox {
	#s: Store;
	constructor(s: Store) {
		this.#s = s;
	}
	list(): Kept[] {
		try {
			const v = JSON.parse(this.#s.getItem(KEY) ?? '[]');
			if (!Array.isArray(v)) return [];
			return v.filter((k): k is Kept => !!k && typeof k.url === 'string' && typeof k.at === 'string' && isPublicHttpUrl(k.url) && !Number.isNaN(Date.parse(k.at))).slice(-MAX);
		} catch {
			return [];
		}
	}
	#write(l: Kept[]) {
		try {
			if (l.length) this.#s.setItem(KEY, JSON.stringify(l.slice(-MAX)));
			else this.#s.removeItem(KEY);
		} catch {
			/* storage full or off: nothing more to do here */
		}
	}
	keep(url: string, at = new Date()) {
		const l = this.list();
		if (l.some((k) => k.url === url)) return;
		this.#write([...l, { url, at: at.toISOString() }]);
	}
	drop(url: string) {
		this.#write(this.list().filter((k) => k.url !== url));
	}
	async flush(send: (url: string) => Promise<Tried>): Promise<{ sent: number; refused: { url: string; why: string }[] }> {
		let sent = 0;
		const refused: { url: string; why: string }[] = [];
		for (const k of this.list()) {
			const r = await send(k.url);
			if (r.status === 'later') break;
			this.drop(k.url);
			if (r.status === 'sent') sent++;
			else refused.push({ url: k.url, why: r.why });
		}
		return { sent, refused };
	}
}

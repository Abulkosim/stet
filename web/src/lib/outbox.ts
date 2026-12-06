// Links kept on this device to send later (review 4, F11): shared with no connection, or
// before the device had the key. Kept in localStorage and sent once there is a connection
// and the key. What Codex app-5 asked of it (D):
// - keep() says truly whether the link was kept: kept, full (nothing is dropped to make
//   room) or failed (storage refused it, or did not keep it when read back);
// - a link leaves only on the inbox's own acknowledgement (send.ts ackOf);
// - each link is bound to the Stet it was kept for (the installation id the server hands
//   out). One kept for another Stet at this address, or before this one was known, is sent
//   only once the reader says so (bind()).

import { isPublicHttpUrl } from '../../../shared/settings.ts';

const KEY = 'stet:outbox';
export const OUTBOX_MAX = 50;
const INSTALL = /^[a-z0-9]{16}$/;

export interface Kept {
	url: string;
	at: string;
	/** the Stet it was kept for; null when none was known */
	installation: string | null;
}
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type Tried = { status: 'sent' } | { status: 'later' } | { status: 'refused'; why: string };
export type KeepResult = 'kept' | 'full' | 'failed';
/** What became of one entry in a flush: sent or refused, and whether it truly left the device. */
export interface Done {
	url: string;
	installation: string | null;
	outcome: 'sent' | 'refused';
	/** false when storage would not let it go: it is still kept, and nothing says it went */
	removed: boolean;
	why?: string;
}

const same = (k: Kept, url: string, installation: string | null) => k.url === url && k.installation === installation;

export class Outbox {
	#s: Store;
	constructor(s: Store) {
		this.#s = s;
	}
	list(): Kept[] {
		try {
			const v = JSON.parse(this.#s.getItem(KEY) ?? '[]');
			if (!Array.isArray(v)) return [];
			return v
				.filter((k) => !!k && typeof k.url === 'string' && typeof k.at === 'string' && isPublicHttpUrl(k.url) && !Number.isNaN(Date.parse(k.at)))
				.map((k): Kept => ({ url: k.url, at: k.at, installation: typeof k.installation === 'string' && INSTALL.test(k.installation) ? k.installation : null }))
				.slice(0, OUTBOX_MAX);
		} catch {
			return [];
		}
	}
	/** Writes the list and reads it back: true only when it is there. */
	#write(l: Kept[]): boolean {
		try {
			if (l.length) this.#s.setItem(KEY, JSON.stringify(l));
			else this.#s.removeItem(KEY);
		} catch {
			return false;
		}
		const back = this.list();
		return back.length === l.length && back.every((k, i) => k.url === l[i].url && k.installation === l[i].installation);
	}
	/** Keeps a link for one Stet; the same address for another Stet is another entry (P2 5). */
	keep(url: string, installation: string | null, at = new Date()): KeepResult {
		const l = this.list();
		if (l.some((k) => same(k, url, installation))) return 'kept';
		if (l.length >= OUTBOX_MAX) return 'full';
		return this.#write([...l, { url, at: at.toISOString(), installation }]) ? 'kept' : 'failed';
	}
	/** Lets one entry go: true only when it was there and storage no longer holds it (P2 6). */
	drop(url: string, installation: string | null): boolean {
		const l = this.list();
		if (!l.some((k) => same(k, url, installation))) return false;
		return this.#write(l.filter((k) => !same(k, url, installation)));
	}
	/** The reader says: send this one to this Stet. True only when storage now says so. */
	bind(url: string, from: string | null, installation: string): boolean {
		const l = this.list();
		if (from === installation || !l.some((k) => same(k, url, from))) return false;
		// kept for this Stet already: the two are one
		const next = l.some((k) => same(k, url, installation)) ? l.filter((k) => !same(k, url, from)) : l.map((k) => (same(k, url, from) ? { ...k, installation } : k));
		return this.#write(next);
	}
	/** Sends the links kept for this Stet, in order, until one must wait; the others are left to ask about. */
	async flush(installation: string | null, send: (k: Kept) => Promise<Tried>): Promise<{ sent: number; refused: { url: string; why: string }[]; ask: Kept[]; done: Done[] }> {
		let sent = 0;
		const refused: { url: string; why: string }[] = [];
		const done: Done[] = [];
		const all = this.list();
		const ask = all.filter((k) => !installation || k.installation !== installation);
		if (installation)
			for (const k of all.filter((k) => k.installation === installation)) {
				const r = await send(k);
				if (r.status === 'later') break;
				const removed = this.drop(k.url, k.installation);
				done.push({ url: k.url, installation: k.installation, outcome: r.status, removed, ...(r.status === 'refused' ? { why: r.why } : {}) });
				if (r.status === 'sent') sent++;
				else refused.push({ url: k.url, why: r.why });
			}
		return { sent, refused, ask, done };
	}
}

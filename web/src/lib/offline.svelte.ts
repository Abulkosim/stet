// Whether the page on screen is a copy kept on this device (review 4, finding 15).
//
// `offline.snapshot` is true while the current page's data came from the service worker's
// cache: a full load it served offline (<html data-offline>), or an in-app visit it
// answered from the device. It stays true after the connection comes back, until a fresh
// load of the page succeeds (the layout asks for one on reconnecting), so a page that
// changes things (Settings) stays a dated, read-only snapshot until then. `offline.at` is
// when the copy was kept, when the worker said. The kept copy is fetched without the
// session, so its `owner` is not this device's: while `snapshot` is true, do not read it.

let snapshot = $state(false);
let at = $state<string | null>(null);

export const offline = {
	get snapshot() {
		return snapshot;
	},
	get at() {
		return at;
	},
};

/** The worker said where the data came from (its 'kept' message), or the page loaded marked. */
export function markKept(kept: boolean, when: string | null = null): void {
	snapshot = kept;
	at = kept ? when : null;
	document.documentElement.toggleAttribute('data-offline', kept);
}

/** On start: a full load the worker served from the device carries <html data-offline>. */
export function readStart(): void {
	if (document.documentElement.hasAttribute('data-offline')) snapshot = true;
}

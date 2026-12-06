// Which routes' data on screen came from the device (the service worker's 'kept' word), per
// route: a fresh copy of one page's data says nothing about another's (Codex app-5, E).
export class KeptRoutes {
	#m = new Map<string, { kept: boolean; at: string | null }>();
	mark(route: string, kept: boolean, at: string | null): void {
		this.#m.set(route, { kept, at: kept ? at : null });
	}
	kept(route: string): boolean {
		return this.#m.get(route)?.kept ?? false;
	}
	at(route: string): string | null {
		return this.#m.get(route)?.at ?? null;
	}
}

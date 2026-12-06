// What a refused or failed write says: the true cause, in plain words (review 4, F1, F15).
// The server's answer carries a sentence for each cause; it is said as it is. What the
// server cannot say (no answer, no connection, a failure with no sentence) is said here.

export type Answer = { error?: string; message?: string } | null;

/** A write the server answered and refused. `did` is what did not happen: "Not sent". */
export function refusal(did: string, status: number, body: Answer, origin: string): string {
	if (body?.error === 'cross-origin')
		return `${did}. Stet takes changes only from its own address, and this page was opened at ${origin}. If that is Stet's address, the server's STET_ORIGIN names another; open Stet at that address, or change it.`;
	if (body?.message) return `${did}. ${body.message}`;
	if (status === 502 || status === 503 || status === 504) return `${did}: Stet did not answer (error ${status}). Try again.`;
	if (status >= 500) return `${did}: Stet failed on its side (error ${status}). Try again; if it keeps failing, its log says why.`;
	return `${did}: Stet refused it (error ${status}).`;
}

/** A write that got no answer at all. */
export function failure(did: string, online: boolean): string {
	return online ? `${did}: Stet did not answer. Try again.` : `${did}: no connection.`;
}

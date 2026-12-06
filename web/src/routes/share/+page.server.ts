import { shareLoad } from '$lib/server/handlers/share.ts';
import type { PageServerLoad } from './$types';

// /share shows what another app sent and never sends it on opening ($lib/server/handlers/share.ts).
export const load: PageServerLoad = (event) => shareLoad(event);

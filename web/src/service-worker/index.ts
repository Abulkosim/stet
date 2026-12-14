// Offline, kept per build: see #lib/sw/worker.ts for what is kept and when.
import { version } from '$app/env';
import { assets, immutable, prerendered } from '$app/manifest';
import { self } from '$app/service-worker';
import { startWorker, type WorkerScope } from '#lib/sw/worker.ts';

// The manifest gives paths from the app's base, which is the site's root here.
const rooted = (list: readonly { path: string }[]) => list.map((f) => (f.path.startsWith('/') ? f.path : `/${f.path}`));

startWorker(self as unknown as WorkerScope, {
	build: rooted(immutable),
	// the font licences are served beside the fonts but not kept for offline reading
	files: rooted(assets).filter((f) => !/\.DS_Store|\.txt$/.test(f)),
	prerendered: rooted(prerendered),
	version,
});

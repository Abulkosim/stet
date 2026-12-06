/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

// Offline, kept per build: see $lib/sw/worker.ts for what is kept and when.
import { build, files, prerendered, version } from '$service-worker';
import { startWorker, type WorkerScope } from '$lib/sw/worker.ts';

startWorker(self as unknown as WorkerScope, { build, files, prerendered, version });

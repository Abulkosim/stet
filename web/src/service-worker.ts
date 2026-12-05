/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

// Offline is a promise: after one visit, Today loads with no network.
// - The shell (scripts, styles, fonts, icons, the prerendered Saved and Offline pages)
//   is precached per build and served from the cache.
// - Today is network first. Every copy that holds an edition is kept, with the time it
//   was fetched in the page itself. With no network, the kept copy is served, marked
//   so the page says it is offline.
// - With no network and no kept copy, the Offline page is served.

import { build, files, prerendered, version } from '$service-worker';

const sw = self as unknown as ServiceWorkerGlobalScope;
const SHELL = `stet-shell-${version}`;
const PAGES = 'stet-pages-1';
const TODAY = '/';
const NETWORK_WAIT = 4000;

const shell = [...build, ...files.filter((f) => !f.endsWith('.DS_Store')), ...prerendered];
const shellSet = new Set(shell);

/** Keeps a Today response if it carries an edition (not the "no edition" or "invalid" page). */
async function keep(res: Response): Promise<void> {
  const state = res.headers.get('x-stet-state');
  if (!res.ok || (state !== 'ok' && state !== 'stale')) return;
  const cache = await caches.open(PAGES);
  await cache.put(TODAY, res);
}

async function refreshToday(): Promise<void> {
  try {
    await keep(await fetch(TODAY, { cache: 'no-store' }));
  } catch {
    /* offline at install: the page will be kept on the next visit */
  }
}

sw.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await cache.addAll(shell);
      await refreshToday();
      await sw.skipWaiting();
    })(),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith('stet-shell-') && key !== SHELL) await caches.delete(key);
      }
      // a kept page from an older build points at scripts that are gone now: fetch it again
      await refreshToday();
      await sw.clients.claim();
    })(),
  );
});

/** The kept Today page, marked offline: <html data-offline> shows the notice the server wrote into it. */
async function keptToday(): Promise<Response | null> {
  const cache = await caches.open(PAGES);
  const res = await cache.match(TODAY);
  if (!res) return null;
  const html = (await res.text()).replace('<html lang="en"', '<html lang="en" data-offline');
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  return new Response(html, { status: 200, headers });
}

async function offlinePage(): Promise<Response> {
  const res = await caches.match('/offline', { cacheName: SHELL });
  return res ?? new Response('No connection.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

async function today(request: Request): Promise<Response> {
  const timeout = new Promise<null>((ok) => setTimeout(() => ok(null), NETWORK_WAIT));
  const network = fetch(request).then(
    (res) => {
      keep(res.clone()).catch(() => {});
      return res;
    },
    () => null,
  );
  const res = await Promise.race([network, timeout]);
  if (res) return res;
  return (await keptToday()) ?? (await network) ?? (await offlinePage());
}

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) return;

  if (request.mode === 'navigate' && url.pathname === TODAY) {
    event.respondWith(today(request));
    return;
  }
  if (shellSet.has(url.pathname)) {
    event.respondWith(
      caches.match(url.pathname, { cacheName: SHELL }).then((hit) => hit ?? fetch(request)),
    );
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.match(url.pathname, { cacheName: SHELL })) ?? offlinePage()));
  }
});

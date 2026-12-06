/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

// Offline is a promise: after one visit, Today loads with no network, whichever way the
// reader comes to it; so do The rest of the same edition and the last Settings seen.
// - The shell (scripts, styles, fonts, icons, the prerendered Saved and Offline pages)
//   is precached per build and served from the cache.
// - Today, The rest and Settings are each network first, as a page (a full load) and as the data the app's router asks
//   for (an in-app visit, /__data.json). Every copy of either that holds an edition is
//   kept, with the time it was fetched in the data itself. The rest is fetched again with
//   Today whenever Today brings a new edition, so the two always match. Settings is kept
//   as last seen and shown read-only offline. With no network, the kept copy
//   is served: the page marked so it says it is offline, the data with a word to the page
//   that it came from the device (the layout shows the same notice).
// - With no network and no kept copy: the Offline page for a full load; for an in-app
//   visit, the error page says the device has no copy yet.

import { build, files, prerendered, version } from '$service-worker';

const sw = self as unknown as ServiceWorkerGlobalScope;
const SHELL = `stet-shell-${version}`;
const PAGES = 'stet-pages-1';
const TODAY = '/';
const DATA = '/__data.json';
const REST = '/rest';
const REST_DATA = '/rest/__data.json';
const SETTINGS = '/settings';
const SETTINGS_DATA = '/settings/__data.json';

/** The pages kept on the device, and the data the app's router asks for on an in-app visit to each. */
const KEPT: Record<string, string> = { [TODAY]: DATA, [REST]: REST_DATA, [SETTINGS]: SETTINGS_DATA };
const KEPT_DATA: Record<string, string> = { [DATA]: TODAY, [REST_DATA]: REST, [SETTINGS_DATA]: SETTINGS };
const NETWORK_WAIT = 4000;

const shell = [...build, ...files.filter((f) => !f.endsWith('.DS_Store')), ...prerendered];
const shellSet = new Set(shell);

/**
 * Keeps a response (page or data): Today's and The rest's if it carries an edition, not
 * the "no edition" or "invalid" state; Settings' if it came whole.
 */
async function keep(key: string, res: Response): Promise<void> {
  const state = res.headers.get('x-stet-state');
  const page = KEPT_DATA[key] ?? key;
  if (!res.ok || (page !== SETTINGS && state !== 'ok' && state !== 'stale')) return;
  const cache = await caches.open(PAGES);
  await cache.put(key, res);
}

/** The edition a kept copy holds, as the server named it. */
async function keptEdition(key: string): Promise<string | null> {
  const res = await (await caches.open(PAGES)).match(key);
  return res?.headers.get('x-stet-edition') ?? null;
}

async function refresh(key: string): Promise<void> {
  try {
    await keep(key, await fetch(key, { cache: 'no-store' }));
  } catch {
    /* offline: the copy is kept on the next visit */
  }
}

/** Both copies of Today and of The rest, so a full load and an in-app visit each have one. */
async function refreshToday(): Promise<void> {
  await Promise.all([refresh(TODAY), refresh(DATA), refresh(REST), refresh(REST_DATA)]);
}

/** Settings again, if it was kept: a kept page from an older build points at scripts that are gone. */
async function refreshSettings(): Promise<void> {
  const cache = await caches.open(PAGES);
  if (await cache.match(SETTINGS)) await refresh(SETTINGS);
  if (await cache.match(SETTINGS_DATA)) await refresh(SETTINGS_DATA);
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
      await refreshSettings();
      await sw.clients.claim();
    })(),
  );
});

/** A kept page, marked offline: <html data-offline> shows the notice the server wrote into it. */
async function keptPage(path: string): Promise<Response | null> {
  const cache = await caches.open(PAGES);
  const res = await cache.match(path);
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

/**
 * Offline, a page that is not on the device. With Today kept, the offline page is marked
 * (<html data-elsewhere>) so it says only that this page is not available offline and
 * leads to Today; with nothing kept, it says there is no edition yet.
 */
async function notKept(): Promise<Response> {
  const page = await offlinePage();
  if (!(await (await caches.open(PAGES)).match(TODAY)) || !page.ok) return page;
  const html = (await page.text()).replace('<html lang="en"', '<html lang="en" data-elsewhere');
  const headers = new Headers(page.headers);
  headers.delete('content-length');
  return new Response(html, { status: 200, headers });
}

/** The network's answer, or null when it fails or takes longer than NETWORK_WAIT. */
function network(request: Request): { soon: Promise<Response | null>; late: Promise<Response | null> } {
  const late = fetch(request).then(
    (res) => res,
    () => null,
  );
  const timeout = new Promise<null>((ok) => setTimeout(() => ok(null), NETWORK_WAIT));
  return { soon: Promise.race([late, timeout]), late };
}

/** A new edition seen: keep the other copies of it too, for the next visit offline. */
async function follow(res: Response, data: string): Promise<void> {
  const named = res.headers.get('x-stet-edition');
  if (!named) return;
  const stale = await Promise.all([DATA, REST_DATA].map(async (k) => k !== data && named !== (await keptEdition(k))));
  if (stale.some(Boolean)) await refreshToday();
}

async function keptNavigate(event: FetchEvent, path: string): Promise<Response> {
  const { soon, late } = network(event.request);
  const res = await soon;
  if (res) {
    event.waitUntil(
      (async () => {
        await keep(path, res.clone());
        // Settings: its other copy too, so the next visit offline finds one either way
        if (path === SETTINGS) await refresh(SETTINGS_DATA);
        else await follow(res, KEPT[path]);
      })().catch(() => {}),
    );
    return res;
  }
  return (await keptPage(path)) ?? (await late) ?? (path === TODAY ? await offlinePage() : await notKept());
}

/** Tells the page whether the data it asked for came from the device. */
async function tell(clientId: string, kept: boolean): Promise<void> {
  const client = clientId ? await sw.clients.get(clientId) : null;
  client?.postMessage({ stet: 'kept', kept });
}

async function keptData(event: FetchEvent, key: string): Promise<Response> {
  const { soon, late } = network(event.request);
  const res = await soon;
  if (res) {
    event.waitUntil(
      (async () => {
        await keep(key, res.clone());
        if (key === SETTINGS_DATA) await refresh(SETTINGS);
        else await follow(res, key);
      })().catch(() => {}),
    );
    if (res.ok) event.waitUntil(tell(event.clientId, false));
    return res;
  }
  const kept = await (await caches.open(PAGES)).match(key);
  if (kept) {
    event.waitUntil(tell(event.clientId, true));
    return kept;
  }
  return (await late) ?? Response.error();
}

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) return;

  if (request.mode === 'navigate' && KEPT[url.pathname]) {
    event.respondWith(keptNavigate(event, url.pathname));
    return;
  }
  if (KEPT_DATA[url.pathname]) {
    event.respondWith(keptData(event, url.pathname));
    return;
  }
  if (shellSet.has(url.pathname)) {
    event.respondWith(
      caches.match(url.pathname, { cacheName: SHELL }).then((hit) => hit ?? fetch(request)),
    );
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.match(url.pathname, { cacheName: SHELL })) ?? notKept()));
  }
});

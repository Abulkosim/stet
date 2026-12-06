import adapter from '@sveltejs/adapter-node';

/** @type {import('@sveltejs/kit').Config} */
export default {
  compilerOptions: { runes: true },
  kit: {
    adapter: adapter({ precompress: true }),
    alias: { $shared: '../shared' },
    // The whole stylesheet goes into the page, so the first paint needs one request.
    inlineStyleThreshold: 64 * 1024,
    serviceWorker: { register: true },
    prerender: { entries: ['/saved', '/offline'] },
    version: { pollInterval: 0 },
  },
};

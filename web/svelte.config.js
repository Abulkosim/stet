import adapter from '@sveltejs/adapter-node';

/** @type {import('@sveltejs/kit').Config} */
export default {
  compilerOptions: { runes: true },
  kit: {
    adapter: adapter({ precompress: true }),
    alias: { $shared: '../shared' },
    // The whole stylesheet goes into the page, so the first paint needs one request.
    inlineStyleThreshold: 64 * 1024,
    // the font licences are served beside the fonts but not kept for offline reading
    serviceWorker: { register: true, files: (f) => !/\.DS_Store|\.txt$/.test(f) },
    prerender: { entries: ['/saved', '/offline'] },
    version: { pollInterval: 0 },
  },
};

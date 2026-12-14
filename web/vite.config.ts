import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The marks engine (src/lib/marks/boot.ts) as one minified classic script, imported as a
// string by hooks.server.ts and written into every page after its content, so the
// editor's marks are drawn before the first paint. Bundled with the rolldown that Vite
// itself runs on; no extra dependency.
function stetBoot(): Plugin {
  const id = 'virtual:stet-boot';
  const entry = fileURLToPath(new URL('./src/lib/marks/boot.ts', import.meta.url));
  return {
    name: 'stet-boot',
    resolveId: (s) => (s === id ? '\0' + id : null),
    async load(s) {
      if (s !== '\0' + id) return null;
      const require = createRequire(import.meta.resolve('vite'));
      const { rolldown } = (await import(pathToFileURL(require.resolve('rolldown')).href)) as typeof import('rolldown');
      const bundle = await rolldown({ input: entry, platform: 'browser', logLevel: 'silent' });
      const { output } = await bundle.generate({ format: 'iife', minify: true });
      await bundle.close();
      for (const f of ['boot.ts', 'dom.ts', 'geometry.ts']) this.addWatchFile(fileURLToPath(new URL(`./src/lib/marks/${f}`, import.meta.url)));
      return `export default ${JSON.stringify(output[0].code.trim())};`;
    },
  };
}

export default defineConfig({
  // Tailwind only compiles sheets that import it: src/lib/styles/ui.css (see there)
  plugins: [
    stetBoot(),
    tailwindcss(),
    sveltekit({
      compilerOptions: { runes: true },
      adapter: adapter({ precompress: true }),
      // The whole stylesheet goes into the page, so the first paint needs one request.
      inlineStyleThreshold: 64 * 1024,
      serviceWorker: { register: true },
      prerender: { entries: ['/saved', '/offline'] },
      version: { pollInterval: 0 },
    }),
  ],
  // the contract the pipeline and the app share lives outside this package
  resolve: { alias: { $shared: fileURLToPath(new URL('../shared', import.meta.url)) } },
  server: { fs: { allow: ['..'] } },
  build: { target: 'es2022', reportCompressedSize: false },
});

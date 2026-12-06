// Entry of the inline marks script (built by the `stet-boot` plugin in vite.config.ts and
// written into every page by hooks.server.ts, after the content): draws every mark on
// the page before the first paint.
import { install } from './dom.ts';

try {
  install();
} catch (e) {
  // no drawn marks: let the printed ones show (see app.css)
  document.documentElement.removeAttribute('data-js');
  throw e;
}

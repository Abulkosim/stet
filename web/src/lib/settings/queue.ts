// Settings are saved as each change is made. A change made while another is on its way
// waits here as a change to a field (a function of the settings), never as a whole copy
// taken earlier: each is applied to the settings the server last acknowledged, and sent
// with that revision. When the server says another device changed the file first, the
// queue stops: the page takes the server's settings, says what changed there, and keeps
// the reader's waiting changes so they can be made again on top (review 4, finding 5).
// Those set-aside changes stay until the reader makes them again or dismisses them, through
// new page data and new edits (C). A reset starts a new generation: an answer to a request
// sent before it changes nothing after it.
// No DOM here; the page and the tests share it.

import type { Settings } from '../../../../shared/settings.ts';
import { settingsDiff, type Change } from './model.ts';

export interface Edit {
  /** the field it changes, where its receipt or error is said */
  field: string;
  apply: (s: Settings) => Change;
  /** the receipt, from the settings it made */
  said: (next: Settings) => string;
  /** it takes a change back: its receipt offers no Undo of its own */
  isUndo?: boolean;
}

export interface Acked {
  settings: Settings;
  revision: string;
}

export type PutResult =
  | ({ ok: true } & Acked)
  | { ok: false; conflict: Acked }
  | { ok: false; conflict?: undefined; text: string; fields?: Record<string, string>; gone?: boolean };

export interface Events {
  /** saved; `before` is what the server had, so the change can be taken back */
  ack: (e: Edit, before: Settings, now: Settings) => void;
  /** not saved; `field` is always the edit's own field, where the page shows it */
  error: (e: Edit, text: string, field: string) => void;
  /** another device changed the settings first: what it changed, and the edits that were waiting */
  conflict: (diff: string[], waiting: Edit[]) => void;
}

const same = (a: Settings, b: Settings) => JSON.stringify(a) === JSON.stringify(b);

export class SettingsQueue {
  #acked: Acked;
  #waiting: Edit[] = [];
  #setAside: Edit[] = [];
  #gen = 0;
  #running: Promise<void> | null = null;
  #put: (next: Settings, base: string) => Promise<PutResult>;
  #on: Events;
  /** bumped on every change, for a page that watches it */
  version = 0;
  #watch: (() => void) | null = null;

  constructor(acked: Acked, put: (next: Settings, base: string) => Promise<PutResult>, on: Events) {
    this.#acked = { settings: structuredClone(acked.settings), revision: acked.revision };
    this.#put = put;
    this.#on = on;
  }

  onchange(f: () => void) {
    this.#watch = f;
  }
  #changed() {
    this.version++;
    this.#watch?.();
  }

  get acked(): Acked {
    return this.#acked;
  }
  get busy(): boolean {
    return this.#waiting.length > 0;
  }

  /** What the page shows: the acknowledged settings with every waiting edit applied. */
  get view(): Settings {
    let s = this.#acked.settings;
    for (const e of this.#waiting) {
      const c = e.apply(s);
      if (c.error === undefined) s = c.settings;
    }
    return s;
  }

  /** The edits a conflict set aside, until made again or dismissed. */
  get setAside(): Edit[] {
    return this.#setAside;
  }

  /** Starts again from new page data (a reload, the key entered); what a conflict set aside stays. */
  reset(acked: Acked) {
    this.#gen++;
    this.#acked = { settings: structuredClone(acked.settings), revision: acked.revision };
    this.#waiting = [];
    this.#running = null;
    this.#changed();
  }

  #start() {
    if (this.#running) return;
    const run: Promise<void> = this.#run(this.#gen).finally(() => {
      if (this.#running === run) this.#running = null;
    });
    this.#running = run;
  }

  /** Makes a change: refused at once (with why) when it does not fit what the page shows; else queued. */
  push(e: Edit): Change {
    const c = e.apply(this.view);
    if (c.error !== undefined) return c;
    if (same(c.settings, this.view)) return c;
    this.#waiting.push(e);
    this.#changed();
    this.#start();
    return c;
  }

  /** The edits a conflict set aside, made again on top of what the server has now. */
  reapply() {
    const edits = this.#setAside;
    this.#setAside = [];
    this.#changed();
    for (const e of edits) {
      const c = this.push(e);
      if (c.error !== undefined) this.#on.error(e, c.error, e.field);
    }
  }

  /** The reader leaves the set-aside edits unmade. */
  dismiss() {
    this.#setAside = [];
    this.#changed();
  }

  /** Resolves when nothing is waiting. */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  async #run(gen: number) {
    while (this.#waiting.length && gen === this.#gen) {
      const e = this.#waiting[0];
      const before = this.#acked.settings;
      const c = e.apply(before);
      if (c.error !== undefined) {
        this.#waiting.shift();
        this.#on.error(e, c.error, e.field);
        this.#changed();
        continue;
      }
      if (same(c.settings, before)) {
        this.#waiting.shift();
        this.#changed();
        continue;
      }
      const r = await this.#put(c.settings, this.#acked.revision);
      // reset while this was on its way: its answer belongs to the page data before
      if (gen !== this.#gen) return;
      if (r.ok) {
        this.#acked = { settings: r.settings, revision: r.revision };
        this.#waiting.shift();
        this.#on.ack(e, before, r.settings);
        this.#changed();
      } else if (r.conflict) {
        this.#acked = { settings: r.conflict.settings, revision: r.conflict.revision };
        const waiting = this.#waiting.splice(0);
        this.#setAside = [...this.#setAside, ...waiting];
        this.#on.conflict(settingsDiff(before, r.conflict.settings), this.#setAside);
        this.#changed();
        return;
      } else {
        this.#waiting.shift();
        const said = r.fields ? Object.values(r.fields)[0] : undefined;
        this.#on.error(e, said ?? r.text, e.field);
        this.#changed();
        if (r.gone) {
          // no key or no connection: what waits would fail the same way
          for (const w of this.#waiting.splice(0)) this.#on.error(w, r.text, w.field);
          this.#changed();
          return;
        }
      }
    }
  }
}

// One writer per data folder (Codex app-5, P1 7; the coordinator's B3). Every write here
// is read, checked and replaced by one process (files.ts serial() orders them inside it);
// a second web process on the same folder would check against what the first is about to
// replace. So the first process to write holds an exclusive SQLite transaction on
// data/reader/writer.lock.db for as long as it lives. The kernel holds that lock for the
// process and drops it when the process ends, however it ends: there is no lock file to
// half-write, no stale lock to guess about, and no takeover two starters could both make.
// Another process finds it busy and serves read-only, and says so. (The pipeline holds its
// run lock the same way.)
//
// The private folder (reader/, mode 700, a real folder of this process's own) is checked
// before the lock database is opened, so nothing is made through a link.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** mine: this process writes; other: another process does; unsafe: reader/ is a link or not this process's own. */
export type Writer = 'mine' | 'other' | 'unsafe';

const held = new Map<string, DatabaseSync>();

const uid = () => (typeof process.getuid === 'function' ? process.getuid() : -1);

/** reader/ made if missing (mode 700) and checked: a real folder this process owns. Throws otherwise. */
function privateDirSync(dir: string): void {
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('reader: not a real folder');
  if (uid() >= 0 && st.uid !== uid()) throw new Error("reader: not this process's folder");
  if (st.mode & 0o077) chmodSync(dir, 0o700);
}

/** Takes the lock for this process if it can: 'mine'; 'other' when another process holds it; 'unsafe' when reader/ is not safe to write in. */
export function takeWriter(dataDir: string): Writer {
  if (held.has(dataDir)) return 'mine';
  const dir = join(dataDir, 'reader');
  try {
    privateDirSync(dir);
  } catch {
    return 'unsafe';
  }
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(join(dir, 'writer.lock.db'));
    db.exec('PRAGMA busy_timeout = 0');
    // no journal file beside it: this transaction never writes
    db.exec('PRAGMA journal_mode = MEMORY');
    db.exec('BEGIN EXCLUSIVE');
  } catch {
    try {
      db?.close();
    } catch {
      /* closed */
    }
    return 'other';
  }
  held.set(dataDir, db);
  return 'mine';
}

/**
 * Who holds the lock, without taking it and without making anything: for pages that only
 * read. 'none' when no process writes (the first write will take it).
 */
export function lockHolder(dataDir: string): Writer | 'none' {
  if (held.has(dataDir)) return 'mine';
  const dir = join(dataDir, 'reader');
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    return 'none';
  }
  if (st.isSymbolicLink() || !st.isDirectory() || (uid() >= 0 && st.uid !== uid())) return 'unsafe';
  const file = join(dir, 'writer.lock.db');
  try {
    if (!lstatSync(file).isFile()) return 'unsafe';
  } catch {
    return 'none';
  }
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 0');
    // a read needs a shared lock, which the writer's exclusive one refuses
    db.prepare('SELECT count(*) FROM sqlite_master').get();
    return 'none';
  } catch {
    return 'other';
  } finally {
    try {
      db?.close();
    } catch {
      /* closed */
    }
  }
}

/** For tests: let go of every lock this process holds. */
export function releaseAll(): void {
  for (const db of held.values()) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* none open */
    }
    try {
      db.close();
    } catch {
      /* closed */
    }
  }
  held.clear();
}

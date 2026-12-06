// Files the app writes: whole or not at all, and the inbox only ever grows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync, existsSync, statSync, mkdirSync, symlinkSync, lstatSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeAtomic, appendLine, readJsonFile, serial, scanLines } from '../../src/lib/server/files.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'stet-files-'));

test('writeAtomic writes the whole file, makes its folder, and leaves no temp file behind', async () => {
  const d = dir();
  const f = join(d, 'deep/er/settings.json');
  await writeAtomic(f, '{"a":1}\n');
  assert.equal(readFileSync(f, 'utf8'), '{"a":1}\n');
  await writeAtomic(f, '{"a":2}\n');
  assert.equal(readFileSync(f, 'utf8'), '{"a":2}\n');
  assert.deepEqual(readdirSync(join(d, 'deep/er')), ['settings.json']);
  rmSync(d, { recursive: true });
});

test('writeAtomic: a reader never sees a half-written file (rename, not rewrite in place)', async () => {
  const d = dir();
  const f = join(d, 'saved.json');
  writeFileSync(f, '{"old":true}');
  const before = statSync(f).ino;
  await writeAtomic(f, JSON.stringify({ big: 'x'.repeat(200_000) }));
  assert.notEqual(statSync(f).ino, before, 'a new file was renamed over the old one');
  rmSync(d, { recursive: true });
});

test('appendLine adds one line at the end and never rewrites what was there', async () => {
  const d = dir();
  const f = join(d, 'inbox/links.jsonl');
  await appendLine(f, '{"n":1}');
  const ino = statSync(f).ino;
  await appendLine(f, '{"n":2}');
  assert.equal(readFileSync(f, 'utf8'), '{"n":1}\n{"n":2}\n');
  assert.equal(statSync(f).ino, ino);
  await assert.rejects(appendLine(f, 'two\nlines'), /one line/);
  rmSync(d, { recursive: true });
});

test('appendLine: many at once all land, whole', async () => {
  const d = dir();
  const f = join(d, 'links.jsonl');
  await Promise.all(Array.from({ length: 40 }, (_, i) => appendLine(f, JSON.stringify({ i, pad: 'y'.repeat(300) }))));
  const lines = readFileSync(f, 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, 40);
  assert.deepEqual(lines.map((l) => JSON.parse(l).i).sort((a, b) => a - b), [...Array(40).keys()]);
  rmSync(d, { recursive: true });
});

test('readJsonFile says missing, damaged or ok', () => {
  const d = dir();
  assert.deepEqual(readJsonFile(join(d, 'nope.json')), { state: 'missing' });
  writeFileSync(join(d, 'bad.json'), '{"a":');
  const bad = readJsonFile(join(d, 'bad.json'));
  assert.equal(bad.state, 'damaged');
  writeFileSync(join(d, 'empty.json'), '');
  assert.equal(readJsonFile(join(d, 'empty.json')).state, 'damaged');
  writeFileSync(join(d, 'ok.json'), '{"a":1}');
  const ok = readJsonFile(join(d, 'ok.json'));
  assert.equal(ok.state, 'ok');
  assert.deepEqual(ok.state === 'ok' && ok.value, { a: 1 });
  assert.equal(ok.state === 'ok' && ok.text, '{"a":1}');
  rmSync(d, { recursive: true });
});

test('serial runs changes to one file one at a time, in order', async () => {
  const seen: string[] = [];
  const slow = (s: string, ms: number) => serial('k', async () => {
    seen.push(`${s}+`);
    await new Promise((r) => setTimeout(r, ms));
    seen.push(`${s}-`);
  });
  await Promise.all([slow('a', 30), slow('b', 1), slow('c', 5)]);
  assert.deepEqual(seen, ['a+', 'a-', 'b+', 'b-', 'c+', 'c-']);
  // a failure does not block the next
  await assert.rejects(serial('k', async () => { throw new Error('boom'); }));
  assert.equal(await serial('k', async () => 7), 7);
  assert.equal(existsSync('k'), false);
});

// ------------------------------------------------------------------ review 4: links, bounds, tails

test('review 4, finding 8: a symlink at reader/links.jsonl is never followed by an append', async () => {
  const d = dir();
  mkdirSync(join(d, 'reader'), { mode: 0o700 });
  const target = join(d, 'elsewhere.txt');
  writeFileSync(target, 'untouched\n');
  symlinkSync(target, join(d, 'reader/links.jsonl'));
  await assert.rejects(appendLine(join(d, 'reader/links.jsonl'), '{"url":"https://a.example.org/"}'));
  assert.equal(readFileSync(target, 'utf8'), 'untouched\n');
  rmSync(d, { recursive: true });
});

test('review 4, finding 8: a symlink at reader/ redirects no temp file and no rename', async () => {
  const d = dir();
  const away = join(d, 'away');
  mkdirSync(away);
  symlinkSync(away, join(d, 'reader'));
  await assert.rejects(writeAtomic(join(d, 'reader/settings.json'), '{}\n'));
  await assert.rejects(appendLine(join(d, 'reader/links.jsonl'), '{}'));
  assert.deepEqual(readdirSync(away), []);
  rmSync(d, { recursive: true });
});

test('review 4, finding 8: a symlink at a target file is refused, not renamed over', async () => {
  const d = dir();
  mkdirSync(join(d, 'reader'), { mode: 0o700 });
  writeFileSync(join(d, 'real.json'), '{"keep":1}');
  symlinkSync(join(d, 'real.json'), join(d, 'reader/settings.json'));
  await assert.rejects(writeAtomic(join(d, 'reader/settings.json'), '{}\n'));
  assert.ok(lstatSync(join(d, 'reader/settings.json')).isSymbolicLink());
  rmSync(d, { recursive: true });
});

test('review 4, finding 8: reads refuse a symlink and anything that is not a regular file', () => {
  const d = dir();
  writeFileSync(join(d, 'real.json'), '{"a":1}');
  symlinkSync(join(d, 'real.json'), join(d, 'link.json'));
  mkdirSync(join(d, 'adir.json'));
  assert.equal(readJsonFile(join(d, 'link.json')).state, 'damaged');
  assert.equal(readJsonFile(join(d, 'adir.json')).state, 'damaged');
  assert.equal(readJsonFile(join(d, 'real.json')).state, 'ok');
  rmSync(d, { recursive: true });
});

test('review 4, finding 9: a file over its limit is refused before it is read whole', () => {
  const d = dir();
  writeFileSync(join(d, 'big.json'), '"' + 'x'.repeat(5000) + '"');
  const r = readJsonFile(join(d, 'big.json'), 1000);
  assert.equal(r.state, 'damaged');
  assert.match(r.state === 'damaged' ? r.problems[0] : '', /larger than 1000 bytes/);
  // exactly at the limit is read
  writeFileSync(join(d, 'edge.json'), '"' + 'x'.repeat(998) + '"');
  assert.equal(readJsonFile(join(d, 'edge.json'), 1000).state, 'ok');
  rmSync(d, { recursive: true });
});

test('review 4, finding 9: JSONL is scanned with byte and line limits', () => {
  const d = dir();
  const f = join(d, 'links.jsonl');
  writeFileSync(f, Array.from({ length: 50 }, (_, i) => `{"i":${i}}`).join('\n') + '\n{"partial":');
  const all = scanLines(f, { maxBytes: 1 << 20, maxLines: 1000 });
  assert.equal(all.lines.length, 50);
  assert.equal(all.partialTail, true);
  const few = scanLines(f, { maxBytes: 1 << 20, maxLines: 10 });
  assert.equal(few.lines.length, 10);
  assert.equal(few.over, true);
  const small = scanLines(f, { maxBytes: 40, maxLines: 1000 });
  assert.ok(small.lines.length < 50 && small.over);
  rmSync(d, { recursive: true });
});

test('review 4, finding 14: a partial last line is closed off before the next append, so the new record is whole', async () => {
  const d = dir();
  const f = join(d, 'links.jsonl');
  writeFileSync(f, '{"url":"https://a.example.org/","addedAt":"2026-12-05T10:00:00Z"}\n{"url":"https://b.exa');
  await appendLine(f, '{"url":"https://c.example.org/","addedAt":"2026-12-06T10:00:00Z"}');
  const lines = readFileSync(f, 'utf8').split('\n');
  assert.equal(lines.at(-1), '');
  assert.deepEqual(JSON.parse(lines.at(-2)!), { url: 'https://c.example.org/', addedAt: '2026-12-06T10:00:00Z' });
  rmSync(d, { recursive: true });
});

test('review 4, finding 8: reader/ is made private and must be this process\'s own folder', async () => {
  const d = dir();
  await writeAtomic(join(d, 'reader/settings.json'), '{}\n');
  assert.equal(statSync(join(d, 'reader')).mode & 0o777, 0o700);
  // a folder that is too open is closed to this process's user
  chmodSync(join(d, 'reader'), 0o775);
  await writeAtomic(join(d, 'reader/settings.json'), '{"b":1}\n');
  assert.equal(statSync(join(d, 'reader')).mode & 0o777, 0o700);
  rmSync(d, { recursive: true });
});

test('F: a read target that is a pipe is refused at once, before anything waits on it', async () => {
  const d = mkdtempSync(join(tmpdir(), 'stet-files-'));
  const { execFileSync, spawn } = await import('node:child_process');
  const fifo = join(d, 'settings.json');
  execFileSync('mkfifo', [fifo]);
  // in a child process, so a read that blocks shows as a timeout here, not a hung test run
  const kid = spawn(process.execPath, ['--input-type=module', '-e', `import { readJsonFile } from ${JSON.stringify(new URL('../../src/lib/server/files.ts', import.meta.url).pathname)}; console.log(JSON.stringify(readJsonFile(${JSON.stringify(fifo)})));`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  kid.stdout.on('data', (b) => (out += b));
  const done = await Promise.race([new Promise((r) => kid.once('exit', () => r('exited'))), new Promise((r) => setTimeout(() => r('blocked'), 3000))]);
  kid.kill('SIGKILL');
  assert.equal(done, 'exited', 'the open did not wait for a writer');
  assert.equal(JSON.parse(out).state, 'damaged');
  rmSync(d, { recursive: true });
});

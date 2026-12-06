// Files the app writes: whole or not at all, and the inbox only ever grows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeAtomic, appendLine, readJsonFile, serial } from '../../src/lib/server/files.ts';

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

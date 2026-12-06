// The writer lock is held by the kernel for the life of the process (B3): two processes
// started together after a writer was killed: exactly one writes, the other only reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, symlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LOCK = new URL('../../src/lib/server/lock.ts', import.meta.url).pathname;

/** A process that takes the lock, says what it got, then waits; it says again when asked on stdin. */
function contender(dir: string) {
	const kid = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
		import { takeWriter } from ${JSON.stringify(LOCK)};
		console.log(takeWriter(${JSON.stringify(dir)}));
		process.stdin.on('data', () => console.log(takeWriter(${JSON.stringify(dir)})));
		setTimeout(() => process.exit(0), 20000);
	`], { stdio: ['pipe', 'pipe', 'pipe'] });
	const lines: string[] = [];
	let err = '';
	kid.stdout.on('data', (b) => lines.push(...String(b).split('\n').filter(Boolean)));
	kid.stderr.on('data', (b) => (err += b));
	const next = async (n: number) => {
		for (let i = 0; i < 200 && lines.length < n; i++) await new Promise((r) => setTimeout(r, 25));
		if (lines.length < n) throw new Error(`no answer: ${err}`);
		return lines[n - 1];
	};
	return { kid, next, ask: () => kid.stdin.write('?\n') };
}

test('B3: after a writer is killed, two processes started together: exactly one becomes the writer', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'stet-lock-'));
	try {
		const first = contender(dir);
		assert.equal(await first.next(1), 'mine');
		const second = contender(dir);
		assert.equal(await second.next(1), 'other', 'a live writer keeps it');
		second.kid.kill('SIGKILL');
		first.kid.kill('SIGKILL');
		await new Promise((r) => first.kid.once('exit', r));
		// a stale lock is where two starters could both decide to take over: start several at once, several times
		for (let round = 0; round < 6; round++) {
			const dead = contender(dir);
			assert.equal(await dead.next(1), 'mine');
			dead.kid.kill('SIGKILL');
			await new Promise((r) => dead.kid.once('exit', r));
			const all = Array.from({ length: 6 }, () => contender(dir));
			const got = await Promise.all(all.map((c) => c.next(1)));
			assert.equal(got.filter((g) => g === 'mine').length, 1, `round ${round}: ${got.join(' ')}`);
			// asked again later, each still says the same: nobody takes it over while the writer lives
			for (const c of all) c.ask();
			assert.deepEqual(await Promise.all(all.map((c) => c.next(2))), got);
			for (const c of all) c.kid.kill('SIGKILL');
			await Promise.all(all.map((c) => new Promise((r) => c.kid.once('exit', r))));
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('F: the private folder is checked before the lock is taken: a linked reader/ is refused', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'stet-lock-'));
	const elsewhere = mkdtempSync(join(tmpdir(), 'stet-elsewhere-'));
	try {
		symlinkSync(elsewhere, join(dir, 'reader'));
		const { takeWriter } = await import('../../src/lib/server/lock.ts');
		assert.equal(takeWriter(dir), 'unsafe');
		assert.deepEqual(readdirSync(elsewhere), [], 'nothing was made through the link');
	} finally {
		rmSync(dir, { recursive: true, force: true });
		rmSync(elsewhere, { recursive: true, force: true });
	}
});

test('B3: the lock leaves only its database in reader/', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'stet-lock-'));
	mkdirSync(join(dir, 'reader'), { mode: 0o700 });
	try {
		const { takeWriter, releaseAll } = await import('../../src/lib/server/lock.ts');
		assert.equal(takeWriter(dir), 'mine');
		assert.deepEqual(readdirSync(join(dir, 'reader')), ['writer.lock.db']);
		releaseAll();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('B3: a page that only reads asks who writes without taking the lock or making anything', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'stet-lock-'));
	try {
		const { lockHolder } = await import('../../src/lib/server/lock.ts');
		assert.equal(lockHolder(dir), 'none');
		mkdirSync(join(dir, 'reader'), { mode: 0o700 });
		assert.equal(lockHolder(dir), 'none');
		assert.deepEqual(readdirSync(join(dir, 'reader')), []);
		const writer = contender(dir);
		assert.equal(await writer.next(1), 'mine');
		assert.equal(lockHolder(dir), 'other');
		writer.kid.kill('SIGKILL');
		await new Promise((r) => writer.kid.once('exit', r));
		assert.equal(lockHolder(dir), 'none', 'gone with its process');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

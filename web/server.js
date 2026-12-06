// The production server: adapter-node's handler, with the pages compressed.
// Static files are precompressed at build time and served as they are; pages (HTML) and
// data (__data.json) are made per request, so they are compressed here, brotli when the
// browser takes it, gzip otherwise.
//
//   PORT=3000 HOST=0.0.0.0 node server.js
//
// Where the reader reaches it (review 4, finding 3): this server speaks plain http. Behind
// an https proxy, set STET_ORIGIN to the public origin (https://stet.example.org), or
// PROTOCOL_HEADER (and HOST_HEADER) to the headers the proxy sets. With neither, the
// adapter would guess https; this server tells it the truth instead: http, as the socket is.

import http from 'node:http';
import zlib from 'node:zlib';

if (process.env.STET_ORIGIN && !process.env.ORIGIN) process.env.ORIGIN = new URL(process.env.STET_ORIGIN).origin;
const PLAIN = !process.env.ORIGIN && !process.env.PROTOCOL_HEADER;
if (PLAIN) process.env.PROTOCOL_HEADER = 'x-stet-socket-protocol';
const { handler } = await import('./build/handler.js');

const COMPRESSIBLE = /^(text\/|application\/(json|javascript|manifest\+json|xml)|image\/svg\+xml)/;

/** Wraps the response so whatever the handler writes goes through a compressor. */
function compress(req, res) {
	const accept = String(req.headers['accept-encoding'] ?? '');
	const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
	if (!encoding || req.method === 'HEAD') return;

	const write = res.write.bind(res);
	const end = res.end.bind(res);
	const writeHead = res.writeHead.bind(res);
	/** @type {zlib.Gzip | zlib.BrotliCompress | null} */
	let z = null;
	let decided = false;

	const decide = () => {
		if (decided) return;
		decided = true;
		const type = String(res.getHeader('content-type') ?? '');
		if (res.getHeader('content-encoding') || !COMPRESSIBLE.test(type) || res.statusCode === 204 || res.statusCode === 304) return;
		res.setHeader('content-encoding', encoding);
		res.removeHeader('content-length');
		const vary = String(res.getHeader('vary') ?? '');
		if (!/accept-encoding/i.test(vary)) res.setHeader('vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding');
		z =
			encoding === 'br'
				? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
				: zlib.createGzip({ level: 6 });
		z.on('data', (chunk) => {
			if (!write(chunk)) z.pause();
		});
		res.on('drain', () => z?.resume());
		// whoever writes waits for 'drain' on the response: pass on the compressor's
		z.on('drain', () => res.emit('drain'));
		z.on('end', () => end());
		z.on('error', () => end());
	};

	res.writeHead = function (status, ...rest) {
		// headers given here, as an object or a raw array, become part of the decision
		const headers = typeof rest[0] === 'string' ? rest[1] : rest[0];
		if (headers && typeof headers === 'object') {
			if (Array.isArray(headers)) for (let i = 0; i < headers.length; i += 2) res.setHeader(headers[i], headers[i + 1]);
			else for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
		}
		res.statusCode = status;
		decide();
		return writeHead(status, typeof rest[0] === 'string' ? rest[0] : undefined);
	};
	res.write = function (chunk, enc, cb) {
		if (!res.headersSent) res.writeHead(res.statusCode);
		if (!z) return write(chunk, enc, cb);
		return z.write(chunk, typeof enc === 'string' ? enc : undefined, typeof enc === 'function' ? enc : cb);
	};
	res.end = function (chunk, enc, cb) {
		if (typeof chunk === 'function') [chunk, cb] = [undefined, chunk];
		if (typeof enc === 'function') [enc, cb] = [undefined, enc];
		if (!res.headersSent) res.writeHead(res.statusCode);
		if (!z) return end(chunk, enc, cb);
		if (cb) res.once('finish', cb);
		if (chunk != null) z.end(chunk, enc);
		else z.end();
		return res;
	};
}

const server = http.createServer((req, res) => {
	// set here, over anything a client sent under the same name
	if (PLAIN) req.headers['x-stet-socket-protocol'] = 'http';
	compress(req, res);
	handler(req, res, () => {
		res.statusCode = 404;
		res.end('Not found');
	});
});

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';
server.listen(port, host, () => console.log(`Stet on http://${host}:${port}`));

const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

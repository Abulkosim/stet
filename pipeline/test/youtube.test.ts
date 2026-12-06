// YouTube by channel id (src/youtube.ts): long-form and live feeds, not-yet-started streams,
// the channel-feed fallback, channel ids from reader URLs, and the network boundary.
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import dns from 'node:dns'

process.env.STET_DATA_DIR = mkdtempSync(join(tmpdir(), 'stet-yt-'))
const yt = await import('../src/youtube.ts')

const CH = 'UCrDwWp7EBBv4NwvScIpBDOA'
const entry = (id: string, title: string, published: string, views = 100, desc = 'What this video covers. https://docs.example.com/guide') =>
  `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><yt:channelId>${CH}</yt:channelId><title>${title}</title><link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/><author><name>Anthropic</name><uri>https://www.youtube.com/channel/${CH}</uri></author><published>${published}</published><updated>${published}</updated><media:group><media:title>${title}</media:title><media:description>${desc}</media:description><media:community><media:statistics views="${views}"/></media:community></media:group></entry>`
const feed = (...entries: string[]) => `<?xml version="1.0" encoding="UTF-8"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom"><title>Anthropic</title><author><name>Anthropic</name></author>${entries.join('')}</feed>`
const src: any = { id: 'yt-anthropic-ai', name: 'Anthropic on YouTube', type: 'youtube', method: 'youtube', url: `https://www.youtube.com/channel/${CH}`, channelId: CH, kind: 'video', org: 'Anthropic' }

test('a channel: long-form and live feeds together, each video once; a stream that has not started is skipped', async () => {
  const asked: string[] = []
  const get = async (u: string) => {
    asked.push(u)
    if (u.includes('UULF')) return { status: 200, body: feed(entry('aaaaaaaaaaa', 'Long talk &amp; demo', '2026-12-05T10:00:00+00:00'), entry('bbbbbbbbbbb', 'Older', '2026-12-01T10:00:00+00:00')) }
    return { status: 200, body: feed(entry('ccccccccccc', 'Live now', '2026-12-05T12:00:00+00:00'), entry('ddddddddddd', 'Starts tomorrow', '2026-12-07T12:00:00+00:00', 0), entry('aaaaaaaaaaa', 'Long talk &amp; demo', '2026-12-05T10:00:00+00:00')) }
  }
  const r = await yt.fetchYoutube(src, { now: new Date('2026-12-06T00:00:00Z') }, { get })
  assert.equal(r.ok, true)
  assert.deepEqual(asked, [yt.feedUrl('UULF', CH), yt.feedUrl('UULV', CH)])
  assert.deepEqual(r.items.map((i) => i.title), ['Live now', 'Long talk & demo', 'Older'])
  const v = r.items[1]
  assert.equal(v.url, 'https://www.youtube.com/watch?v=aaaaaaaaaaa')
  assert.equal(v.meta?.kind, 'video')
  assert.equal(v.meta?.evidence, 'listing')
  assert.equal(v.meta?.note, 'Not transcribed')
  assert.deepEqual(v.links, ['https://docs.example.com/guide'])
  assert.equal((r.extra as any).notStarted, 1)
})

test('a 404 on a playlist means empty; when neither answers, the channel feed decides', async () => {
  const one = await yt.fetchYoutube(src, { now: new Date() }, { get: async (u) => (u.includes('UULF') ? { status: 200, body: feed(entry('aaaaaaaaaaa', 'A', '2026-12-05T10:00:00+00:00')) } : { status: 404, body: '' }) })
  assert.equal(one.ok, true)
  assert.equal(one.items.length, 1)
  const fallback = await yt.fetchYoutube(src, { now: new Date() }, { get: async (u) => (u.includes('channel_id') ? { status: 200, body: feed(entry('eeeeeeeeeee', 'E', '2026-12-05T10:00:00+00:00')) } : { status: 404, body: '' }) })
  assert.deepEqual(fallback.items.map((i) => i.title), ['E'])
  const gone = await yt.fetchYoutube(src, { now: new Date() }, { get: async () => ({ status: 404, body: '' }) })
  assert.equal(gone.ok, false)
  assert.equal(gone.error, 'HTTP 404')
})

test('a channel URL the reader added: the id on its face, else from the channel page once, then kept', async () => {
  assert.equal(yt.channelIdInUrl(`https://www.youtube.com/channel/${CH}/videos`), CH)
  assert.equal(yt.channelIdInUrl('https://www.youtube.com/@anthropic-ai'), null)
  let calls = 0
  const page = async () => (calls++, { status: 200, body: `<html><link rel="canonical" href="https://www.youtube.com/channel/${CH}"></html>` })
  assert.deepEqual(await yt.resolveChannelId('https://www.youtube.com/@anthropic-ai', page), { id: CH })
  assert.deepEqual(await yt.resolveChannelId('https://www.youtube.com/@anthropic-ai', page), { id: CH })
  assert.equal(calls, 1)
  assert.deepEqual(await yt.resolveChannelId('https://evil.example.org/@x', page), { error: 'not-youtube' })
  assert.deepEqual(await yt.resolveChannelId('http://127.0.0.1/channel', page), { error: 'bad-url' })
  assert.equal(calls, 1, 'nothing was fetched for a URL that is not a public youtube.com address')
})

test('boundary: a channel page whose name resolves to a private address is refused by net.ts', async () => {
  const lookup = mock.method(dns, 'lookup', (_h: string, _o: any, cb: any) => cb(null, [{ address: '192.168.1.20', family: 4 }]))
  try {
    assert.deepEqual(await yt.resolveChannelId('https://www.youtube.com/@someone-new'), { error: 'blocked-address' })
    const r = await yt.fetchYoutube(src, { now: new Date() })
    assert.equal(r.ok, false)
    assert.match(r.error ?? '', /blocked-address/)
  } finally {
    lookup.mock.restore()
  }
})

// review 2026-12-06 finding 18: a 200 that is not a feed is a failure, not an empty channel
test('playlists that answer 200 with an HTML page: the channel feed decides; if it fails too, the source fails with its code', async () => {
  const html = '<!doctype html><html><body>Something went wrong</body></html>'
  const fb = await yt.fetchYoutube(src, { now: new Date() }, { get: async (u) => (u.includes('channel_id') ? { status: 200, body: feed(entry('fffffffffff', 'F', '2026-12-05T10:00:00+00:00')) } : { status: 200, body: html }) })
  assert.equal(fb.ok, true)
  assert.deepEqual(fb.items.map((i) => i.title), ['F'])
  const bad = await yt.fetchYoutube(src, { now: new Date() }, { get: async () => ({ status: 200, body: html }) })
  assert.equal(bad.ok, false)
  assert.equal(bad.error, 'not-a-feed')
  const gone = await yt.fetchYoutube(src, { now: new Date() }, { get: async (u) => (u.includes('channel_id') ? { status: 404, body: '' } : { status: 200, body: html }) })
  assert.equal(gone.ok, false)
  assert.equal(gone.error, 'not-a-feed')
})

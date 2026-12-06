// Fetch the full primary text of each URL in a list, one at a time, and save it.
// Usage: node fetch.ts <list.json> <outDir>
//   list.json: [{ "key": "crypto-anthropic", "url": "https://...", "mode": "html" | "raw" | "gh-release" }]
//   html: Readability over the page; raw: body as is (markdown, JSON, text);
//   gh-release: GitHub REST release by tag URL, saves the release body.
// Writes <outDir>/<key>.txt and <outDir>/index.json (url, status, chars, title, date per key).
// Uses the spike's own dependencies (spikes/feeds/node_modules). Generic UA, 1.5 s between requests.
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const require = createRequire(new URL('../../spikes/feeds/package.json', import.meta.url))
const { parseHTML } = require('linkedom')
const { Readability } = require('@mozilla/readability')

const UA = 'stet-spike/0.1'
const [listFile, outDir] = process.argv.slice(2)
mkdirSync(outDir, { recursive: true })
const list: { key: string; url: string; mode?: string }[] = JSON.parse(readFileSync(listFile, 'utf8'))
const indexFile = join(outDir, 'index.json')
const index: Record<string, unknown> = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, 'utf8')) : {}

const meta = (html: string, re: RegExp) => html.slice(0, 300_000).match(re)?.[1]?.trim()

for (const { key, url, mode = 'html' } of list) {
  if (existsSync(join(outDir, key + '.txt')) && !process.env.FORCE) continue
  let status = 0, text = '', title: string | undefined, date: string | undefined, error: string | undefined
  try {
    let target = url
    const headers: Record<string, string> = { 'user-agent': UA }
    if (mode === 'gh-release') {
      const m = url.match(/github\.com\/([^/]+\/[^/]+)\/releases\/tag\/(.+)$/)
      if (!m) throw new Error('not a release tag url')
      target = `https://api.github.com/repos/${m[1]}/releases/tags/${m[2]}`
      headers.accept = 'application/vnd.github+json'
      if (process.env.GH_TOKEN) headers.authorization = `Bearer ${process.env.GH_TOKEN}`
    }
    const r = await fetch(target, { headers, redirect: 'follow', signal: AbortSignal.timeout(30000) })
    status = r.status
    const body = await r.text()
    if (mode === 'gh-release') {
      const j = JSON.parse(body)
      title = j.name; date = j.published_at; text = j.body ?? ''
    } else if (mode === 'raw') {
      text = body
    } else {
      title = meta(body, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) ?? meta(body, /<title[^>]*>([^<]+)/i)
      date = meta(body, /<meta[^>]+(?:property|name)=["'](?:article:published_time|date|publish-date)["'][^>]+content=["']([^"']+)/i) ?? meta(body, /"datePublished"\s*:\s*"([^"]+)"/) ?? meta(body, /<time[^>]+datetime=["']([^"']+)/i)
      const { document } = parseHTML(body)
      const art = new Readability(document, { charThreshold: 200 }).parse()
      text = (art?.textContent ?? '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim()
    }
  } catch (e: any) {
    error = String(e?.message ?? e).slice(0, 200)
  }
  writeFileSync(join(outDir, key + '.txt'), text)
  index[key] = { url, mode, status, chars: text.length, title, date, error, fetchedAt: new Date().toISOString() }
  writeFileSync(indexFile, JSON.stringify(index, null, 1))
  console.log(key, status, text.length, error ?? '', title ?? '')
  await new Promise((res) => setTimeout(res, 1500))
}

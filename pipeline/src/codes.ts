// Fixed error codes for what the app shows (catalog, status, inbox state): never a raw message,
// which can carry addresses or text from a page.
const KNOWN = /^(?:http-\d{3}|timeout|network|blocked-address|bad-url|bad-scheme|too-large|too-many-redirects|bad-redirect|dns-empty|not-a-feed|no-items|parse-error|paywall|no-text|blocked|rate-limited|not-json|no-post|no-title|not-youtube|no-channel-id|x-unreadable|bad-link|store-failed|[a-z]+-resting|failed|bad-id|media-url|wrong-post|x-not-followable|deferred|not-json-line|line-too-long|writer-auth|settings-invalid|fetcher-error|recovery-failed|resume-refused|gave-up)$/

export function errorCode(reason: string | null | undefined): string {
  const r = String(reason ?? '').trim()
  if (!r) return 'failed'
  if (KNOWN.test(r)) return r
  let m = r.match(/HTTP (\d{3})/)
  if (m) return m[1] === '429' ? 'rate-limited' : `http-${m[1]}`
  if (/cloudflare|challenge/i.test(r)) return 'blocked'
  m = r.match(/network error \(([\w-]+)\)/)
  if (m) return KNOWN.test(m[1]) ? m[1] : /timeout|ETIMEDOUT/i.test(m[1]) ? 'timeout' : 'network'
  if (/timeout|ETIMEDOUT/i.test(r)) return 'timeout'
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|network/i.test(r)) return 'network'
  if (/paywall/i.test(r)) return 'paywall'
  if (/js-only shell|extracted only|empty body|no entry text/i.test(r)) return 'no-text'
  if (/parsed 0 items|no valid items|no post could be read/i.test(r)) return 'no-items'
  if (/not a feed|expected markdown|^parse:/i.test(r)) return 'not-a-feed'
  if (/store failed/i.test(r)) return 'store-failed'
  if (/fetcher error/i.test(r)) return 'fetcher-error'
  return 'failed'
}

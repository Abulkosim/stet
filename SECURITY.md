# Security

## Supported versions

Only `main` receives fixes. Update to it before reporting, if you can.

## Report a vulnerability

Report privately through [GitHub private vulnerability reporting](https://github.com/Abulkosim/stet/security/advisories/new). Don't open a public issue.

If that link does not work, open an issue from the [Security contact](https://github.com/Abulkosim/stet/issues/new?template=security.yml) template, with no details. The maintainer will open a private advisory and invite you to it.

Include:

- The commit you ran.
- How it was deployed: by hand or with the units in `deploy/`, on loopback or behind a proxy, and which of `STET_ORIGIN`, `ADDRESS_HEADER`, `XFF_DEPTH` and `HOST_HEADER` were set.
- What an attacker can do, and what they need first.
- Steps to reproduce.

Never include a real owner key, session cookie, GitHub token or the contents of `data/reader/`. Use made-up values.

## What to expect

Stet is an open-source project maintained by one person. Responses are best effort. There is no bug bounty.

Confirmed issues are fixed on `main`. The advisory is published after the fix, with credit if you want it.

## Scope

In scope:

- The owner key. Any write (settings, sent links, added sources, signing other devices out) without it; the key reaching a log, a URL, a page or a cache; a way past the limit on wrong keys.
- Sessions. A session that still works after its device is signed out (from itself or from another device) or after the server's key changes; a cookie sent where it should not be (for example without `Secure` over https); a copy of `data/reader/sessions.json` that makes guessing the key faster than its scrypt verifier allows.
- Origins. The app answering at an origin that is not in `STET_ORIGIN` or `ORIGIN` (or, with neither set, at anything but localhost, 127.0.0.1 or [::1] over http), or accepting a write from a page at another origin.
- Who writes what. The app writing anywhere but `data/reader/`, or the pipeline writing into it.
- The fetcher's address rules (`pipeline/src/net.ts`). Any request, redirect hop, feed entry or link you send that reaches an address outside global unicast (loopback, private, link-local, documentation and the other special-purpose ranges), or a GitHub token sent to a host other than `api.github.com`.
- The writer. Fetched text that reaches the model with the signed-in account's details, or that gets a sentence published which its cited source does not support.

Out of scope:

- What [docs/known-issues.md](docs/known-issues.md) already lists, for example a forged forwarded-host header when `HOST_HEADER` is set on a listener visitors can reach directly.
- Deployments that go against [deploy/README.md](deploy/README.md), such as plain http to a network you do not trust.
- Attacks that need a shell on the machine or write access to the data folder.
- Vulnerabilities in the `claude` or `gh` CLIs, FxTwitter, vxTwitter or the sources themselves. Report those to their makers.
- Missing hardening without a concrete attack.

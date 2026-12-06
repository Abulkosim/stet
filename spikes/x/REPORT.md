# X access: feasibility

Date: 2026-12-05. Two independent investigations: live tests by an Opus agent from this server (datacenter IP, no account, no cookies, no keys), and web research by Codex. They agree on every main point. This file is the harness's merge of both; raw outcomes are in `results.json`, `crosspost.json` and `raw/`.

Reproduce (Node 24, no dependencies, about 200 unauthenticated requests, about 6 minutes):

```
node spikes/x/run.ts && node spikes/x/crosspost.ts
```

## The answer

1. Following 30 to 80 accounts for free, reliably and inside X's rules is not possible today.
2. The official API is pay-per-use only: $0.005 per post read, $0.01 per user read, no free tier for new developers. At 10k to 30k posts a month that is $50 to $150, up to about $175 with user reads. Source: https://docs.x.com/x-api/getting-started/pricing (fetched 2026-12-05).
3. A single post or thread from its URL works today for $0. This is the "links" path.
4. The best free cover of X is indirect: the Latent Space AI News feed links the posts that mattered, and we fetch each one through the links path.

## Measured

| Route | Result |
|---|---|
| FxTwitter `api.fxtwitter.com/2/thread/<id>` | 14/14 posts. Full text incl. 4/4 long posts, quoted post 4/4, links expanded, whole self-thread. Median 870 ms |
| vxTwitter `api.vxtwitter.com/<user>/status/<id>` | 6/6, full long text, cached |
| X embed endpoint `cdn.syndication.twimg.com/tweet-result` | 14/14, median 359 ms. Long posts cut 4/4. No thread children |
| oEmbed | 6/6. Long posts cut 4/4. Display only |
| Syndication profile timeline | 0/5, HTTP 429 |
| FxTwitter profile timeline | 11/24 calls. Feed 5/8. Same account failed and worked within minutes |
| Nitter RSS | 11/32 instance-account pairs. nitter.net 410, xcancel 451 |
| RSSHub public | 0/2, HTTP 404 |
| x.com HTML `og:` tags | First 300 characters only |
| Latent Space AI News feed | 20 issues, 1,709 X post links, median 85 per issue, cites 13/15 sample accounts |
| First-party feeds of 15 sample accounts | 10/15 have a feed, 8/15 active in the last 30 days |
| Bluesky, same 15 accounts | 1/15 posts there first-hand |

## Not tested

- The official API. It needs a paid key.
- Third-party prices were read from the vendors' pages on 2026-12-05, not exercised: twitterapi.io $0.15 per 1k posts, SocialData $0.20, Apify actors $0.14 to $0.40.
- Threads, Mastodon, LinkedIn coverage.
- FxTwitter and vxTwitter publish no terms for API consumers.

## Rules that bind us

- X Terms forbid scraping without written consent. Scraping APIs break them and their own terms push the liability onto the customer.
- The Developer Agreement bans training models on X content and bars "derivative works". Whether a model-written summary is a derivative work is not settled. Lower-risk pattern: quote, write our own commentary, link the post.
- Stored posts must be deleted within 24 hours of deletion on X.
- iOS does not support Web Share Target for installed web apps (WebKit bug 194593, status NEW). Android does.
- FxTwitter and vxTwitter are unofficial mirrors. X shut Nitter down with legal letters in August and September 2026. They could go the same way.

## Plan

1. Free, now: first-party feeds, plus the AI News feed as the discovery list for X. Each linked post is fetched through FxTwitter, then vxTwitter, then the X embed endpoint (marked partial, since long posts are cut).
2. Links from the reader: a paste box everywhere, the share sheet on Android, an Apple Shortcut on iOS, a bookmarklet on desktop. All use the same fetch path.
3. Paid, optional: the official API for the reader's own account list. $60 to $175 a month. Needs an X developer account, a card, a spending cap, and the owner's call on the derivative-work clause.
4. Not recommended: scraping APIs. If ever used, they sit behind the same interface so they can be swapped in a day.

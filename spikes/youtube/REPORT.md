# YouTube: ingestion spike

Date: 2026-12-05, 21:26 to 22:39 UTC, from this server (a datacenter VPS, IPv4 and IPv6). Tools in default configuration: yt-dlp 2026.11.23, youtube-transcript-api 1.2.6. No cookies, no login, no proxy, no API key. Written by the harness from the agent's findings; every number is in `results.json` under `summary`.

Reproduce (Node 24 and `uv`; about 60 minutes):

```
cd spikes/youtube && node src/spike.ts all
```

## The answer

- New videos per channel: yes. No failures over IPv4 or IPv6.
- Transcripts: no. 0 of 156 attempts on real videos worked. YouTube answers with a bot check.

## Measured

| What | Result |
|---|---|
| Handle to channel id, plain HTTP | 22/22 |
| Uploads feed checks during the runs | 66/66 |
| Feed variants at discovery | 84/88. The 4 others are 404 for playlists that do not exist |
| Feed freshness | New videos appear 0.2 to 0.4 h after publishing. 15 items per feed |
| Conditional GET | 0/11. No ETag or Last-Modified, only `max-age=900` |
| Title, date, description, views from the feed | 14/14 |
| Duration from the channel page badge | 13/14 |
| Chapters from description timestamps | 6/14, 7/14 with auto-chapters |
| Transcript, yt-dlp, IPv4 / IPv6 | 0/39 / 0/39 |
| Transcript, youtube-transcript-api, IPv4 / IPv6 | 0/39 / 0/39 |
| Watch-page player data | 0/28, replaced by the bot check |

Refusal text, yt-dlp: `Sign in to confirm you’re not a bot.` youtube-transcript-api: `RequestBlocked`, "IP belonging to a cloud provider". No HTTP 429; the page returns 200 with `LOGIN_REQUIRED`. The block was there on the first request and did not change with volume.

Notes for the pipeline:

- Handles are not stable. `@t3dotgg` is now an unrelated channel. Store channel ids.
- `UULF<id>` is the long-form feed, `UUSH<id>` Shorts, `UULV<id>` live. A 404 on one of these means empty.
- The uploads feed lists streams that have not started. Skip and retry them.

## Alternatives, from public docs, not tested

Assumed volume: 30 videos a day of about 20 minutes.

| Option | Gives | Cost | Limit |
|---|---|---|---|
| YouTube Data API v3, free key | Duration, description, captions flag, stream state | $0, about 15 of 10,000 units a day | Caption download needs the video owner's OAuth. No transcripts |
| Gemini API with the YouTube URL | A model's transcription. Google fetches the video | About $12 a month on 2.5 Flash-Lite, $41 on 3.5 Flash-Lite | Docs call it a preview. Accuracy untested. It is not YouTube's caption text |
| Paid caption APIs (Supadata $17 a month, youtube-transcript.io $25) | YouTube's own captions | $17 to $25 a month | Third-party scrapers. Terms position unknown |
| Title, description and chapters only | What the feed gives | $0 | Half the videos have no chapters |

## Plan

1. Discovery by feed on stored channel ids, long-form and live feeds, polled every 30 to 60 minutes.
2. Metadata from the feed, plus a free Data API key for duration and stream state.
3. Transcript through the Gemini API with the YouTube URL, stored and labelled as a model transcription. Needs a key and a budget, and a 10-video accuracy test first.
4. Without a transcript, a video appears with its title, description and chapters, labelled "not transcribed", and is never summarised beyond them.
5. Do not build on yt-dlp or youtube-transcript-api from this server.

## Not tried, on purpose

Cookies, login, proxies, a home connection, non-default yt-dlp clients. These route around the refusal. Running the transcript step from a home connection is the owner's call.

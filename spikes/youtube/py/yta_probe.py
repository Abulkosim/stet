"""youtube-transcript-api in its default configuration, with the IP family forced.

Usage: python -I yta_probe.py <4|6> <videoId>
Prints one JSON line. No proxies, no cookies.
"""
import json, socket, sys, time

fam, vid = sys.argv[1], sys.argv[2]
_orig = socket.getaddrinfo
_want = socket.AF_INET if fam == "4" else socket.AF_INET6

def _ga(host, port, family=0, *a, **k):
    return _orig(host, port, _want, *a, **k)

socket.getaddrinfo = _ga

import importlib.metadata as md
from youtube_transcript_api import YouTubeTranscriptApi

t0 = time.time()
out = {"tool": "youtube-transcript-api", "version": md.version("youtube-transcript-api"), "family": int(fam), "videoId": vid}
try:
    api = YouTubeTranscriptApi()
    t = api.fetch(vid, languages=["en", "en-US", "en-GB"])
    text = " ".join(s.text for s in t.snippets)
    out.update(ok=True, segments=len(t.snippets), chars=len(text), isGenerated=t.is_generated,
               language=t.language_code, sample=text[:160])
except Exception as e:  # record the exact refusal
    msg = str(e)
    first = next((l for l in msg.splitlines() if l.strip()), "")
    reason = next((l.strip() for l in msg.splitlines() if l.strip().startswith(("YouTube", "The video", "Subtitles", "No transcripts", "This video"))), "")
    out.update(ok=False, errorType=type(e).__name__, errorFirstLine=first[:300], errorReason=reason[:300])
out["ms"] = int((time.time() - t0) * 1000)
print(json.dumps(out))

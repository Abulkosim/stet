# Deploy

Three systemd user units. Nothing here is installed by the build; these are the commands.

- `stet-tick.timer` starts `stet-tick.service` every 15 minutes. The service runs
  `node pipeline/scripts/tick.ts`, which starts an edition when one is due (the reader's time in
  the reader's zone, from 20 minutes before, and no edition yet for that date) and otherwise exits
  with one line. The run decides again under the run lock and reserves the attempt there, so a
  manual run that published meanwhile wins. A failed run is tried again at the next tick, at most
  twice; the third failure is recorded in `data/status.json` at once. An edition at 00:10 runs
  from 23:50 the day before, for the next date. A time the clocks skip (the spring change) runs
  at the first minute after the gap; a time they repeat runs the first time it happens.
- `stet-web.service` serves the app on 127.0.0.1:5311.

The units expect the repository at `~/work/stet`. Change `WorkingDirectory` if it is elsewhere.

## The environment files

Two files, outside git, readable only by you. Each service gets only what it needs: the web app
never sees the GitHub token, and the tick never sees the owner key. These commands create a file
only when it is missing; running them again never empties one that has your keys in it.

```sh
mkdir -p ~/.config/stet && chmod 700 ~/.config/stet
for f in web.env tick.env; do
  [ -e ~/.config/stet/$f ] || install -m 600 /dev/null ~/.config/stet/$f
done
$EDITOR ~/.config/stet/web.env ~/.config/stet/tick.env
```

`web.env`:

```sh
STET_DATA_DIR=/home/<you>/work/stet/data
STET_OWNER_KEY=<a long random string; generate with: openssl rand -hex 32>
```

`tick.env`:

```sh
STET_DATA_DIR=/home/<you>/work/stet/data
# optional: GitHub releases with a token instead of 60 requests an hour
GH_TOKEN=<token>
# optional: the node to use when Node 24+ is not the first node on PATH
STET_NODE=/path/to/node
```

Both units start node through `deploy/node.sh`, which uses `STET_NODE` or the first `node` on
PATH and stops with one line (exit 78) if it is older than Node 24. `web.env` may set
`STET_NODE` too.

`claude` must be logged in for the same user (`claude` in `~/.local/bin`); the tick runs it. If it
is logged out, the run stops at the first model call, `data/status.json` says `"error":
"writer-auth"`, and the published edition stays. Log in (`claude`, then `/login`) and the next
tick runs again.

The web unit can write only under `~/work/stet/data` (ProtectSystem=strict, ReadWritePaths). If
`STET_DATA_DIR` is elsewhere, change `ReadWritePaths` in `stet-web.service` to match.

## Install

```sh
pnpm --dir ~/work/stet/pipeline install --frozen-lockfile
pnpm --dir ~/work/stet/web install --frozen-lockfile
pnpm --dir ~/work/stet/web build
mkdir -p ~/.config/systemd/user
cp ~/work/stet/deploy/stet-tick.service ~/work/stet/deploy/stet-tick.timer ~/work/stet/deploy/stet-web.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now stet-tick.timer stet-web.service
# keep user units running after logout
loginctl enable-linger "$USER"
```

Upgrading from one `stet.env`: copy its lines into the two files as above, then
`rm ~/.config/stet/stet.env`.

## Check

```sh
systemctl --user list-timers stet-tick.timer
journalctl --user -u stet-tick.service -n 50
journalctl --user -u stet-web.service -n 50
curl -sI http://127.0.0.1:5311/ | head -1
# what the tick would do now, and at another instant
node ~/work/stet/pipeline/scripts/tick.ts --now=2026-12-07T01:50:00Z --dry
```

## Remove

```sh
systemctl --user disable --now stet-tick.timer stet-web.service
rm ~/.config/systemd/user/stet-tick.service ~/.config/systemd/user/stet-tick.timer ~/.config/systemd/user/stet-web.service
systemctl --user daemon-reload
```

`data/` and `~/.config/stet/` stay; delete them by hand if you mean to.

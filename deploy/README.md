# Deploy

Three systemd user units. Nothing here is installed by the build; these are the commands.

- `stet-tick.timer` starts `stet-tick.service` every 15 minutes. The service runs
  `node pipeline/scripts/tick.ts`, which starts an edition when one is due (the reader's time in
  the reader's zone, from 20 minutes before, and no edition yet for that date) and otherwise exits
  with one line. A failed run is tried again at the next tick, at most twice, then recorded in
  `data/status.json`.
- `stet-web.service` serves the app on 127.0.0.1:5311.

The units expect the repository at `~/work/stet`. Change `WorkingDirectory` if it is elsewhere.

## The environment file

Outside git, readable only by you:

```sh
mkdir -p ~/.config/stet
install -m 600 /dev/null ~/.config/stet/stet.env
$EDITOR ~/.config/stet/stet.env
```

It holds:

```sh
STET_DATA_DIR=/home/<you>/work/stet/data
STET_OWNER_KEY=<a long random string; generate with: openssl rand -hex 32>
# optional: GitHub releases with a token instead of 60 requests an hour
GH_TOKEN=<token>
```

`claude` must be logged in for the same user (`claude` in `~/.local/bin`); the tick runs it.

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

`data/` and `~/.config/stet/stet.env` stay; delete them by hand if you mean to.

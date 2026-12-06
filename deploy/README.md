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

The units expect the repository at `~/work/stet`. The path appears in three places:
`WorkingDirectory` and `ExecStart` of both units, and `ReadWritePaths` of the web unit. For
another place (here `~/apps/stet`), change all of them after copying the units:

```sh
sed -i 's#%h/work/stet#%h/apps/stet#g' ~/.config/systemd/user/stet-web.service ~/.config/systemd/user/stet-tick.service
grep -n 'apps/stet' ~/.config/systemd/user/stet-*.service   # five lines
```

and set `STET_DATA_DIR` in both env files to the new `data/`.

## Who writes what

- The app (web unit) writes only `data/reader/`: `settings.json`, `links.jsonl` (the links you
  send) and `saved.json`. Its unit can write nowhere else.
- The pipeline (tick unit) only reads `data/reader/`. It writes the editions, the manifest, the
  database, `data/catalog.json`, `data/status.json` and `data/inbox/state.json`.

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

`STET_DATA_DIR` is the live folder wherever it is: a `--dry` or `--now` run of the CLI or the tick
on it works on a scratch copy and never changes it. Set `STET_ISOLATED=1` only for a throwaway
folder of your own (a test), never in these env files.

Both units start node through `deploy/node.sh`, which uses `STET_NODE` or the first `node` on
PATH and stops with one line (exit 78) if it is older than Node 24. `web.env` may set
`STET_NODE` too.

`claude` must be logged in for the same user (`claude` in `~/.local/bin`); the tick runs it. If it
is logged out, the run stops at the first model call, `data/status.json` says `"error":
"writer-auth"`, and the published edition stays. Log in (`claude`, then `/login`) and the next
tick runs again.

The web unit can write only `~/work/stet/data/reader` (ProtectSystem=strict, ReadWritePaths), and
the folder must exist before it starts. If `STET_DATA_DIR` is elsewhere, change `ReadWritePaths`
in `stet-web.service` to its `reader/` folder. Each unit is denied the other's env file
(InaccessiblePaths): the app never reads the GitHub token, the tick never reads the owner key.

## Install

```sh
pnpm --dir ~/work/stet/pipeline install --frozen-lockfile
pnpm --dir ~/work/stet/web install --frozen-lockfile
pnpm --dir ~/work/stet/web build
mkdir -p ~/work/stet/data/reader ~/.config/systemd/user
cp ~/work/stet/deploy/stet-tick.service ~/work/stet/deploy/stet-tick.timer ~/work/stet/deploy/stet-web.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now stet-tick.timer stet-web.service
# keep user units running after logout
loginctl enable-linger "$USER"
```

## Upgrade

`enable --now` does not restart a unit that is already running: an upgraded web unit keeps its
old process, its old environment and its old write access until it is restarted. After pulling:

```sh
pnpm --dir ~/work/stet/pipeline install --frozen-lockfile
pnpm --dir ~/work/stet/web install --frozen-lockfile
pnpm --dir ~/work/stet/web build
mkdir -p ~/work/stet/data/reader
cp ~/work/stet/deploy/stet-tick.service ~/work/stet/deploy/stet-tick.timer ~/work/stet/deploy/stet-web.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user restart stet-web.service
# verify: the unit runs the new process with the new limits, and answers
systemctl --user is-active stet-web.service
systemctl --user show stet-web.service -p ActiveEnterTimestamp -p ReadWritePaths -p EnvironmentFiles
curl -sI http://127.0.0.1:5311/ | head -1
```

The timer needs no restart: each tick starts a fresh process from the unit file.

Upgrading from one `stet.env`: copy its lines into the two files as above, `rm
~/.config/stet/stet.env`, then restart and verify the web unit as above.

Upgrading from a version that kept `data/settings.json` and `data/inbox/links.jsonl`: move them
into `data/reader/` before restarting the web unit:

```sh
cd ~/work/stet/data && mkdir -p reader
[ -e settings.json ] && mv -n settings.json reader/
[ -e inbox/links.jsonl ] && mv -n inbox/links.jsonl reader/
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

`data/` and `~/.config/stet/` stay; delete them by hand if you mean to.

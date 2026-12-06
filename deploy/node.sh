#!/bin/sh
# Runs node for the units, after checking it is Node 24 or newer.
# The binary: $STET_NODE when set (in the unit's env file), else the first `node` on PATH.
# Exit 78 (EX_CONFIG) with one clear line when there is none or it is too old.
set -eu
node_bin="${STET_NODE:-$(command -v node || true)}"
if [ -z "$node_bin" ] || [ ! -x "$node_bin" ]; then
  echo "stet: no node binary found (set STET_NODE in the env file, or put Node 24+ on PATH)" >&2
  exit 78
fi
major="$("$node_bin" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
case "$major" in
  ''|*[!0-9]*) major=0 ;;
esac
if [ "$major" -lt 24 ]; then
  echo "stet: $node_bin is Node $major; stet needs Node 24 or newer (set STET_NODE to one)" >&2
  exit 78
fi
exec "$node_bin" "$@"

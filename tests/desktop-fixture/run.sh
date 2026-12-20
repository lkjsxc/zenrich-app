#!/bin/bash
# Run from repo root after npm run build and cargo build --features tauri/custom-protocol,browser-fixture.
set -euo pipefail
mkdir -p .cache
dir=$(mktemp -d "$PWD/.cache/desktop-fixture.XXXXXX")
export ZENRICH_FIXTURE_PYTHON="${ZENRICH_FIXTURE_PYTHON:-$(command -v python3)}"
export ZENRICH_FIXTURE_HELPER="${ZENRICH_FIXTURE_HELPER:-$PWD/tests/desktop-fixture/quiz_helper.py}"
export HOME="$dir/home" XDG_DATA_HOME="$dir/data" XDG_CONFIG_HOME="$dir/config" XDG_CACHE_HOME="$dir/cache"
export ZENRICH_DATA_DIR="$dir/home/.zenrich" WEBKIT_DISABLE_COMPOSITING_MODE=1
mkdir -p "$HOME" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$ZENRICH_DATA_DIR/archives/legacy"
printf '0.6.3 archive\n' > "$ZENRICH_DATA_DIR/archives/legacy/legacy.txt"
export ZENRICH_FIXTURE_PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
export ZENRICH_FIXTURE_CDN_PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
python3 tests/desktop-fixture/server.py "$ZENRICH_FIXTURE_PORT" "$ZENRICH_FIXTURE_CDN_PORT" >"$dir/server.log" 2>&1 & server=$!
trap 'kill "$server" 2>/dev/null || true; rm -rf "$dir"' EXIT
for i in $(seq 1 30); do curl -fsS "http://127.0.0.1:$ZENRICH_FIXTURE_PORT/home" >/dev/null && break; sleep .1; done
timeout "${ZENRICH_FIXTURE_TIMEOUT:-180s}" xvfb-run -a -s '-screen 0 1440x1000x24' src-tauri/target/debug/zenrich
test "$(cat "$ZENRICH_DATA_DIR/archives/legacy/legacy.txt")" = "0.6.3 archive"
if grep -R -q 'FIXTURE_SIGNED_MARKER' "$ZENRICH_DATA_DIR/archives"; then echo 'Synthetic marker leaked to native archive' >&2; exit 1; fi
if grep -q FIXTURE_REDIRECT_FOLLOWED "$dir/server.log"; then echo 'Fixture redirect was followed' >&2; exit 1; fi
grep -q FIXTURE_CDN_READ "$dir/server.log" || { echo 'CDN attachment was not read' >&2; exit 1; }
if grep -q FIXTURE_CDN_COOKIE "$dir/server.log"; then echo 'Session cookie sent to the CDN' >&2; exit 1; fi
echo 'Fixture legacy archive preserved; synthetic signed marker absent from helper files.'

#!/bin/bash
# Type-check only: compile the macOS code paths (src-tauri for
# aarch64-apple-darwin) on Linux without a macOS SDK. C dependencies are
# replaced by stub tools that write empty objects, so nothing is linked or
# run. It catches Rust compile errors in macOS-only code; behaviour still
# needs a Mac.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"
stubs=$(mktemp -d)
trap 'rm -rf "$stubs"' EXIT
cat > "$stubs/cc" <<'STUB'
#!/bin/sh
out=""; prev=""
for a in "$@"; do [ "$prev" = -o ] && out="$a"; prev="$a"; done
[ -n "$out" ] && : > "$out"
exit 0
STUB
cat > "$stubs/ar" <<'STUB'
#!/bin/sh
for a in "$@"; do case "$a" in *.a) : > "$a"; exit 0;; esac; done
exit 0
STUB
chmod +x "$stubs/cc" "$stubs/ar"
rustup target add aarch64-apple-darwin >/dev/null
CC_aarch64_apple_darwin="$stubs/cc" AR_aarch64_apple_darwin="$stubs/ar" \
  cargo check --locked --target aarch64-apple-darwin --all-targets "$@"

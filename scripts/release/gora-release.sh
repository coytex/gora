#!/usr/bin/env bash
# Run the release CLI on the server host.
#
#   scripts/release/gora-release.sh publish --product desktop-mac-arm64 --channel stable \
#       --version 0.0.114 --build 493 --min-server 0.0.114 --artifact /path/Gora.tar.zst --notes-en "..."
#
# Uses the host's node when there is one, else a throwaway node:22 container
# with the release store and key mounted (the key never leaves the host).
# Build the bundle first: node scripts/release/build-cli.mjs (inside the dev container).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bundle="${GORA_RELEASE_CLI:-$here/../../server-dist/gora-release.cjs}"
[ -f "$bundle" ] || { echo "gora-release: $bundle missing; run: node scripts/release/build-cli.mjs" >&2; exit 2; }
export GORA_RELEASES_DIR="${GORA_RELEASES_DIR:-/srv/gora/profile/releases}"
export GORA_RELEASE_KEY="${GORA_RELEASE_KEY:-/root/.gora-release/ed25519}"
if command -v node >/dev/null 2>&1; then exec node "$bundle" "$@"; fi
# A missing store is created for the owner of its parent (the server's profile), not for root: the CLI becomes the
# store's owner before it writes anything (src/server/release-privileges.ts).
if [ ! -d "$GORA_RELEASES_DIR" ]; then mkdir -p "$GORA_RELEASES_DIR"; chown --reference="$(dirname "$GORA_RELEASES_DIR")" "$GORA_RELEASES_DIR" 2>/dev/null || true; fi
keymode=":ro"; [ "${1:-}" = keygen ] && keymode=""
mounts=(-v "$bundle:/cli/gora-release.cjs:ro" -v "$GORA_RELEASES_DIR:$GORA_RELEASES_DIR" -v "$(dirname "$GORA_RELEASE_KEY"):$(dirname "$GORA_RELEASE_KEY")${keymode}")
# Artifacts passed by absolute path are mounted read-only next to the store.
for arg in "$@"; do case "$arg" in /*) [ -f "$arg" ] && mounts+=(-v "$arg:$arg:ro");; esac; done
exec docker run --rm -u 0 "${mounts[@]}" -e GORA_RELEASES_DIR -e GORA_RELEASE_KEY node:22-bookworm-slim node /cli/gora-release.cjs "$@"

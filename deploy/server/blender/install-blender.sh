#!/usr/bin/env bash
# Install headless Blender (LTS, Linux x64, CPU only) on the Gora profile volume.
#
#   deploy/server/blender/install-blender.sh            # as root on the host
#
# Everything lands under <profile>/tools/blender, which the running gora-server
# container already mounts, so no restart or redeploy is needed:
#   <tools>/<version>/blender     the official tarball, sha256-verified
#   <tools>/current -> <version>  the stable path the Blender MCP uses
#   <tools>/libs-bookworm/        libsm6/libice6 from Debian bookworm (until the image has them)
# Downloads come only from download.blender.org (checksum from the same site's
# .sha256 file, pinned below) and deb.debian.org (hash chain, see fetch-libs.py).
set -euo pipefail

VERSION="${BLENDER_VERSION:-5.2.4}"
SERIES="${VERSION%.*}"
# SHA-256 of blender-5.2.4-linux-x64.tar.xz, as published in blender-5.2.4.sha256.
SHA256="${BLENDER_SHA256:-2fd14c50987426897ba60237ee996edf2b4151f4b1a72a460ca20be58c1d2d86}"
TOOLS="${GORA_BLENDER_TOOLS:-/srv/gora/profile/tools/blender}"
OWNER="${GORA_BLENDER_OWNER:-gora:gora}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARCHIVE="blender-${VERSION}-linux-x64.tar.xz"

mkdir -p "$TOOLS"
work="$(mktemp -d "$TOOLS/_dl-XXXXXX")"
trap 'rm -rf "$work"' EXIT

if [ ! -x "$TOOLS/$VERSION/blender" ]; then
  echo "downloading $ARCHIVE"
  nice -n 15 curl --fail --silent --show-error --location -o "$work/$ARCHIVE" "https://download.blender.org/release/Blender${SERIES}/${ARCHIVE}"
  echo "${SHA256}  ${ARCHIVE}" > "$work/check.sha256"
  (cd "$work" && sha256sum --check --strict check.sha256)
  mkdir -p "$TOOLS/$VERSION"
  nice -n 15 tar -xJf "$work/$ARCHIVE" -C "$TOOLS/$VERSION" --strip-components=1
fi
ln -sfn "$VERSION" "$TOOLS/current"
GORA_BLENDER_TOOLS="$TOOLS" python3 "$HERE/fetch-libs.py"
chown -R "$OWNER" "$TOOLS"

echo "installed: $TOOLS/current -> $VERSION"
LD_LIBRARY_PATH="$TOOLS/libs-bookworm" "$TOOLS/current/blender" -b --factory-startup --version | head -2

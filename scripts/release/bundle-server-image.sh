#!/usr/bin/env bash
# Put the Gora server image into the desktop build, so the installer (first-run wizard or Settings) has an image with no
# registry, no connected server and no environment variables:  resources/server-image/gora-server.tar.gz  ->  packaged
# as <resources>/server-image/ (package.json build.extraResources) -> read by readInstallerConfig / bundledImageSource.
#
#   scripts/release/bundle-server-image.sh [IMAGE]        IMAGE defaults to $GORA_SERVER_IMAGE or the running gora-server's image
#   scripts/release/bundle-server-image.sh --file FILE    use a `docker save` file (.tar or .tar.gz) made elsewhere
#
# Run it on a machine that has the image (the server), copy the result next to the Mac checkout, then build as usual.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dest="$here/../../resources/server-image"
mkdir -p "$dest"
if [ "${1:-}" = "--file" ]; then
  file="${2:?usage: bundle-server-image.sh --file FILE}"
  case "$file" in *.tar.gz|*.tgz) cp "$file" "$dest/gora-server.tar.gz";; *.tar) gzip -1 -c "$file" > "$dest/gora-server.tar.gz";; *) echo "bundle-server-image: expected .tar or .tar.gz" >&2; exit 2;; esac
else
  image="${1:-${GORA_SERVER_IMAGE:-}}"
  [ -n "$image" ] || image="$(docker ps --filter name=gora-server --format '{{.Image}}' | head -1)"
  [ -n "$image" ] || { echo "bundle-server-image: no image given and no running gora-server found" >&2; exit 2; }
  echo "+ docker save $image | gzip -1 > $dest/gora-server.tar.gz"
  docker save "$image" | gzip -1 > "$dest/gora-server.tar.gz.part"
  mv "$dest/gora-server.tar.gz.part" "$dest/gora-server.tar.gz"
fi
ls -lh "$dest/gora-server.tar.gz"

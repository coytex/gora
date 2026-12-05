#!/usr/bin/env bash
#
# One-time helper for a server that already has the emulator image in its ROOT Docker (the QA stand of this project): copies it into
# the agent's rootless Docker so the Settings page shows «Установлено» without building or downloading the image again.
# The generic path (any other server) is the «Установить» button in Settings -> ИИ -> Эмулятор телефона, which builds the image from
# deploy/mobile-emulator/Dockerfile in the rootless Docker. Run as root on the server:
#   deploy/mobile-emulator/import-local.sh [image]
set -euo pipefail
IMAGE="${1:-gora-android-ui35:20261017}"
SOCK="${GORA_AGENT_DOCKER_SOCK:-/srv/gora/profile/docker/docker.sock}"
[ -S "$SOCK" ] || { echo "agent Docker socket not found: $SOCK" >&2; exit 1; }
docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "image $IMAGE is not in the root Docker" >&2; exit 1; }
DOCKER_HOST="unix://$SOCK" docker image inspect "$IMAGE" >/dev/null 2>&1 && { echo "already in the agent Docker: $IMAGE"; exit 0; }
docker save "$IMAGE" | DOCKER_HOST="unix://$SOCK" docker load
# The 7-day image reaper keeps images that carry this label.
printf 'FROM %s\nLABEL gora.keep=true\n' "$IMAGE" | DOCKER_HOST="unix://$SOCK" docker build -t "$IMAGE" -
echo "imported $IMAGE into the agent Docker"

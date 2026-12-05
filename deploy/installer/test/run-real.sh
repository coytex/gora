#!/usr/bin/env bash
# Real-host test of the installer engine against a disposable Debian container with sshd (password, key, sudo user).
# Run on a Gora development host (it needs docker and the gora-dev container, see deploy/dev/dev.sh):
#   deploy/installer/test/run-real.sh <worktree> [base-image]
# Starts the container, copies the worktree into gora-dev, runs the vitest integration test against it,
# then deletes the container, the image and every temporary file. The passwords are random and only live here.
set -euo pipefail
WT="$(cd "${1:?worktree path}" && pwd)"
BASE="${2:-debian:12}"
TAG="gora-installer-test:$(date +%s)"
NAME="gora-installer-test-$$"
WORK="$(mktemp -d)"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; docker rmi "$TAG" >/dev/null 2>&1 || true; docker exec gora-dev rm -rf /tmp/real-harness "/tmp/wt-installer-real" >/dev/null 2>&1 || true; rm -rf "$WORK"; echo "cleaned up $NAME"; }
trap cleanup EXIT

ssh-keygen -q -t ed25519 -N "" -f "$WORK/harness" -C gora-installer-harness
ROOT_PW="$(head -c 24 /dev/urandom | base64 | tr -d '=+/' | cut -c1-20)"
USER_PW="$(head -c 24 /dev/urandom | base64 | tr -d '=+/' | cut -c1-20)"
docker build -q --build-arg "BASE=$BASE" -t "$TAG" "$WT/deploy/installer/test" >/dev/null
docker run -d --name "$NAME" --memory 2g -e ROOT_PASSWORD="$ROOT_PW" -e USER_PASSWORD="$USER_PW" -e HARNESS_PUBKEY="$(cat "$WORK/harness.pub")" "$TAG" >/dev/null
IP="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$NAME")"
for i in $(seq 1 30); do docker exec "$NAME" sh -c 'ss -ltn | grep -q :2222' 2>/dev/null && break; sleep 1; done

docker exec gora-dev rm -rf /tmp/wt-installer-real /tmp/real-harness
docker exec gora-dev mkdir -p /tmp/wt-installer-real /tmp/real-harness
(cd "$WT" && tar --exclude=node_modules --exclude=.git --exclude=out --exclude=server-dist -cf - .) | docker exec -i gora-dev tar -xf - -C /tmp/wt-installer-real
docker exec gora-dev ln -sfn ${GORA_CHECKOUT:-/srv/gora/checkout}/node_modules /tmp/wt-installer-real/node_modules
docker cp "$WORK/harness" gora-dev:/tmp/real-harness/key
docker exec -u 0 gora-dev chown -R gora /tmp/real-harness /tmp/wt-installer-real
docker exec gora-dev chmod 600 /tmp/real-harness/key
echo "container $NAME at $IP:2222"
docker exec -u gora -w /tmp/wt-installer-real \
  -e GORA_REAL_HOST="$IP" -e GORA_REAL_PORT=2222 -e GORA_REAL_ROOT_PASSWORD="$ROOT_PW" -e GORA_REAL_USER_PASSWORD="$USER_PW" \
  -e GORA_REAL_HARNESS_KEY=/tmp/real-harness/key -e GORA_REAL_CONTAINER="$NAME" \
  gora-dev bash -lc "node scripts/test.mjs src/main/lib/server-installer/__tests__/real-host.integration.test.ts" || RC=$?
# Container-side evidence for the report (no secrets): what the shims saw.
docker exec "$NAME" sh -c 'echo "--- docker shim calls"; cat /var/log/shim-docker.log 2>/dev/null | cut -c1-120 | tail -20' || true
exit "${RC:-0}"

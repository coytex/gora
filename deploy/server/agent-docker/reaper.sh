#!/usr/bin/env bash
# Cleans up after agents on the rootless Docker of user gora (the daemon agents in gora-server use).
# - stops containers running longer than TTL (default 24 h) unless labelled gora.keep=true;
# - removes stopped containers older than 72 h, unused images older than 7 days (except labelled gora.keep=true; agents must not rely on an old base image staying), build cache older than 72 h;
# - never removes volumes (they may hold data an agent still needs).
# DRY_RUN=1 only prints what it would do.
set -uo pipefail
export DOCKER_HOST="unix:///run/user/$(id -u)/docker.sock"
TTL_HOURS="${GORA_AGENT_TTL_HOURS:-24}"
DRY="${DRY_RUN:-0}"
now=$(date +%s)
run() { if [ "$DRY" = 1 ]; then echo "would: $*"; else "$@"; fi; }

docker ps -q | while read -r id; do
  [ -n "$id" ] || continue
  keep=$(docker inspect -f '{{index .Config.Labels "gora.keep"}}' "$id" 2>/dev/null)
  [ "$keep" = "true" ] && continue
  started=$(docker inspect -f '{{.State.StartedAt}}' "$id" 2>/dev/null) || continue
  age=$(( (now - $(date -d "$started" +%s)) / 3600 ))
  if [ "$age" -ge "$TTL_HOURS" ]; then
    name=$(docker inspect -f '{{.Name}}' "$id")
    echo "stopping $name (running ${age} h)"
    run docker stop -t 20 "$id" >/dev/null
  fi
done

run docker container prune -f --filter "until=72h" >/dev/null
run docker image prune -af --filter "until=168h" --filter "label!=gora.keep=true" >/dev/null
run docker builder prune -af --filter "until=72h" >/dev/null
echo "reaper done: $(docker ps -q | wc -l) running, $(docker ps -aq | wc -l) total"

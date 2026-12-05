# Studio engines (server)

The Gora server runs Studio's local models in the **rootless agent Docker** (the daemon of the `gora` user, see
`deploy/server/agent-docker`). Gora starts, stops and removes these containers itself; there is nothing to run by hand.
The code is `src/main/lib/studio/engines/`, the local adapter `src/main/lib/studio/adapters/local.ts`.

## Engines

| Engine | What | Image | API |
|---|---|---|---|
| `voice-server` | The existing `gora-speech` sidecar, **attached read-only** (`GORA_VOICE_LOCAL_URL`). Never started, stopped, restarted or modified; it also serves dictation. | none | OpenAI audio |
| `speaches` | faster-whisper (transcripts), Piper and Kokoro (speech). Same image digest as the sidecar. | `ghcr.io/speaches-ai/speaches@sha256:21e3df06...` (pinned) | OpenAI audio |
| `sdcpp` | stable-diffusion.cpp `sd-server` for images (FLUX.2 klein 4B Q4_0, SD 1.5 Q8_0). One resident model at a time. | built by Gora from the pinned release zip, `sdcpp/Dockerfile` | native async `/sdcpp/v1` |

The catalogue (models, voices, licences, sizes, speeds, sha256) is data: `engines/catalog-data.ts`. Figures come from measured runs on a reference server.

## Where things live

Everything is under `<profile>/studio-engines/<engine>/`:

- `models/` (sd.cpp model folders, mounted read-only), `hf/` (speaches' Hugging Face cache, the only writable mount)
- `secret/key`: the engine's API key, 32 random bytes as hex, mode 0400. It is mounted read-only into the container at `/run/key`.
  It is never in the environment or the argv, so `docker inspect` does not show it. speaches only reads `API_KEY` from the
  environment, so its entrypoint is `sh -c 'API_KEY=$(cat /run/key) exec uvicorn ...'`; sd-server has `--api-key-file`.
- `_staging/` (next to the engines): large engine answers (over 10 MB) wait here until Gora moves them into the asset store.

The folder must resolve below the profile and never to `/srv/models` or `/opt/llm`; every bind-mount source is checked again
when the `docker run` argv is built.

## The container

`docker run -d --name gora-se-<engine>` (`gora-se-qa-<engine>` on a QA stand, so both can share one rootless daemon), with:

- labels `gora.studio-engine=<id>`, `gora.studio-env=<prod|qa>`, `gora.keep=true` (the 24 h reaper skips it) and
  `gora.studio-hash=<hash of the settings>`
- `--memory N --memory-swap N`, `--cpus <threads>` when the daemon enforces CPU limits (probed with `docker info`),
  `--cpu-shares 256`, `--pids-limit 512`
- `--cap-drop ALL --security-opt no-new-privileges --user 0:0`
- `-p 172.21.0.1:<port>:<inner>` (the agent Docker address only; ports from the top of `GORA_AGENT_DOCKER_PORTS`, below the
  local LLMs' ports)
- **no `--restart` policy**: an idle stop stays stopped; Gora starts the container on demand

`--user 0:0` is the rootless-Docker answer to bind-mount ownership: container root is the unprivileged `gora` of the host, so
the 0400 key file is readable and the cache is writable, while uid 1000 would map to a sub-uid that `gora` cannot chown to.
Verified with `--cap-drop ALL --read-only` (spike, 2026-11-28). `--read-only` is not used for the engines themselves: it was
not tested with speaches or sd-server.

## Limits and CPU

Defaults: speaches 8 GB and **4 threads** (as fast as 8 for Whisper, gentler on the local LLMs, see the spike), idle stop after
15 min; sd.cpp 12 GB and 8 threads, idle stop after 10 min. The owner can change them (`engineSetLimits`); a change recreates
the container (refused while a job holds the engine). Install preflight keeps 16 GB RAM free after the engine's cap and 50 GB
of disk free, and all engine data under the disk budget (60 GB, adjustable).

## Integrity

- sd.cpp model files and the release zip are verified by sha256; a file that differs is deleted (one automatic re-download,
  then a failure).
- speaches downloads its own models (`POST /v1/models/{id}`); Gora can only check the size, not a sha256. The UI says so.

## Restart and repair

`reconcile()` runs at startup and every 10 min: it marks installs that were in flight as errors (downloads resume on retry),
and recreates a container whose limits, mounts, port, capabilities, image or labels differ from what Gora created. An idle,
stopped container stays stopped. If Gora restarts during a local job, the engine is restarted before the job is re-queued
(`onRestartInterrupted`), so the orphaned computation does not slow the retry. The attached `voice-server` is never restarted.

## Honest limits

Agents that hold the rootless Docker socket can still inspect, exec or stop these containers; the key keeps other users and
other containers out, and `reconcile` repairs drift. `auth-proxy.ts` (nginx in the engine's network namespace) exists for an
engine without key support and is not used by either engine in wave 1.

## Proof on the QA stand

`scripts/studio-engines-e2e.ts` (see its header) installs speaches, checks the container, makes and transcribes a Russian
paragraph, checks the idle stop and removal. `--image` adds the 5 GB sd.cpp install.

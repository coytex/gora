# Blender MCP

A Gora-owned stdio MCP server (`server-dist/blender-mcp.cjs`, built by `scripts/build-server.mjs`)
that drives a headless Blender (CPU only) for every agent engine. Gora adds it to the built-in
servers (`builtin-servers.ts`, `resolveBlenderServer`) when both the script and the Blender install
exist; `builtin-policy.ts` applies Gora's MCP policy (Settings → MCP → blender → where it works).
Default: on for every project; "selected projects" with none ticked turns it off. The stored
owner config (`~/.claude.json`, `~/.cursor/mcp.json`) is never touched.

## Where things live

| What | Where |
|---|---|
| Blender install | `<profile>/tools/blender/<version>`, `current` symlink, `libs-bookworm/` (`deploy/server/blender/install-blender.sh`) |
| Working scene | `<project>/blender/<scene>.blend` (default `scene`), saved after every change |
| Previews | `<project>/blender/previews/<scene>-<time>.png` (newest 40 kept) |
| Exports | `<project>/blender/exports/<name>.glb` (+ fbx/obj/stl/usd) |
| Final renders | `<project>/blender/renders/<job>/frames/`, job records in `<project>/blender/jobs/` |

## Design

- One Blender process per scene (at most two live), kept between calls: a call costs ~15 ms instead
  of ~310 ms for a fresh process. Idle for 5 minutes → stopped; the next call restarts it from the saved file.
- The bridge (`bridge-py.ts`) runs inside Blender: line JSON on stdin, sentinel-prefixed JSON replies on stdout.
- A timeout, a cancelled call or a crash kills the process; nothing is lost beyond the call in flight
  (a failing `run_python` reverts the scene to the last save).
- Renders (`render_preview`, `render_final`) take one of `GORA_BLENDER_MAX_RENDERS` (default 2) cross-process slots
  (`<tools>/slots`), so parallel chats cannot saturate the shared CPU. Blender runs niced (+10).
- `render_final` is a background job on a snapshot of the scene with caps (samples, size, frames, seconds). It is run by a
  detached runner (`blender-mcp.cjs --run-job <id>`), so it outlives the MCP process: a Claude turn ends, the MCP stops,
  the render goes on, and `render_job` in any later session reads its record (`<project>/blender/jobs/<id>.json`). A record
  whose runner is gone is reported as failed. The Blender child runs under a shell wrapper that applies the time cap and kills
  Blender if its runner disappears (no orphans after a SIGKILL), with core dumps off.
- Sessions in one project share a scene file: mutating calls take a per-scene lock file (`<tools>/slots/scene-*.lock`) and every
  call reloads the .blend first if another session saved it meanwhile, so no session's change is lost. (Unsaved in-memory
  changes, `save: false`, are dropped by such a reload.)
- Machine-wide limits: `GORA_BLENDER_MAX_RENDERS` render slots (default 2), `GORA_BLENDER_MAX_PROCESSES` live scene Blenders (default 6),
  `render_preview` waits `GORA_BLENDER_SLOT_WAIT_SECONDS` (default 10) for a slot, then answers busy.
- `<project>/blender/.gitignore` (written once) hides jobs, previews, `*.blend1` and core files from git. Blender's temp folders go to a scratch
  folder that is swept of old entries at start.
- Preview uses Cycles on the CPU (EEVEE and Workbench need a GPU/EGL and are not available).

## Safety

- File arguments (`import_model`, `export_model`) are canonicalised (symlinks resolved; a dangling symlink is refused) and must stay in the
  project folder (write) or the project and tools folders (read); scene and output names are plain stems.
- `run_python` is arbitrary Python in Blender, as powerful as an agent shell: it runs as the same OS user as the
  agent's shell and can read and write anything that shell can. It is time-limited, not sandboxed.
- The Blender child gets a minimal environment (no inherited secrets) and runs with core dumps off.
- In Claude's plan mode only `scene_info`, `list_outputs` and `render_job` (not cancel) are allowed (`engines/claude/approvals.ts`).

## Try it without a chat

```
node scripts/build-server.mjs
docker exec -u 999:995 gora-server node <repo>/scripts/blender-mcp-e2e.mjs
```

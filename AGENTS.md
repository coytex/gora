# AGENTS.md

Instructions for coding agents (and people) who change this repository. Humans: [CONTRIBUTING.md](CONTRIBUTING.md) has
the long version. Follow it as well.

## What this repo is

Gora: an Electron desktop app, a headless Node server and shared code, written in TypeScript. Licence: AGPL-3.0-only.
npm is the only package manager.

## Layout

| Path | What |
|---|---|
| `src/main` | Electron main process: database, runs, agents, services |
| `src/preload` | Preload bridge |
| `src/renderer` | React UI (Tailwind, Radix, Jotai/Zustand, React Query) |
| `src/server` | Headless server entry and server-only code |
| `src/shared` | Types and logic shared by main, renderer, server, web |
| `src/web` | Web client |
| `packages/gora-cli` | `gora` command line tool |
| `deploy/` | Docker and deploy files for the server and sidecars |
| `drizzle/` | SQL migrations (generated, committed) |
| `scripts/` | Build and test scripts |

## Commands

```bash
npm install            # postinstall rebuilds native modules for Electron and applies patches
npm run dev            # development
npm test [paths]       # vitest on Electron's Node; always use this, never bare vitest
npm run typecheck      # tsc
npm run build          # electron-vite build
npm run build:server   # server bundle in server-dist/
npm run db:generate    # new migration after a schema change
```

Run the tests for the area you touched, then the type check. The type check has a baseline of existing errors; do not
raise the count. Report honestly what you ran and what failed.

## Rules

- Make the smallest change that solves the task. Match surrounding style. No drive-by reformatting or refactors.
- Do not commit, push, tag or open pull requests unless the person asked you to.
- Never write secrets, tokens, keys, passwords or `.env` files into the repo. Keep private notes and agent working
  files out of git (`.claude/*-harness/`, `private/`, `.pairing/` are ignored).
- Use invented data in tests and fixtures: Northwind, Contour Studio, `example.com`, `*.example`, documentation
  address ranges. Never real names, real hostnames, IP addresses, or paths of the machine you run on.
- Do not add telemetry or any call to a service the user did not configure.
- Do not add dependencies with GPL, AGPL, SSPL or non-commercial licences. Prefer none; permissive only.
- New source files get the SPDX header (see CONTRIBUTING.md). Do not remove existing copyright or licence notices;
  files derived from the upstream project must keep theirs.
- Do not touch `LICENSE`, `NOTICE`, `CLA.md`, `COMMERCIAL.md` or `.github/workflows/cla.yml` unless asked.
- Database: change the schema in `src/main/lib/db/schema/`, then generate a migration. Do not hand-edit migrations
  that were released.
- The repository has no hosted backend. Do not hard-code hostnames; read them from configuration or environment.
- User-visible text lives in the i18n resources; add keys for every shipped language you touch.

## Pull requests

Branch, small commits (`type(scope): summary`, signed off with `-s`), tests with the change, CHANGELOG line for
user-visible changes. Outside contributors must have signed the CLA.

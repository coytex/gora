# AGENTS.md

Instructions for coding agents (and people) who change this repository. See [CONTRIBUTING.md](../CONTRIBUTING.md) for
the long version.

## What this repo is

Gora Mobile: the Android client of Gora, in the `android/` directory of the Gora repository (run every command below from that directory). React Native 0.87 (TypeScript, Hermes, new architecture) plus native Android
code. Licence AGPL-3.0-only. npm is the package manager.

## Layout

| Path | What |
|---|---|
| `App.tsx`, `src/nav.tsx` | App shell and navigation |
| `src/ui.tsx`, `src/theme.ts`, `src/components/` | UI kit and theme |
| `src/gora/` | Server layer: native bridge, contracts, pairing, session, chat, projects |
| `src/screens/` | Screens |
| `android/` (inside this directory) | Native Android project (tunnel, Keystore key, pairing) |
| `preview/` | Web preview with fixtures (react-native-web) |
| `__tests__/` | Jest tests |
| `scripts/` | Build scripts |

## Commands

```bash
npm ci
npm test               # jest
npm run typecheck      # tsc --noEmit
npm run lint
npm run build:apk      # debug APK (app-universal-debug.apk); needs GORA_ENROLL_KEY pointing at a key file (generate your own, never commit it)
npm run preview:ui     # web preview with demo fixtures
```

Run tests and the type check for what you changed and report honestly what you ran.

## Rules

- Smallest change that solves the task; match the surrounding style; no drive-by refactors.
- Do not commit, push, tag or open pull requests unless asked.
- No secrets, keys, keystores, tokens or `.env` files in the repo. Anything embedded in the APK or `BuildConfig` is
  public: do not add new embedded secrets.
- Invented data only in tests, fixtures and the web preview: Northwind, Contour Studio, `example.com`, `*.example`.
  No real names, hostnames, IP addresses or local paths.
- No telemetry; no calls to services the user did not configure.
- Permissive dependencies only (no GPL, AGPL, SSPL, non-commercial). Keep NOTICE up to date for new third-party code.
- New source files get the SPDX header. Never remove existing licence or copyright notices.
- Do not touch `LICENSE`, `NOTICE`, `CLA.md`, `COMMERCIAL.md` or `.github/workflows/cla.yml` unless asked.
- User-visible text: update every shipped language file you touch.

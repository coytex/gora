/**
 * Runtime host contract (server-runtime slice S1: paths and resources only).
 *
 * Shared domain code must not import `electron` for paths, packaging state or
 * bundled resources. It asks the installed runtime instead (see `./index.ts`),
 * which lets the same code run in the Electron main process, in a headless
 * Node server and in vitest.
 *
 * SecretStore (S2), EventSink (S3), NativeOps (S4) and Lifecycle (S5) are the
 * other parts of `Runtime` below.
 */

import type { EventSink } from "./events"
import type { Lifecycle } from "./lifecycle"
import type { NativeOps } from "./native"
import type { SecretStore } from "./secret-store"

export interface RuntimePaths {
  /** Electron: app.getPath("userData"); server: the --profile directory. */
  profileRoot: string
  /** Alias of `profileRoot` (existing call sites say "userData"). */
  userData: string
  /** `${profileRoot}/data` (agents.db, *.bin). */
  data: string
  /** `${profileRoot}/logs`. */
  logs: string
  /** `${profileRoot}/claude-sessions`. */
  claudeSessions: string
  /** `${profileRoot}/assets`. */
  assets: string
  /** `${profileRoot}/staging`. */
  staging: string
  /** `${profileRoot}/trash`. */
  trash: string
  /** Home directory of the runtime user. */
  home: string
  /** Electron: Gora / Gora Dev / gora-desktop under appData; server: []. */
  legacyProfileRoots: readonly string[]
}

export interface RuntimeResources {
  /** drizzle/ (dev) | resources/migrations (packaged) | server-dist/migrations. */
  migrationsDir: string
  /** Bundled claude/codex binaries for this platform. */
  binDir: string
  /** Electron: app.getAppPath(); server: dirname(bundle). */
  appRoot: string
}

export interface RuntimeHost {
  kind: "electron" | "node-server" | "test"
  paths: RuntimePaths
  resources: RuntimeResources
  isPackaged: boolean
  version: string
  /** Random per process; used in the lease row. */
  instanceId: string
  /** How to launch a child process under this runtime's Node. */
  nodeLauncher(): { command: string; env: Record<string, string> }
}

/** The process-wide runtime: host, secrets, events, native, lifecycle. */
export interface Runtime {
  host: RuntimeHost
  secrets: SecretStore
  events: EventSink
  native: NativeOps
  lifecycle: Lifecycle
}

import { app } from "electron"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import type { LifecycleController } from "../lifecycle"
import type { Runtime, RuntimeHost, RuntimePaths, RuntimeResources } from "../types"
import { createElectronEventSink } from "./events"
import { createElectronLifecycle } from "./lifecycle"
import { createElectronNativeOps } from "./native"
import { createElectronSecretStore } from "./secrets"

/**
 * Electron implementation of RuntimeHost. Every value is resolved lazily
 * (getters) because `app.setPath("userData", ...)` runs at the top of
 * `src/main/index.ts` and tests/dev profiles may change it, so each lookup
 * must reproduce exactly what the former direct `app.*` call returned.
 */
export function createElectronRuntimeHost(): RuntimeHost {
  const paths: RuntimePaths = {
    get profileRoot() {
      return app.getPath("userData")
    },
    get userData() {
      return app.getPath("userData")
    },
    get data() {
      return join(app.getPath("userData"), "data")
    },
    get logs() {
      return join(app.getPath("userData"), "logs")
    },
    get claudeSessions() {
      return join(app.getPath("userData"), "claude-sessions")
    },
    get assets() {
      return join(app.getPath("userData"), "assets")
    },
    get staging() {
      return join(app.getPath("userData"), "staging")
    },
    get trash() {
      return join(app.getPath("userData"), "trash")
    },
    get home() {
      return app.getPath("home")
    },
    get legacyProfileRoots() {
      return ["Gora", "Gora Dev", "gora-desktop"].map((name) =>
        join(app.getPath("appData"), name),
      )
    },
  }

  const resources: RuntimeResources = {
    get migrationsDir() {
      // Production: migrations bundled in resources.
      if (app.isPackaged) return join(process.resourcesPath, "migrations")
      // Development: the bundle is out/main/index.js, so ../../drizzle is the repo's drizzle/.
      return join(__dirname, "../../drizzle")
    },
    get binDir() {
      // Production: {resourcesPath}/bin/{claude,codex}
      if (app.isPackaged) return join(process.resourcesPath, "bin")
      // Development: {appPath}/resources/bin/{platform}-{arch}/{claude,codex}
      return join(
        app.getAppPath(),
        "resources",
        "bin",
        `${process.platform}-${process.arch}`,
      )
    },
    get appRoot() {
      return app.getAppPath()
    },
  }

  const instanceId = randomUUID()

  return {
    kind: "electron",
    paths,
    resources,
    get isPackaged() {
      return app.isPackaged
    },
    get version() {
      return app.getVersion()
    },
    instanceId,
    nodeLauncher() {
      // Electron's own Node runtime runs the script when ELECTRON_RUN_AS_NODE is set.
      return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } }
    },
  }
}

/** The Electron runtime; the composition root keeps the lifecycle controller to drain shutdown steps. */
export interface ElectronRuntime extends Runtime {
  lifecycle: LifecycleController
}

export function createElectronRuntime(): ElectronRuntime {
  return {
    host: createElectronRuntimeHost(),
    secrets: createElectronSecretStore(),
    events: createElectronEventSink(),
    native: createElectronNativeOps(),
    lifecycle: createElectronLifecycle(),
  }
}

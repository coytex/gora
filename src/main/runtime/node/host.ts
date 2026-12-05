import { randomUUID } from "node:crypto"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import type { RuntimeHost, RuntimePaths, RuntimeResources } from "../types"

export interface NodeRuntimeHostOptions {
  /** The `--profile` directory: every profile path derives from it. */
  profileRoot: string
  /**
   * Directory of the server bundle. Default: this module's directory, which
   * is `server-dist/` once bundled; tests and dev runs pass it explicitly.
   */
  appRoot?: string
  /** Default `${appRoot}/migrations` (copied from drizzle/ by scripts/build-server.mjs). */
  migrationsDir?: string
  /** Default `${appRoot}/bin` (claude binary for this platform). */
  binDir?: string
  /** Default: `GORA_SERVER_VERSION` injected at build time, else "0.0.0-dev". */
  version?: string
  /** Default `os.homedir()` of the service user. */
  home?: string
}

/**
 * Headless RuntimeHost. Paths derive from the profile root exactly like the
 * Electron host derives them from `userData`, so `${profile}/data/agents.db`
 * and friends land in the same relative places on both runtimes.
 */
export function createNodeRuntimeHost(options: NodeRuntimeHostOptions): RuntimeHost {
  const profileRoot = resolve(options.profileRoot)
  const appRoot = resolve(options.appRoot ?? __dirname)

  const paths: RuntimePaths = {
    profileRoot,
    userData: profileRoot,
    data: join(profileRoot, "data"),
    logs: join(profileRoot, "logs"),
    claudeSessions: join(profileRoot, "claude-sessions"),
    assets: join(profileRoot, "assets"),
    staging: join(profileRoot, "staging"),
    trash: join(profileRoot, "trash"),
    home: options.home ?? homedir(),
    legacyProfileRoots: [],
  }

  const resources: RuntimeResources = {
    migrationsDir: options.migrationsDir ?? join(appRoot, "migrations"),
    binDir: options.binDir ?? join(appRoot, "bin"),
    appRoot,
  }

  return {
    kind: "node-server",
    paths,
    resources,
    isPackaged: true,
    version: options.version ?? process.env.GORA_SERVER_VERSION ?? "0.0.0-dev",
    instanceId: randomUUID(),
    nodeLauncher() {
      // Running the server under Electron-as-Node on a developer Mac
      // (`ELECTRON_RUN_AS_NODE=1 electron server.cjs`) means process.execPath
      // is Electron and children need the same flag; under real Node nothing.
      const env: Record<string, string> = process.versions.electron
        ? { ELECTRON_RUN_AS_NODE: "1" }
        : {}
      return { command: process.execPath, env }
    },
  }
}

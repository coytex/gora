/**
 * Demo mode (`GORA_DEMO=1`): re-home the whole process before anything reads
 * the home directory. The demo runs as the owner's macOS user with the
 * owner's HOME, and every agent-config path (`~/.claude`, `~/.claude.json`,
 * `~/.agents`, `~/.codex`, ssh keys, `~/workspaces`) is built from
 * `os.homedir()`, so without this the demo's Settings would list and edit the
 * owner's real skills, commands, agents and MCP servers.
 *
 * `HOME` (and `USERPROFILE`) become `<userData>/demo-home`, Electron's "home"
 * path follows, and the variables that point agent config somewhere else
 * (CLAUDE_CONFIG_DIR, CODEX_HOME, XDG_*) are dropped so they fall back under
 * the new HOME. Child processes inherit it.
 *
 * This module must stay the FIRST import of src/main/index.ts (ES import
 * order is kept by the bundle) and must import nothing that reads the home
 * directory. With the flag off it does nothing.
 */
import { existsSync, lstatSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { app } from "electron"
import { DEMO_MODE_ENV } from "../../../shared/demo-mode"
import { resolveGoraUserDataPath } from "../../user-data-path"

export const DEMO_HOME_DIR = "demo-home"

/** Variables that would send agent config outside the demo HOME. */
export const DEMO_DROPPED_HOME_ENV = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
] as const

/**
 * Re-home `env` under `<userData>/demo-home` when it carries GORA_DEMO=1.
 * Returns the demo HOME, or null (and leaves `env` alone) otherwise.
 */
export function applyDemoHome(
  env: NodeJS.ProcessEnv,
  userDataPath: () => string,
  makeDir: (path: string) => void = (path) => { mkdirSync(path, { recursive: true }) },
): string | null {
  if (env[DEMO_MODE_ENV] !== "1") return null
  const home = join(userDataPath(), DEMO_HOME_DIR)
  makeDir(home)
  env.HOME = home
  env.USERPROFILE = home
  for (const name of DEMO_DROPPED_HOME_ENV) delete env[name]
  return home
}

/** userData exactly as src/main/index.ts resolves it right after this module. */
function startupUserDataPath(appData: string): string {
  if (process.env.GORA_USER_DATA_DIR) return process.env.GORA_USER_DATA_DIR
  if (process.env.ELECTRON_RENDERER_URL) return join(appData, "Gora Dev")
  return resolveGoraUserDataPath({
    appDataPath: appData,
    exists: existsSync,
    isSymbolicLink: (candidatePath) => {
      try {
        return lstatSync(candidatePath).isSymbolicLink()
      } catch {
        return false
      }
    },
  })
}

if (process.env[DEMO_MODE_ENV] === "1") {
  // Read before HOME changes, and pinned below, so the profile location the
  // rest of startup derives from appData stays where it was.
  const appData = app.getPath("appData")
  const demoHome = applyDemoHome(process.env, () => startupUserDataPath(appData))
  if (demoHome) {
    app.setPath("home", demoHome)
    app.setPath("appData", appData)
    console.log("[Demo] HOME is", demoHome)
  }
}

/**
 * The server's Chromium runtime, found once and handed to every agent process: the Playwright browser path and the
 * folder of shared libraries the image lacks, so agents do not hunt for the sysroot or write it into every brief.
 * Existing values in the environment are never overridden.
 */
import { delimiter } from "node:path"
import { findBrowser, type BrowserInstall } from "../chat-files/screenshot-tool"

let cached: { key: string; install: BrowserInstall | null } | null = null

function detect(env: NodeJS.ProcessEnv, find: (env: NodeJS.ProcessEnv) => BrowserInstall | null): BrowserInstall | null {
  const key = [env.PLAYWRIGHT_BROWSERS_PATH, env.GORA_CHROMIUM, env.GORA_CHROMIUM_LIBS, env.HOME].join("|")
  if (cached && cached.key === key) return cached.install
  let install: BrowserInstall | null = null
  try {
    install = find(env)
  } catch {
    install = null
  }
  cached = { key, install }
  return install
}

export function clearBrowserRuntimeCache(): void {
  cached = null
}

/** The variables for a browser run; empty when no Chromium is installed here. */
export function browserRuntimeVars(
  env: Record<string, string | undefined> = process.env,
  find: (env: NodeJS.ProcessEnv) => BrowserInstall | null = findBrowser,
): Record<string, string> {
  const install = detect(env as NodeJS.ProcessEnv, find)
  if (!install) return {}
  const out: Record<string, string> = {}
  if (!env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) out.PLAYWRIGHT_CHROMIUM_EXECUTABLE = install.executable
  if (install.libraryPaths.length) {
    const have = (env.LD_LIBRARY_PATH ?? "").split(delimiter).filter(Boolean)
    const missing = install.libraryPaths.filter((dir) => !have.includes(dir))
    if (missing.length) out.LD_LIBRARY_PATH = [...have, ...missing].join(delimiter)
    if (!env.GORA_CHROMIUM_LIBS) out.GORA_CHROMIUM_LIBS = install.libraryPaths[0]
  }
  return out
}

/** `env` plus the browser runtime variables (a copy). Only Linux hosts need it: elsewhere the env is returned as it is. */
export function withBrowserRuntime<T extends Record<string, string | undefined>>(env: T, platform: NodeJS.Platform = process.platform): T {
  if (platform !== "linux") return env
  const vars = browserRuntimeVars(env)
  return Object.keys(vars).length ? { ...env, ...vars } : env
}

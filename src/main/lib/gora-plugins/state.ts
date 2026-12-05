/**
 * Plugins Gora manages itself (installed from the catalog). For these the
 * on/off switch is Gora's: `enabled` says whether Gora feeds the plugin's
 * parts to the engines, and `native` whether Claude Code's own plugin loader
 * is on as well. Native stays off unless the plugin has hooks (hooks only run
 * through Claude Code's loader); otherwise Claude would load every skill,
 * command and server twice.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { randomUUID } from "node:crypto"

export interface ManagedPlugin {
  enabled: boolean
  /** Claude Code's own loader is on for it (hooks). */
  native: boolean
  /** Where it is installed. */
  installPath: string
  /** A plugin installed from a URL or an archive: where it came from (gora-plugins/ext). */
  origin?: { kind: "url" | "zip" | "recommended" | "catalog"; url: string | null; sha256: string; version: string | null; format: string; installedAt: number }
}

export interface PluginState {
  list(): Promise<Record<string, ManagedPlugin>>
  set(source: string, plugin: ManagedPlugin): Promise<void>
  remove(source: string): Promise<void>
}

export function createPluginState(path: string): PluginState {
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task)
    queue = run.catch(() => undefined)
    return run
  }
  const read = async (): Promise<Record<string, ManagedPlugin>> => {
    try {
      const parsed = JSON.parse(await readFile(path, "utf8")) as { plugins?: Record<string, ManagedPlugin> }
      return parsed.plugins && typeof parsed.plugins === "object" ? parsed.plugins : {}
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}
      throw error
    }
  }
  const write = async (plugins: Record<string, ManagedPlugin>) => {
    await mkdir(dirname(path), { recursive: true })
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
    await writeFile(temporary, JSON.stringify({ version: 1, plugins }, null, 2), { mode: 0o600 })
    await rename(temporary, path)
  }
  return {
    list: read,
    set: (source, plugin) => serial(async () => write({ ...(await read()), [source]: plugin })),
    remove: (source) => serial(async () => {
      const plugins = await read()
      if (!(source in plugins)) return
      delete plugins[source]
      await write(plugins)
    }),
  }
}

export const defaultStatePath = (dataDir: string) => process.env.GORA_PLUGIN_STATE?.trim() || join(dataDir, "gora-plugins.json")

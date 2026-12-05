/** Installed plugins of the «Плагины» kind: the folder of each one holds `ext.json` (what the owner saw at install, the overlay, the unsupported list). */
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { EXT_OWNER_PREFIX, extIdOf, extOwner, type ExtCapabilities, type ExtMeta, type Unsupported } from "../../../../shared/plugin-ext"
import { dataDir } from "../singletons"
import { getPluginState } from "../singletons"
import type { ManagedPlugin } from "../state"

export interface ExtInfo {
  meta: Omit<ExtMeta, "iconDataUrl"> & { iconFile: string | null }
  servers: Array<{ name: string; host: string; url: string }>
  unsupported: Unsupported[]
  capabilities: ExtCapabilities
  paidTools: string[]
  ownerOnlyTools?: string[]
  skills: string[]
  sha256: string
}

export const extRoot = () => join(dataDir(), "plugins-ext")

export async function readExtInfo(installPath: string): Promise<ExtInfo | null> {
  try { return JSON.parse(await readFile(join(installPath, "ext.json"), "utf8")) as ExtInfo } catch { return null }
}

export async function iconOf(installPath: string, info: ExtInfo): Promise<string | null> {
  if (!info.meta.iconFile) return null
  try {
    const bytes = await readFile(join(installPath, info.meta.iconFile))
    const mime = info.meta.iconFile.endsWith(".svg") ? "image/svg+xml" : bytes[0] === 0xff ? "image/jpeg" : bytes[0] === 0x52 ? "image/webp" : "image/png"
    return `data:${mime};base64,${bytes.toString("base64")}`
  } catch { return null }
}

export interface InstalledExt { id: string; state: ManagedPlugin; info: ExtInfo }

export async function listInstalledExt(): Promise<InstalledExt[]> {
  const state = await getPluginState().list().catch(() => ({} as Record<string, ManagedPlugin>))
  const out: InstalledExt[] = []
  for (const [source, plugin] of Object.entries(state)) {
    if (!source.startsWith(EXT_OWNER_PREFIX)) continue
    const info = await readExtInfo(plugin.installPath)
    if (info) out.push({ id: extIdOf(source), state: plugin, info })
  }
  return out
}

export async function getInstalledExt(id: string): Promise<InstalledExt | null> {
  const plugin = (await getPluginState().list().catch(() => ({} as Record<string, ManagedPlugin>)))[extOwner(id)]
  if (!plugin) return null
  const info = await readExtInfo(plugin.installPath)
  return info ? { id, state: plugin, info } : null
}

/** The process-wide installer of «Плагины»: the real unpack ports, the asset store for uploads, the design jobs that stop with a plugin. */
import { readFile } from "node:fs/promises"
import { EXT_LIMITS, PLUGIN_ZIP_ASSET_KIND } from "../../../../shared/plugin-ext"
import { getAssetStore } from "../../assets/service"
import { realUnpackPorts } from "../toggle"
import { ExtError } from "./errors"
import { createExtInstaller, type ExtInstaller } from "./install-ext"

type RemoveHook = (pluginId: string) => void | Promise<void>
const removeHooks: RemoveHook[] = []
/** The design provider registers here to stop the jobs of a plugin that is removed. */
export const onExtRemoved = (hook: RemoveHook): void => { removeHooks.push(hook) }

async function readUpload(uploadId: string): Promise<Buffer> {
  const store = getAssetStore()
  const file = store.resolveFile(uploadId)
  if (!file || file.record.kind !== PLUGIN_ZIP_ASSET_KIND) throw new ExtError("not_zip", "no such upload")
  if (file.size > EXT_LIMITS.archiveBytes) { store.remove(uploadId); throw new ExtError("too_large", "archive") }
  const bytes = await readFile(file.path)
  // The archive is kept only until it was read: what matters is the staged, validated result.
  store.remove(uploadId)
  return bytes
}

let shared: ExtInstaller | null = null
export function getExtInstaller(): ExtInstaller {
  return (shared ??= createExtInstaller({
    ports: () => ({ ...realUnpackPorts(), setNative: async () => undefined, clearVariables: undefined }),
    readUpload,
    onRemove: async (id) => { for (const hook of removeHooks) await hook(id) },
  }))
}
export const setExtInstallerForTests = (installer: ExtInstaller | null): void => { shared = installer }

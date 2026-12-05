import { cp, mkdir, rename, rm, stat } from "node:fs/promises"
import { basename, isAbsolute, join, relative, resolve } from "node:path"
import {
  CapabilityError,
  type CapabilityCode,
  type NativeOps,
} from "../native"

export interface NodeNativeOpsOptions {
  /** RuntimePaths.trash: deleted files are moved to `<trashDir>/<YYYY-MM-DD>/`. */
  trashDir: string
  /** Injectable clock for the dated folder name. */
  now?: () => Date
}

function unsupported(capability: CapabilityCode) {
  return async (): Promise<never> => {
    throw new CapabilityError(capability, "node-server")
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * Server NativeOps. A headless server has no dialogs, browser, clipboard or
 * notification surface, so those throw `CapabilityError`. Only `trash()` is
 * implemented: the file is moved into the profile's trash folder so it stays
 * recoverable.
 */
export function createNodeNativeOps(options: NodeNativeOpsOptions): NativeOps {
  const trashDir = resolve(options.trashDir)
  const now = options.now ?? (() => new Date())

  return {
    pickFiles: unsupported("native.pickFiles"),
    pickDirectory: unsupported("native.pickDirectory"),
    saveFile: unsupported("native.saveFile"),
    openExternal: unsupported("native.openExternal"),
    openPath: unsupported("native.openPath"),
    showItemInFolder: unsupported("native.showItemInFolder"),
    clipboardWrite: unsupported("native.clipboard"),
    notify: unsupported("native.notify"),

    async trash(path) {
      const source = resolve(path)
      const fromTrash = relative(trashDir, source)
      if (fromTrash === "" || (!fromTrash.startsWith("..") && !isAbsolute(fromTrash))) {
        throw new Error(`Refusing to trash an item that is already in the trash: ${source}`)
      }
      const dayDir = join(trashDir, now().toISOString().slice(0, 10))
      await mkdir(dayDir, { recursive: true, mode: 0o700 })

      const name = basename(source) || "item"
      let destination = join(dayDir, name)
      for (let attempt = 1; await exists(destination); attempt += 1) {
        destination = join(dayDir, `${name}.${attempt}`)
      }

      try {
        await rename(source, destination)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
        // Different filesystem: copy then remove, never leaving a half copy behind.
        try {
          await cp(source, destination, { recursive: true, errorOnExist: true })
          await rm(source, { recursive: true })
        } catch (copyError) {
          await rm(destination, { recursive: true, force: true }).catch(() => undefined)
          throw copyError
        }
      }
    },
  }
}


import { mkdir, lstat, readdir, open, unlink, mkdtemp, rm } from "node:fs/promises"
import { spawn } from "node:child_process"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createPrivateDavServer, type PrivateDavBackend, type PrivateDavServer } from "./private-dav"
import { parseNativeMounts, runNativeCommand, type NativeMount } from "./native-mount"
import { tm } from "../i18n"

export interface PrivateMountSession { url: string; username: string; password: string }
export interface PrivateVolumeDriver { mount(session: PrivateMountSession, mountPoint: string): Promise<void>; inspect(mountPoint: string): Promise<NativeMount | null>; unmount(mountPoint: string): Promise<void>; forceUnmount?(mountPoint: string): Promise<void>; open?(mountPoint: string): Promise<void> }
/** Volume name Finder shows in the sidebar (Locations). */
// Functions, not constants: the text follows the interface language at call time.
export const privateVolumeName = (): string => tm("srvFiles.finder.volumeName")
export const PRIVATE_CACHE_NOTICE = (): string => tm("srvFiles.finder.cacheNotice")
export interface PrivateFinderStatus { state: "unmounted" | "mounted" | "quiescing" | "busy" | "error"; mountPoint: string; safeForBroadControl: boolean; pendingRequests: number; /** Finder copies waiting to upload into the vault. */ queuedWrites: number; uploading: string | null; cacheNotice: string; message?: string }

/** `volumeName` is what Finder shows under Locations. */
export function createDarwinPrivateVolumeDriver(volumeName = privateVolumeName()): PrivateVolumeDriver {
  return {
    async mount(session, mountPoint) {
      if (process.platform !== "darwin") throw new Error(tm("srvFiles.finder.macOnly"))
      await mkdir(mountPoint, { recursive: true, mode: 0o700 })
      if (!(await lstat(mountPoint)).isDirectory() || (await lstat(mountPoint)).isSymbolicLink() || (await readdir(mountPoint)).length) throw new Error(tm("srvFiles.finder.pickEmptyFolder"))
      const directory = await mkdtemp(join(tmpdir(), "gora-dav-auth-")), path = join(directory, "credential")
      let file: Awaited<ReturnType<typeof open>> | undefined
      try {
        file = await open(path, "wx+", 0o600)
        const packed = Buffer.concat([session.username, session.password, "", "", ""].flatMap((value) => { const data = Buffer.from(value), length = Buffer.alloc(4); length.writeUInt32BE(data.length); return [length, data] }))
        try { await file.writeFile(packed) } finally { packed.fill(0) }
        await unlink(path)
        // Apple's built-in -a descriptor interface is deprecated but validated
        // on this Mac. It disables Keychain lookup and keeps the password out
        // of URL, process arguments, environment and named credential files.
        // If a future OS removes it, fail closed; never retry with a URL secret.
        await new Promise<void>((resolve, reject) => {
          const child = spawn("/sbin/mount_webdav", ["-S", "-a", "3", "-v", volumeName, "-o", "nodev,nosuid,noexec", session.url, mountPoint], { stdio: ["ignore", "ignore", "ignore", file!.fd], env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } })
          const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(tm("srvFiles.finder.mountTimeout"))) }, 20_000)
          child.once("error", () => { clearTimeout(timer); reject(new Error(tm("srvFiles.finder.mountStartFailed"))) })
          child.once("close", (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(tm("srvFiles.finder.mountAuthFailed"))) })
        })
      } finally { await file?.close(); await rm(directory, { recursive: true, force: true }) }
    },
    async inspect(mountPoint) { return parseNativeMounts(await runNativeCommand("/sbin/mount", [])).find((mount) => mount.mountPoint === mountPoint) ?? null },
    async unmount(mountPoint) { await runNativeCommand("/sbin/umount", [mountPoint]) },
    async forceUnmount(mountPoint) { await runNativeCommand("/sbin/umount", ["-f", mountPoint]) },
    async open(mountPoint) { await runNativeCommand("/usr/bin/open", [mountPoint]) },
  }
}

export function createPrivateFinderService(options: { backend: PrivateDavBackend & { status?(): { pending: number; uploading: string | null } }; mountPoint: string; driver?: PrivateVolumeDriver; maxWriteBytes?: number }) {
  const driver = options.driver ?? createDarwinPrivateVolumeDriver()
  let dav: PrivateDavServer | null = null, expectedSource: string | null = null, state: PrivateFinderStatus["state"] = "unmounted", message: string | undefined
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(operation: () => Promise<T>): Promise<T> => { const next = chain.then(operation, operation); chain = next.catch(() => {}); return next }
  const statusValue = (): PrivateFinderStatus => ({ state, mountPoint: options.mountPoint, safeForBroadControl: state === "unmounted" && dav === null && !(options.backend.status?.().pending), pendingRequests: dav?.status().activeRequests ?? 0, queuedWrites: options.backend.status?.().pending ?? 0, uploading: options.backend.status?.().uploading ?? null, cacheNotice: PRIVATE_CACHE_NOTICE(), ...(message ? { message } : {}) })
  async function inspect() {
    const mounted = await driver.inspect(options.mountPoint)
    if (mounted && (mounted.filesystem !== "webdav" || !expectedSource || mounted.source.replace(/\/$/, "") !== expectedSource)) throw new Error(tm("srvFiles.finder.anotherDiskMounted"))
    return mounted
  }
  async function prepareForLock(): Promise<PrivateFinderStatus> {
    state = "quiescing"; message = undefined; dav?.beginQuiesce()
    try {
      await dav?.waitForIdle()
      if (await inspect()) await driver.unmount(options.mountPoint)
      if (await inspect()) throw new Error(tm("srvFiles.finder.stillMounted"))
      await dav?.waitForIdle(); await dav?.close(); dav = null; expectedSource = null
      state = "unmounted"; return statusValue()
    } catch {
      state = "busy"; message = tm("srvFiles.finder.busyFiles")
      throw new Error(message)
    }
  }
  return {
    async status(): Promise<PrivateFinderStatus> {
      try {
        const mounted = await inspect()
        if (state === "mounted" && !mounted) { await dav?.close(); dav = null; expectedSource = null; state = "unmounted" }
      }
      catch { state = "error"; message = tm("srvFiles.finder.checkFailed") }
      return statusValue()
    },
    mount: () => serial(async () => {
      if (!options.backend.isUnlocked()) throw new Error(tm("srvFiles.finder.unlockFirst"))
      if (state === "mounted" && await inspect()) return statusValue()
      if (dav) throw new Error(tm("srvFiles.finder.finishMountedFirst"))
      // A mount left by a previous Gora run points at a server that no longer
      // exists (its port and secret died with that process): drop it.
      const stale = await driver.inspect(options.mountPoint)
      if (stale) {
        if (stale.filesystem !== "webdav" || !/^http:\/\/127\.0\.0\.1:\d+\//.test(stale.source)) throw new Error(tm("srvFiles.finder.anotherDiskMounted"))
        await driver.unmount(options.mountPoint).catch(() => driver.forceUnmount?.(options.mountPoint))
        if (await driver.inspect(options.mountPoint)) throw new Error(tm("srvFiles.finder.unmountOldFailed"))
      }
      dav = await createPrivateDavServer({ backend: options.backend, maxWriteBytes: options.maxWriteBytes })
      const session = dav.sessionForNativeMount(); expectedSource = session.url.replace(/\/$/, "")
      try {
        await driver.mount(session, options.mountPoint)
        if (!await inspect()) throw new Error(tm("srvFiles.finder.notMounted"))
        state = "mounted"; message = undefined; return statusValue()
      } catch {
        dav.beginQuiesce()
        // Retain endpoint ownership if an ambiguous native mount remains.
        if (await driver.inspect(options.mountPoint)) { state = "busy"; message = tm("srvFiles.finder.finishPendingMount") }
        else { await dav.close(); dav = null; expectedSource = null; state = "error"; message = tm("srvFiles.finder.mountFailed") }
        throw new Error(message)
      }
    }),
    /** Stop new reads, finish authenticated existing writes, unmount without
     * force, then close the endpoint. Only after this resolves may root zero
     * vault keys or admit broad Mac control. Busy always stays fail-closed. */
    prepareForLock: () => serial(prepareForLock),
    unmount: () => serial(prepareForLock),
    /** Show the volume in a Finder window (mounts it first when needed). */
    async open() { if ((await this.status()).state !== "mounted") throw new Error(tm("srvFiles.finder.notMounted")); await driver.open?.(options.mountPoint) },
    /** Owner may cancel a failed lock/eject attempt; this never unlocks keys. */
    resumeAfterBusy: () => serial(async () => { if (!options.backend.isUnlocked()) throw new Error(tm("srvFiles.finder.openCloudFirst")); if (!await inspect() || !dav) throw new Error(tm("srvFiles.finder.unavailable")); dav.resume(); state = "mounted"; message = undefined; return statusValue() }),
  }
}
export type PrivateFinderService = ReturnType<typeof createPrivateFinderService>

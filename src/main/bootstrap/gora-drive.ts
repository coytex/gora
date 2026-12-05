/**
 * The «Gora» Finder disk (one disk, one button): the server's file tree
 * mounted at ~/Gora through Gora's own local WebDAV endpoint. No SMB, SSH
 * forward, pf rule or Keychain item: the per-launch WebDAV credentials are
 * random and reach mount_webdav through a file descriptor.
 *
 * «Подключить» sets autoMount (per server profile); from then on Gora keeps
 * the disk mounted — on launch, after a restart or login, sleep/wake and
 * network drops — with backoff and without dialogs (mount_webdav -S). Only
 * «Отключить» clears it. Quitting Gora unmounts the disk (its endpoint lives
 * in this process) and the next launch mounts it again.
 */
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { ServerConnection } from "../server-connection/connection"
import { createDavServer, type PrivateDavServer } from "../lib/finder/private-dav"
import { createDarwinPrivateVolumeDriver, type PrivateVolumeDriver } from "../lib/finder/private-volume"
import { createServerFilesBackend, type ServerFilesBackend, type ServerFilesTransport } from "../lib/finder/server-files-backend"
import { parseNativeMounts, runNativeCommand, type NativeMount } from "../lib/finder/native-mount"
import { tm } from "../lib/i18n"

export const GORA_VOLUME_NAME = "Gora"

export interface GoraDriveStatus {
  state: "connected" | "connecting" | "disconnected" | "unavailable"
  /** The owner pressed «Подключить» and not «Отключить». */
  autoMount: boolean
  mountPoint: string
  serverConnected: boolean
  /** Finder copies being sent to the server right now. */
  uploading: number
  /** The server did not answer the last listing: browsing shows the last known files. */
  offline: boolean
  message?: string
}

type Connection = Pick<ServerConnection, "getActiveTarget" | "getStatus" | "onChange" | "getClient" | "fetchServerResource">
interface Stored { version: 1; autoMount: boolean; roots?: string[] }

const profileKey = (serverId: string, profileId: string) => createHash("sha256").update(`${serverId}:${profileId}`).digest("hex")

/** Before 0.0.113 there were two disks; the new one starts connected when either was. */
export function migratedAutoMount(dataDir: string, key: string): boolean {
  try { if (JSON.parse(readFileSync(join(dataDir, "ordinary-finder", `${key}.json`), "utf8")).autoMount === true) return true } catch { /* none */ }
  try {
    const directory = join(dataDir, "vault-client", key)
    const vaultId = JSON.parse(readFileSync(join(directory, "selection.json"), "utf8")).vaultId
    if (typeof vaultId !== "string" || !/^[0-9a-f]{32}$/.test(vaultId)) return false
    const vault = join(directory, "vault", vaultId)
    if (!existsSync(join(vault, "convenience.bin")) || !existsSync(join(vault, "keychain-kek.bin"))) return false
    return JSON.parse(readFileSync(join(vault, "auto-unlock-suspended.json"), "utf8")).auto_unlock_suspended === false
  } catch { return false }
}

/** Old disks left mounted by 0.0.112 and earlier: the SMB share and «Личное облако». */
export function legacyMounts(mounts: NativeMount[], home: string): NativeMount[] {
  return mounts.filter((mount) =>
    (mount.filesystem === "smbfs" && /^\/\/(?:[^@/]*@)?(?:127\.0\.0\.1|localhost)(?::\d+)?\/Gora$/i.test(mount.source) && mount.mountPoint.startsWith("/Volumes/Gora")) ||
    (mount.filesystem === "webdav" && mount.mountPoint === join(home, "Gora Private") && /^http:\/\/127\.0\.0\.1:\d+\//.test(mount.source)))
}

export function initializeGoraDrive(options: {
  connection: Connection
  dataDir: string
  home: string
  platform?: string
  driver?: PrivateVolumeDriver
  listMounts?: () => Promise<NativeMount[]>
  unmountLegacy?: (mountPoint: string) => Promise<void>
  /** Supervision period (default 15 s). */
  superviseMs?: number
  log?: (message: string) => void
  onAutoMountChange?: (autoMount: boolean) => void
}) {
  const { connection } = options
  const mountPoint = join(options.home, GORA_VOLUME_NAME)
  const directory = join(options.dataDir, "gora-drive")
  const logFile = join(directory, "drive.log")
  const log = options.log ?? ((message: string) => {
    void (async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const size = await stat(logFile).then((value) => value.size, () => 0)
      if (size > 512 * 1024) await rename(logFile, `${logFile}.1`).catch(() => {})
      await appendFile(logFile, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 })
    })().catch(() => {})
  })
  const driver = options.driver ?? createDarwinPrivateVolumeDriver(GORA_VOLUME_NAME)
  const listMounts = options.listMounts ?? (async () => parseNativeMounts(await runNativeCommand("/sbin/mount", [])))
  const unmountLegacy = options.unmountLegacy ?? (async (point: string) => {
    await runNativeCommand("/sbin/umount", [point]).catch(() => runNativeCommand("/sbin/umount", ["-f", point]))
  })
  const supported = (options.platform ?? process.platform) === "darwin"

  const target = () => { const active = connection.getActiveTarget(); return active.kind === "server" ? active : null }
  const serverConnected = () => {
    const active = target(), status = connection.getStatus()
    return !!active && status.status === "connected" && status.serverId === active.serverId && status.profileId === active.profileId
  }
  const settingsFile = () => { const active = target(); return active ? join(directory, `${profileKey(active.serverId, active.profileId)}.json`) : null }
  let stored: Stored | null = null, storedFile: string | null = null
  async function load(): Promise<Stored> {
    const file = settingsFile(), active = target()
    if (stored && storedFile === file) return stored
    storedFile = file
    if (!file || !active) return (stored = { version: 1, autoMount: false })
    try {
      const value = JSON.parse(await readFile(file, "utf8")) as Stored
      stored = { version: 1, autoMount: value.autoMount === true, ...(Array.isArray(value.roots) ? { roots: value.roots.filter((root) => typeof root === "string") } : {}) }
    } catch {
      const autoMount = migratedAutoMount(options.dataDir, profileKey(active.serverId, active.profileId))
      stored = { version: 1, autoMount }
      log(`[gora-drive] first run: ${autoMount ? "an old disk was connected, connecting «Gora»" : "not connected"}`)
      await persist()
    }
    return stored
  }
  async function persist() {
    const file = settingsFile()
    if (!file || !stored) return
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const temporary = `${file}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify(stored), { mode: 0o600 })
    await rename(temporary, file)
  }

  const transport: ServerFilesTransport = {
    async query(path, input, signal) {
      const client = connection.getClient()
      if (!client || !serverConnected()) throw new Error("server unavailable")
      return client.query(path, input, signal ? { signal } : undefined) as never
    },
    async mutation(path, input, signal) {
      const client = connection.getClient()
      if (!client || !serverConnected()) throw new Error("server unavailable")
      return client.mutation(path, input, signal ? { signal } : undefined) as never
    },
    async fetch(path, init) {
      if (!serverConnected()) throw new Error("server unavailable")
      return connection.fetchServerResource(path, init)
    },
  }

  let backend: ServerFilesBackend | null = null
  let dav: PrivateDavServer | null = null, expectedSource: string | null = null
  let state: GoraDriveStatus["state"] = "disconnected", message: string | undefined
  let disposed = false, failures = 0, nextAttemptAt = 0, legacyChecked = false
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(operation: () => Promise<T>): Promise<T> => { const next = chain.then(operation, operation); chain = next.catch(() => {}); return next }

  async function ours(): Promise<NativeMount | null> {
    const mounted = await driver.inspect(mountPoint)
    return mounted && expectedSource && mounted.filesystem === "webdav" && mounted.source.replace(/\/$/, "") === expectedSource ? mounted : null
  }
  async function closeEndpoint() { await dav?.close().catch(() => {}); dav = null; expectedSource = null }

  /** 0.0.112 and earlier: eject the old disks quietly (once per run). */
  async function dropLegacy() {
    if (legacyChecked) return
    legacyChecked = true
    for (const mount of legacyMounts(await listMounts().catch(() => []), options.home)) {
      try { await unmountLegacy(mount.mountPoint); log(`[gora-drive] ejected the old disk at ${mount.mountPoint}`) }
      catch (error) { log(`[gora-drive] could not eject the old disk at ${mount.mountPoint}: ${error instanceof Error ? error.message : error}`) }
    }
  }

  async function mountImpl() {
    if (await ours()) { state = "connected"; message = undefined; return }
    await closeEndpoint()
    // A mount left by a previous Gora run points at an endpoint that died with it.
    const stale = await driver.inspect(mountPoint)
    if (stale) {
      if (stale.filesystem !== "webdav" || !/^http:\/\/127\.0\.0\.1:\d+\//.test(stale.source)) throw new Error(tm("srvConnection.drive.otherDisk"))
      await driver.unmount(mountPoint).catch(() => driver.forceUnmount?.(mountPoint))
      if (await driver.inspect(mountPoint)) throw new Error(tm("srvConnection.drive.unmountFailed"))
    }
    const roots = (await load()).roots
    backend = createServerFilesBackend({
      transport, initialRoots: roots, log,
      onRoots: (next) => { if (stored) { stored.roots = next; void persist().catch(() => {}) } },
    })
    dav = await createDavServer({ backend, realm: "Gora", rootName: GORA_VOLUME_NAME })
    const session = dav.sessionForNativeMount()
    expectedSource = session.url.replace(/\/$/, "")
    state = "connecting"
    try {
      await driver.mount(session, mountPoint)
      if (!(await ours())) throw new Error(tm("srvConnection.drive.notInFinder"))
    } catch (error) {
      if (!(await driver.inspect(mountPoint))) await closeEndpoint()
      throw error
    }
    state = "connected"; message = undefined
    log("[gora-drive] mounted")
  }

  async function unmountImpl() {
    dav?.beginQuiesce()
    await dav?.waitForIdle(10_000).catch(() => {})
    if (await driver.inspect(mountPoint)) {
      await driver.unmount(mountPoint).catch(async () => { await driver.forceUnmount?.(mountPoint) })
    }
    await closeEndpoint()
    state = "disconnected"; message = undefined
  }

  /** Keep the disk mounted while autoMount is on; backoff on failures, never a prompt. */
  async function superviseImpl(force = false) {
    if (disposed || !supported || !target()) return
    await dropLegacy()
    const value = await load()
    if (!value.autoMount) { failures = 0; return }
    if (!force && Date.now() < nextAttemptAt) return
    try {
      const before = state
      await mountImpl()
      if (failures || before !== "connected") log(`[gora-drive] ${before === "connected" ? "healthy" : "connected"}`)
      failures = 0; nextAttemptAt = 0
    } catch (error) {
      failures++
      const delay = Math.min(5_000 * 2 ** (failures - 1), 120_000)
      nextAttemptAt = Date.now() + delay
      state = "connecting"
      message = tm("srvConnection.drive.retrying")
      log(`[gora-drive] attempt ${failures} failed (${error instanceof Error ? error.message : error}); retry in ${Math.round(delay / 1000)}s`)
    }
  }

  const supervisor = setInterval(() => { void serial(() => superviseImpl()).catch(() => {}) }, options.superviseMs ?? 15_000)
  supervisor.unref?.()
  const unsubscribe = connection.onChange(() => {
    if (!serverConnected()) return
    // Mounted before the server answered: end "server unreachable" now, not at Finder's next listing.
    void backend?.refresh()
    void serial(() => superviseImpl(true)).catch(() => {})
  })

  const service = {
    async status(): Promise<GoraDriveStatus> {
      const value = await load().catch(() => ({ version: 1 as const, autoMount: false }))
      if (state === "connected" && !(await ours().catch(() => null))) state = value.autoMount ? "connecting" : "disconnected"
      const files = backend?.status()
      return {
        state: !supported || !target() ? "unavailable" : state, autoMount: value.autoMount, mountPoint,
        serverConnected: serverConnected(), uploading: files?.uploading ?? 0, offline: state === "connected" && (files?.offline ?? false),
        ...(message && state !== "connected" ? { message } : {}),
      }
    },
    /** «Подключить»: mount now and keep it mounted until «Отключить». */
    connect: () => serial(async () => {
      if (!supported) throw new Error(tm("srvConnection.drive.macOnly"))
      if (!target()) throw new Error(tm("srvConnection.drive.needsServer"))
      const value = await load()
      if (!value.autoMount) { value.autoMount = true; await persist(); options.onAutoMountChange?.(true) }
      failures = 0; nextAttemptAt = 0
      await dropLegacy()
      try { await mountImpl() } catch (error) {
        // Stays on: the supervisor keeps trying with backoff.
        failures = 1; nextAttemptAt = Date.now() + 5_000; state = "connecting"
        message = tm("srvConnection.drive.retrying")
        log(`[gora-drive] connect failed (${error instanceof Error ? error.message : error})`)
      }
      return service.status()
    }),
    /** «Отключить»: eject and stop reconnecting. */
    disconnect: () => serial(async () => {
      const value = await load()
      if (value.autoMount) { value.autoMount = false; await persist(); options.onAutoMountChange?.(false) }
      failures = 0
      await unmountImpl()
      log("[gora-drive] disconnected by the owner")
      return service.status()
    }),
    /** «Открыть в Finder». */
    async open() {
      if (!(await ours())) throw new Error(tm("srvConnection.drive.notConnected"))
      await driver.open?.(mountPoint)
    },
    /** Whether the owner keeps the disk connected (login item follows it). */
    autoMount: () => stored?.autoMount === true,
  }

  return {
    service,
    /** Launch: eject old disks, load (or migrate) the setting, mount when it is on. */
    start: () => serial(async () => { await load().catch(() => {}); await superviseImpl(true) }),
    /** Mac woke up: check right away instead of waiting for the next tick. */
    wake: () => serial(() => superviseImpl(true)),
    dispose: async () => {
      if (disposed) return
      disposed = true
      clearInterval(supervisor)
      unsubscribe()
      // The endpoint dies with Gora; a mount left behind would stall Finder.
      await serial(unmountImpl).catch(() => {})
    },
  }
}
export type GoraDrive = ReturnType<typeof initializeGoraDrive>
export type GoraDriveService = GoraDrive["service"]

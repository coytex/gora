import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { initializeGoraDrive, legacyMounts, migratedAutoMount } from "../gora-drive"
import type { NativeMount } from "../../lib/finder/native-mount"
import type { PrivateVolumeDriver } from "../../lib/finder/private-volume"

const target = { kind: "server", serverId: "srv", profileId: "prof" } as const
const key = createHash("sha256").update("srv:prof").digest("hex")
let base: string, data: string, home: string

function fixture(options: { mounts?: NativeMount[] } = {}) {
  const mounted = new Map<string, NativeMount>()
  const calls: string[] = []
  let failMount = false
  const listeners = new Set<() => void>()
  const driver: PrivateVolumeDriver = {
    async mount(session, mountPoint) {
      calls.push("mount")
      if (failMount) throw new Error("mount_webdav failed")
      mounted.set(mountPoint, { filesystem: "webdav", source: session.url, mountPoint } as NativeMount)
    },
    async inspect(mountPoint) { return mounted.get(mountPoint) ?? null },
    async unmount(mountPoint) { calls.push("unmount"); mounted.delete(mountPoint) },
    async forceUnmount(mountPoint) { calls.push("force"); mounted.delete(mountPoint) },
    async open() { calls.push("open") },
  }
  const ejected: string[] = []
  const connection = {
    getActiveTarget: () => target,
    getStatus: () => ({ kind: "server", status: "connected", serverId: "srv", profileId: "prof" }),
    onChange: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    getClient: () => null,
    fetchServerResource: async () => new Response(null, { status: 503 }),
  }
  const drive = initializeGoraDrive({
    connection: connection as never, dataDir: data, home, platform: "darwin", driver, superviseMs: 60_000, log: () => {},
    listMounts: async () => options.mounts ?? [],
    unmountLegacy: async (point) => { ejected.push(point) },
  })
  return { drive, driver, mounted, calls, ejected, setFailMount: (value: boolean) => { failMount = value } }
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "gora-drive-rt-"))
  data = join(base, "data"); home = join(base, "home")
  await mkdir(data, { recursive: true }); await mkdir(home, { recursive: true })
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

describe("«Gora» disk runtime", () => {
  it("starts connected on the first 0.0.113 launch when the old share disk was connected", async () => {
    await mkdir(join(data, "ordinary-finder"), { recursive: true })
    await writeFile(join(data, "ordinary-finder", `${key}.json`), JSON.stringify({ version: 1, port: 55580, autoMount: true }))
    const { drive, mounted } = fixture()
    await drive.start()
    expect(mounted.has(join(home, "Gora"))).toBe(true)
    const status = await drive.service.status()
    expect(status).toMatchObject({ state: "connected", autoMount: true, mountPoint: join(home, "Gora") })
    expect(JSON.parse(await readFile(join(data, "gora-drive", `${key}.json`), "utf8"))).toMatchObject({ autoMount: true })
    await drive.dispose()
    expect(mounted.size).toBe(0)
  })

  it("migrates from a signed-in «Личное облако» too, and stays off otherwise", async () => {
    expect(migratedAutoMount(data, key)).toBe(false)
    const vault = join(data, "vault-client", key, "vault", "a".repeat(32))
    await mkdir(vault, { recursive: true })
    await writeFile(join(data, "vault-client", key, "selection.json"), JSON.stringify({ version: 1, deviceId: "b".repeat(32), vaultId: "a".repeat(32) }))
    await writeFile(join(vault, "convenience.bin"), "x"); await writeFile(join(vault, "keychain-kek.bin"), "x")
    await writeFile(join(vault, "auto-unlock-suspended.json"), '{"auto_unlock_suspended":false}')
    expect(migratedAutoMount(data, key)).toBe(true)
    await rm(join(data, "vault-client"), { recursive: true })
    const { drive, mounted } = fixture()
    await drive.start()
    expect(mounted.size).toBe(0)
    expect((await drive.service.status()).autoMount).toBe(false)
    await drive.dispose()
  })

  it("ejects the old SMB disk and the stale «Личное облако» mount quietly", async () => {
    const mounts = [
      { filesystem: "smbfs", source: "//gora-share@127.0.0.1:55580/Gora", mountPoint: "/Volumes/Gora" },
      { filesystem: "webdav", source: "http://127.0.0.1:50253/abc/", mountPoint: "/x/home/Gora Private" },
      { filesystem: "smbfs", source: "//someone@nas.local/Photos", mountPoint: "/Volumes/Photos" },
    ] as NativeMount[]
    expect(legacyMounts(mounts, "/x/home").map((mount) => mount.mountPoint)).toEqual(["/Volumes/Gora", "/x/home/Gora Private"])
    const { drive, ejected } = fixture({ mounts: [{ filesystem: "smbfs", source: "//gora-share@127.0.0.1/Gora", mountPoint: "/Volumes/Gora" } as NativeMount] })
    await drive.start()
    expect(ejected).toEqual(["/Volumes/Gora"])
    await drive.dispose()
  })

  it("«Подключить» persists, a vanished mount comes back, «Отключить» stops it", async () => {
    const { drive, mounted, calls, setFailMount } = fixture()
    await drive.start()
    expect(mounted.size).toBe(0)
    setFailMount(true)
    const first = await drive.service.connect()
    expect(first).toMatchObject({ state: "connecting", autoMount: true })
    setFailMount(false)
    await drive.wake()
    expect((await drive.service.status()).state).toBe("connected")
    mounted.clear() // Finder ejected it, or the Mac slept through a crash
    expect((await drive.service.status()).state).toBe("connecting")
    await drive.wake()
    expect((await drive.service.status()).state).toBe("connected")
    await drive.service.open()
    expect(calls).toContain("open")
    const off = await drive.service.disconnect()
    expect(off).toMatchObject({ state: "disconnected", autoMount: false })
    expect(mounted.size).toBe(0)
    const mountsBefore = calls.filter((call) => call === "mount").length
    await drive.wake()
    expect(calls.filter((call) => call === "mount").length).toBe(mountsBefore)
    expect(JSON.parse(await readFile(join(data, "gora-drive", `${key}.json`), "utf8")).autoMount).toBe(false)
    await drive.dispose()
  })

  it("replaces a mount a previous Gora run left behind", async () => {
    const { drive, mounted, calls } = fixture()
    await drive.service.connect()
    const point = join(home, "Gora")
    mounted.set(point, { filesystem: "webdav", source: "http://127.0.0.1:1/dead/", mountPoint: point } as NativeMount)
    await drive.wake()
    expect(calls.filter((call) => call === "unmount").length).toBe(1)
    expect((await drive.service.status()).state).toBe("connected")
    await drive.dispose()
  })

  it("stops showing «server unreachable» once the server connection is up, without Finder listing again", async () => {
    // What happens at almost every launch: the disk mounts before the server answers.
    let connected = false, session: { url: string; username: string; password: string } | null = null
    const listeners = new Set<() => void>(), mounted = new Map<string, NativeMount>()
    const driver: PrivateVolumeDriver = {
      async mount(value, mountPoint) { session = value; mounted.set(mountPoint, { filesystem: "webdav", source: value.url, mountPoint } as NativeMount) },
      async inspect(mountPoint) { return mounted.get(mountPoint) ?? null },
      async unmount(mountPoint) { mounted.delete(mountPoint) },
    }
    const connection = {
      getActiveTarget: () => target,
      getStatus: () => ({ kind: "server", status: connected ? "connected" : "connecting", serverId: "srv", profileId: "prof" }),
      onChange: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
      getClient: () => ({ query: async (path: string) => { if (path === "fileManager.roots") return [{ id: "library" }, { id: "workspaces" }]; throw new Error(`unexpected ${path}`) } }),
      fetchServerResource: async () => new Response(null, { status: 503 }),
    }
    const drive = initializeGoraDrive({
      connection: connection as never, dataDir: data, home, platform: "darwin", driver, superviseMs: 60_000, log: () => {},
      listMounts: async () => [], unmountLegacy: async () => {},
    })
    await drive.service.connect()
    expect((await drive.service.status()).state).toBe("connected")

    // Finder's first listing (WebDAV digest) arrives while the server is still connecting.
    const md5 = (value: string) => createHash("md5").update(value).digest("hex")
    const { url, username, password } = session!, uri = new URL(url).pathname
    const challenge = (await fetch(url)).headers.get("www-authenticate")!
    const realm = /realm="([^"]+)"/.exec(challenge)![1], nonce = /nonce="([^"]+)"/.exec(challenge)![1]
    const response = md5(`${md5(`${username}:${realm}:${password}`)}:${nonce}:00000001:client:auth:${md5(`PROPFIND:${uri}`)}`)
    const listed = await fetch(url, { method: "PROPFIND", headers: { depth: "1", authorization: `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", qop=auth, nc=00000001, cnonce="client", response="${response}"` } })
    expect(listed.status).toBe(207)
    expect((await drive.service.status()).offline).toBe(true)

    connected = true
    for (const listener of listeners) listener()
    const deadline = Date.now() + 2_000
    while ((await drive.service.status()).offline) {
      if (Date.now() > deadline) throw new Error("the disk still reports the server as unreachable")
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(await drive.service.status()).toMatchObject({ state: "connected", serverConnected: true, offline: false })
    await drive.dispose()
  })
})

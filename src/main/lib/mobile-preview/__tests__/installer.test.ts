import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createEmulatorInstaller, resolveSdkLayout, type InstallerDeps } from "../installer"
import { FileJobError } from "../emulator-files"

const fixture = (name: string) => readFile(join(__dirname, "fixtures", name), "utf8")
const dirs: string[] = []
afterEach(async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }) })

interface World {
  profile: string
  installer: ReturnType<typeof createEmulatorInstaller>
  log: string[]
  docker: { image: boolean; rootless: boolean | "error" }
  free: { bytes: number | null }
  devices: { running: number }
  fail: { download: FileJobError | null }
  hold: { release: (() => void) | null; on: boolean }
  /** install() options accepting the licence text as the page would: with the hash from `license`. */
  accept: () => Promise<{ acceptLicense: true; licenseHash: string }>
}

async function world(over: Partial<InstallerDeps> = {}, env: NodeJS.ProcessEnv = {}): Promise<World> {
  const profile = await mkdtemp(join(tmpdir(), "emu-"))
  dirs.push(profile)
  const log: string[] = []
  const docker = { image: false, rootless: true as boolean | "error" }
  const free = { bytes: 100 * 1024 ** 3 as number | null }
  const devices = { running: 0 }
  const fail = { download: null as FileJobError | null }
  const hold = { release: null as (() => void) | null, on: false }
  const files: Record<string, string> = {
    "https://dl.google.com/android/repository/repository2-3.xml": await fixture("repository2-3.xml"),
    "https://dl.google.com/android/repository/sys-img/android/sys-img2-3.xml": await fixture("sys-img-android.xml"),
    "https://dl.google.com/android/repository/sys-img/google_apis/sys-img2-3.xml": await fixture("sys-img-google_apis.xml"),
  }
  const deps: InstallerDeps = {
    env: { ...env }, profileDir: profile,
    exec: async (args) => {
      log.push(`docker ${args[0]}`)
      if (args[0] === "info") { if (docker.rootless === "error") throw new Error("cannot connect"); return { stdout: docker.rootless ? '["name=rootless"]' : '["name=seccomp"]', stderr: "" } }
      if (args[0] === "image") { if (!docker.image) throw new Error("Error: No such image"); return { stdout: "1114935642\n", stderr: "" } }
      if (args[0] === "build") { docker.image = true; log.push(`build ${args.join(" ")}`); return { stdout: "", stderr: "" } }
      if (args[0] === "rmi") { if (!docker.image) throw new Error("No such image"); docker.image = false; return { stdout: "", stderr: "" } }
      return { stdout: "", stderr: "" }
    },
    fetchText: async (url) => { const text = files[url]; if (text === undefined) throw new Error(`HTTP 404 ${url}`); return text },
    download: async (o) => {
      log.push(`download ${o.url.split("/").pop()}`)
      if (hold.on) await new Promise<void>((resolve, reject) => { hold.release = resolve; o.signal?.addEventListener("abort", () => reject(new Error("aborted"))) })
      if (fail.download) throw fail.download
      o.onBytes(o.size / 2); o.onBytes(o.size)
      await mkdir(join(o.dest, ".."), { recursive: true }); await writeFile(o.dest, "zip")
    },
    extract: async (zip, dest) => {
      const name = zip.split("/").pop()!
      log.push(`extract ${name.split("-")[0]}`)
      await mkdir(dest, { recursive: true })
      await writeFile(join(dest, name.startsWith("platformTools") ? "adb" : name.startsWith("emulator") ? "emulator" : "system.img"), "bin")
    },
    freeBytes: async () => free.bytes,
    devicesRunning: () => devices.running,
    kvm: async () => "ok",
    dockerConfigured: () => true,
    serviceUser: () => "gora",
    dockerfile: "FROM debian:12\n", dockerfileHash: "abc123",
    now: () => 1_000, exists: async (p) => stat(p).then(() => true, () => false),
    ...over,
  }
  const installer = createEmulatorInstaller(deps)
  return { profile, installer, log, docker, free, devices, fail, hold, accept: async () => ({ acceptLicense: true as const, licenseHash: (await installer.license()).hash }) }
}

describe("emulator installer", () => {
  it("shows what is missing before an install", async () => {
    const w = await world()
    const s = await w.installer.status()
    expect(s).toMatchObject({ available: true, rootless: true, kvm: "ok", installed: false, image: { present: false }, sdk: { source: "none", emulator: false }, license: { accepted: false }, job: { phase: "idle" } })
  })

  it("refuses to install until the owner accepts the licence, and downloads nothing", async () => {
    const w = await world()
    await expect(w.installer.install({ acceptLicense: false })).rejects.toMatchObject({ code: "LICENSE_REQUIRED" })
    expect(w.log.filter((l) => l.startsWith("download") || l.startsWith("build"))).toEqual([])
    expect((await w.installer.status()).license.accepted).toBe(false)
  })

  it("the licence text comes from Google's list, with its link, and is not accepted yet", async () => {
    const w = await world()
    const license = await w.installer.license()
    expect(license).toMatchObject({ id: "android-sdk-license", url: "https://developer.android.com/studio/terms", accepted: false })
    expect(license.text).toContain("Android Software Development Kit License Agreement")
  })

  it("an accepted install downloads the three pieces in order, builds the image, records versions and remembers the licence", async () => {
    const w = await world()
    await w.installer.install(await w.accept())
    await w.installer.whenIdle()
    const s = await w.installer.status()
    expect(s.job).toMatchObject({ phase: "done", error: null })
    expect(w.log.filter((l) => /^(download|extract|build)/.test(l)).map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual([
      expect.stringMatching(/^download platform-tools/), "extract platformTools",
      expect.stringMatching(/^download emulator-linux/), "extract emulator",
      "download x86_64-35_r02.zip", "extract systemImage",
      "build build",
    ])
    expect(s).toMatchObject({ installed: true, sdk: { source: "managed", emulator: true, platformTools: true, systemImage: true }, image: { present: true }, license: { accepted: true } })
    expect(s.versions).toEqual({ platformTools: "37.0.3", emulator: "37.3.10", systemImage: "2.0.0" })
    // stable emulator, not the canary one in the same list
    expect(w.log.join("\n")).not.toContain("emulator-linux_x64-16982698")
    // the image is built from the repo Dockerfile and labelled so the reaper keeps it
    expect(w.log.find((l) => l.startsWith("build build"))).toContain("gora.keep=true")
    // the licence was written once: a later install needs no acceptance, and does nothing when everything is there
    await w.installer.install({ acceptLicense: false })
    expect((await w.installer.status()).job.phase).toBe("done")
    expect(w.log.filter((l) => l.startsWith("download"))).toHaveLength(3)
  })

  it("progress: step counter, bytes and phase while downloading", async () => {
    const w = await world()
    w.hold.on = true
    await w.installer.install(await w.accept())
    await new Promise((r) => setTimeout(r, 20))
    const job = (await w.installer.status()).job
    expect(job).toMatchObject({ phase: "downloading", component: "platformTools", step: 1, steps: 4 })
    expect(job.total).toBeGreaterThan(0)
    w.hold.on = false
    w.hold.release?.()
    await w.installer.whenIdle()
    expect((await w.installer.status()).job.phase).toBe("done")
  })

  it("only one install at a time", async () => {
    const w = await world()
    w.hold.on = true
    await w.installer.install(await w.accept())
    await expect(w.installer.install(await w.accept())).rejects.toMatchObject({ code: "BUSY" })
    await expect(w.installer.remove()).rejects.toMatchObject({ code: "BUSY" })
    w.hold.on = false
    w.hold.release?.()
    await w.installer.whenIdle()
  })

  it("two install calls at once: one starts, the other is BUSY, and the files are fetched once", async () => {
    const w = await world()
    const options = await w.accept()
    const results = await Promise.allSettled([w.installer.install(options), w.installer.install(options)])
    await w.installer.whenIdle()
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"])
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "BUSY" })
    expect(w.log.filter((l) => l.startsWith("download"))).toHaveLength(3)
    expect(w.log.filter((l) => l.startsWith("build build"))).toHaveLength(1)
    // a remove racing an install is refused too
    const raced = await Promise.allSettled([w.installer.remove(), w.installer.remove()])
    expect(raced.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"])
  })

  it("the licence acceptance is bound to the text that was shown", async () => {
    const w = await world()
    await expect(w.installer.install({ acceptLicense: true })).rejects.toMatchObject({ code: "LICENSE_REQUIRED" })
    await expect(w.installer.install({ acceptLicense: true, licenseHash: "hash-of-another-text" })).rejects.toMatchObject({ code: "LICENSE_REQUIRED" })
    expect(w.log.filter((l) => l.startsWith("download"))).toEqual([])
    expect((await w.installer.status()).license.accepted).toBe(false)
    expect(await readFile(join(w.profile, "mobile-emulator", "license.json"), "utf8").catch(() => null)).toBeNull()
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    expect((await w.installer.status()).license.accepted).toBe(true)
  })

  it("update is refused while an emulator runs, before anything is fetched, and the swap re-checks during the run", async () => {
    const w = await world()
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    await writeFile(join(w.profile, "mobile-emulator", "install.json"), JSON.stringify({ versions: { platformTools: "37.0.3", emulator: "36.1.0", systemImage: "2.0.0" }, dockerfileHash: "abc123", installedAt: 1 }))
    w.log.length = 0
    w.devices.running = 1
    await expect(w.installer.install({ acceptLicense: false, update: true })).rejects.toMatchObject({ code: "IN_USE" })
    expect(w.log.some((l) => l.startsWith("download"))).toBe(false)
    // a device started during the download: the folder in use is not replaced
    w.devices.running = 0
    w.hold.on = true
    await w.installer.install({ acceptLicense: false, update: true })
    await new Promise((r) => setTimeout(r, 10))
    w.devices.running = 1
    w.hold.on = false
    w.hold.release?.()
    await w.installer.whenIdle()
    expect((await w.installer.status()).job).toMatchObject({ phase: "failed", error: { code: "IN_USE" } })
    expect((await stat(join(w.profile, "mobile-emulator", "sdk", "emulator", "emulator"))).isFile()).toBe(true)
    expect((await readdir(join(w.profile, "mobile-emulator", "sdk"))).filter((n) => /\.(new|old)-/.test(n))).toEqual([])
  })

  it("a swap that fails keeps the old piece; leftovers of a crash are swept (an orphaned .old is put back)", async () => {
    const w = await world()
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    const sdk = join(w.profile, "mobile-emulator", "sdk")
    await mkdir(join(sdk, "emulator.new-abc123"), { recursive: true })
    await rename(join(sdk, "platform-tools"), join(sdk, "platform-tools.old-def456"))
    await w.installer.install({ acceptLicense: false })
    expect(await readdir(sdk)).not.toContain("emulator.new-abc123")
    expect(await readdir(sdk)).not.toContain("platform-tools.old-def456")
    expect((await stat(join(sdk, "platform-tools", "adb"))).isFile()).toBe(true)
  })

  it("a cancel while unpacking leaves no half-unpacked folder and is retryable", async () => {
    const hold: { release: (() => void) | null } = { release: null }
    const w = await world({ extract: async (_zip, dest, _max, signal) => { await mkdir(dest, { recursive: true }); await new Promise<void>((_r, reject) => { signal?.addEventListener("abort", () => reject(new Error("aborted"))) }); hold.release?.() } })
    await w.installer.install(await w.accept())
    await new Promise((r) => setTimeout(r, 20))
    expect((await w.installer.status()).job.phase).toBe("extracting")
    w.installer.cancel()
    await w.installer.whenIdle()
    expect((await w.installer.status()).job.phase).toBe("cancelled")
    expect((await readdir(join(w.profile, "mobile-emulator", "sdk"))).filter((n) => n.includes(".new-"))).toEqual([])
  })

  it("space: only the missing pieces are counted, and bytes already downloaded are subtracted", async () => {
    const w = await world()
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    // everything but the image is there: a free size far below the full download is enough
    await w.installer.remove()
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    w.docker.image = false
    w.free.bytes = 3 * 1024 ** 3
    await w.installer.install({ acceptLicense: false }); await w.installer.whenIdle()
    expect((await w.installer.status()).installed).toBe(true)
  })

  it("the image has its own room check in the Docker root when that is another disk", async () => {
    const w = await world({ dockerRoot: async () => ({ free: 1024 ** 3, sameFilesystem: false }) })
    await expect(w.installer.install(await w.accept())).rejects.toMatchObject({ code: "NO_SPACE" })
    expect(w.log.some((l) => l.startsWith("download"))).toBe(false)
  })

  it("status is cheap to poll: Docker and the folder size are not probed again within a few seconds, and not during a job", async () => {
    const w = await world()
    await w.installer.status(); await w.installer.status(); await w.installer.status()
    expect(w.log.filter((l) => l === "docker info")).toHaveLength(1)
    w.hold.on = true
    await w.installer.install(await w.accept())
    await new Promise((r) => setTimeout(r, 10))
    const before = w.log.length
    await w.installer.status(); await w.installer.status()
    expect(w.log.slice(before).filter((l) => l.startsWith("docker"))).toEqual([])
    w.hold.on = false; w.hold.release?.(); await w.installer.whenIdle()
  })

  it("the package list is cached for status checks but install and the licence dialog read it live", async () => {
    let fetches = 0
    const base = await fixture("repository2-3.xml")
    const w = await world({ fetchText: async (url) => { fetches++; return url.endsWith("repository2-3.xml") ? base : url.includes("google_apis") ? await fixture("sys-img-google_apis.xml") : await fixture("sys-img-android.xml") } })
    await w.installer.check(); const after = fetches
    await w.installer.check()
    expect(fetches).toBe(after)
    await w.installer.license()
    expect(fetches).toBeGreaterThan(after)
  })

  it("an update is also offered when the Dockerfile of the image changed", async () => {
    const w = await world()
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    expect((await w.installer.check()).updateAvailable).toBe(false)
    const record = JSON.parse(await readFile(join(w.profile, "mobile-emulator", "install.json"), "utf8"))
    await writeFile(join(w.profile, "mobile-emulator", "install.json"), JSON.stringify({ ...record, dockerfileHash: "older" }))
    expect((await w.installer.check()).updateAvailable).toBe(true)
  })

  it("the root-daemon override is shown in the status, and remove does not run rmi on a root daemon without it", async () => {
    const w = await world({}, { GORA_MOBILE_ALLOW_ROOT_DAEMON: "1" })
    w.docker.rootless = false
    expect(await w.installer.status()).toMatchObject({ rootless: false, rootDaemonAllowed: true, serviceUser: "gora" })
    const strict = await world()
    await strict.installer.install(await strict.accept()); await strict.installer.whenIdle()
    strict.docker.rootless = false
    await expect(strict.installer.remove()).rejects.toMatchObject({ code: "NOT_ROOTLESS" })
    expect(strict.log).not.toContain("docker rmi")
    expect((await strict.installer.status()).sdk.emulator).toBe(true)
  })

  it("cancel stops the run and leaves a retryable state", async () => {
    const w = await world()
    w.hold.on = true
    await w.installer.install(await w.accept())
    await new Promise((r) => setTimeout(r, 10))
    w.installer.cancel()
    await w.installer.whenIdle()
    expect((await w.installer.status()).job.phase).toBe("cancelled")
    w.hold.on = false
    await w.installer.install({ acceptLicense: false })
    await w.installer.whenIdle()
    expect((await w.installer.status()).installed).toBe(true)
  })

  it("not enough disk: a clear error before anything is downloaded", async () => {
    const w = await world()
    w.free.bytes = 2 * 1024 ** 3
    await expect(w.installer.install(await w.accept())).rejects.toMatchObject({ code: "NO_SPACE" })
    expect(w.log.some((l) => l.startsWith("download"))).toBe(false)
    expect((await w.installer.status()).job).toMatchObject({ phase: "failed", error: { code: "NO_SPACE" } })
    // an unknown free size does not block
    w.free.bytes = null
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    expect((await w.installer.status()).installed).toBe(true)
  })

  it("a checksum failure is reported as such and a retry resumes the install", async () => {
    const w = await world()
    w.fail.download = new FileJobError("CHECKSUM", "mismatch")
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    expect((await w.installer.status()).job).toMatchObject({ phase: "failed", error: { code: "CHECKSUM" } })
    w.fail.download = null
    await w.installer.install({ acceptLicense: false }); await w.installer.whenIdle()
    expect((await w.installer.status()).installed).toBe(true)
  })

  it("an unreachable Google answers OFFLINE", async () => {
    const w = await world({ fetchText: async () => { throw new Error("fetch failed") } })
    await expect(w.installer.install({ acceptLicense: true, licenseHash: "x" })).rejects.toMatchObject({ code: "OFFLINE" })
  })

  it("needs a rootless agent Docker", async () => {
    const w = await world()
    w.docker.rootless = false
    await expect(w.installer.install(await w.accept())).rejects.toMatchObject({ code: "NOT_ROOTLESS" })
    w.docker.rootless = "error"
    await expect(w.installer.install(await w.accept())).rejects.toMatchObject({ code: "NO_DOCKER" })
  })

  it("a licence text that changed since it was accepted must be accepted again", async () => {
    const w = await world()
    await mkdir(join(w.profile, "mobile-emulator"), { recursive: true })
    await writeFile(join(w.profile, "mobile-emulator", "license.json"), JSON.stringify({ hash: "old" }))
    await expect(w.installer.install({ acceptLicense: false })).rejects.toMatchObject({ code: "LICENSE_REQUIRED" })
    expect((await w.installer.license()).accepted).toBe(false)
  })

  it("remove deletes the managed pieces and the image, but not while a device runs", async () => {
    const w = await world()
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    w.devices.running = 1
    await expect(w.installer.remove()).rejects.toMatchObject({ code: "IN_USE" })
    expect((await w.installer.status()).installed).toBe(true)
    w.devices.running = 0
    await w.installer.remove()
    const s = await w.installer.status()
    expect(s).toMatchObject({ installed: false, image: { present: false }, sdk: { emulator: false, systemImage: false } })
    expect(w.log).toContain("docker rmi")
  })

  it("an SDK that is already on the server (a folder named in the environment) is used as it is: only the image is built", async () => {
    const sdk = await mkdtemp(join(tmpdir(), "ext-sdk-"))
    dirs.push(sdk)
    await mkdir(join(sdk, "emulator"), { recursive: true }); await writeFile(join(sdk, "emulator", "emulator"), "x")
    await mkdir(join(sdk, "platform-tools"), { recursive: true }); await writeFile(join(sdk, "platform-tools", "adb"), "x")
    const sys = join(sdk, "sys"); await mkdir(sys); await writeFile(join(sys, "system.img"), "x")
    const w = await world({}, { GORA_MOBILE_SDK_DIR: sdk, GORA_MOBILE_SYSIMG_DIR: sys })
    expect((await w.installer.status()).sdk).toMatchObject({ source: "external", emulator: true, systemImage: true })
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    expect(w.log.some((l) => l.startsWith("download"))).toBe(false)
    expect((await w.installer.status())).toMatchObject({ installed: true, job: { phase: "done", steps: 1 } })
    // removal never touches an external SDK
    await w.installer.remove()
    expect((await stat(join(sdk, "emulator", "emulator"))).isFile()).toBe(true)
  })

  it("update: reports newer versions and re-downloads only what changed", async () => {
    const w = await world()
    await w.installer.install(await w.accept()); await w.installer.whenIdle()
    expect((await w.installer.check()).updateAvailable).toBe(false)
    await writeFile(join(w.profile, "mobile-emulator", "install.json"), JSON.stringify({ versions: { platformTools: "37.0.3", emulator: "36.1.0", systemImage: "2.0.0" }, dockerfileHash: "abc123", installedAt: 1 }))
    expect(await w.installer.check()).toMatchObject({ updateAvailable: true, latest: { emulator: "37.3.10" } })
    w.log.length = 0
    await w.installer.install({ acceptLicense: false, update: true }); await w.installer.whenIdle()
    expect(w.log.filter((l) => l.startsWith("download")).map((l) => l.split("-")[0])).toEqual(["download emulator"])
    expect((await w.installer.status()).versions.emulator).toBe("37.3.10")
  })
})

describe("resolveSdkLayout", () => {
  it("prefers the owner's environment, then the managed folder, and says none when nothing is there", async () => {
    const present = new Set<string>()
    const exists = async (p: string) => present.has(p)
    expect(await resolveSdkLayout({}, "/p", exists)).toMatchObject({ source: "none", sdkDir: "/p/mobile-emulator/sdk" })
    for (const f of ["emulator/emulator", "platform-tools/adb", "system-images/android-35/default/x86_64/system.img"]) present.add(`/p/mobile-emulator/sdk/${f}`)
    expect(await resolveSdkLayout({}, "/p", exists)).toMatchObject({ source: "managed", sysImageDir: "/p/mobile-emulator/sdk/system-images/android-35/default/x86_64" })
    expect(await resolveSdkLayout({ GORA_MOBILE_SDK_DIR: "/my/sdk/" }, "/p", exists)).toMatchObject({ source: "external", sdkDir: "/my/sdk" })
  })
})

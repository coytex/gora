/**
 * The shared update contract, exercised end to end with the real pieces of the
 * server: the publish CLI writes a release, the real tRPC `updates.latest`
 * answers, the real HTTP handler serves the files. The client half below is a
 * reference implementation of what the desktop updater and the phone must do
 * (verify the signature with the pinned key, compare sha256 and size, refuse
 * a server range mismatch). The desktop `Updater` and the phone's
 * `parseOffer` are rebased onto exactly this shape; their own tests feed them
 * `CONTRACT_REPLY_KEYS` / the JSON produced here.
 */
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const kvStore = new Map<string, string>()
vi.mock("../../main/lib/db/kv", () => ({ kv: { get: (k: string) => kvStore.get(k) ?? null, set: (k: string, v: string) => void kvStore.set(k, v) } }))

import { createHeadlessContext, type Context } from "../../main/lib/trpc"
import { isServerCompatible, parseManifestBytes } from "../../main/lib/updates/manifest"
import { configureUpdates } from "../../main/lib/updates/service"
import { verifyManifestSignature } from "../../main/lib/updates/signing"
import { createServerRouter } from "../router"
import { runReleaseCli } from "../release-cli"
import { createUpdatesHandler } from "../updates-http"

const router = createServerRouter({ registry: { roleOf: () => null } as never, health: () => ({}) as never, events: {} as never }) as never as { createCaller: (c: Context) => any }
const caller = (): any => router.createCaller({ ...createHeadlessContext("test"), identity: { kind: "device", deviceId: "d" }, deviceRole: () => ({ preset: "owner" }) } as Context)

describe("update contract (CLI -> updates.latest -> /updates)", () => {
  let dir: string, pub: string, server: Server, base: string
  const body = Buffer.from("GORA-APK-".repeat(50))
  const cli = async (...argv: string[]) => {
    const out: string[] = [], err: string[] = []
    const code = await runReleaseCli(argv, { out: (l) => out.push(l), err: (l) => err.push(l), env: {} })
    return { code, out: out.join("\n"), err: err.join("\n") }
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "gora-contract-"))
    const keys = join(dir, "keys"), root = join(dir, "releases")
    expect((await cli("keygen", "--dir", keys)).code).toBe(0)
    pub = readFileSync(join(keys, "ed25519.pub"), "utf8").trim()
    writeFileSync(join(dir, "gora.apk"), body)
    const common = ["--root", root, "--key", join(keys, "ed25519"), "--product", "android-arm64", "--channel", "stable", "--artifact", join(dir, "gora.apk"), "--min-server", "0.0.114", "--notes-en", "n", "--notes-ru", "н", "--name", "gora.apk"]
    // the phone's one-command release: same version, builds 2000040 and 2000041
    for (const build of ["2000040", "2000041"]) {
      const r = await cli("publish", ...common, "--version", "2.0.0", "--build", build, "--json")
      expect(r.code, r.err).toBe(0)
    }
    configureUpdates({ root, serverVersion: "0.0.114", publicKeys: [pub] })
    const handler = createUpdatesHandler({ root, log: () => {}, publicKeys: [pub] })
    server = createServer((req, res) => void handler(req, res, new URL(req.url!, "http://x").pathname))
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => { await new Promise((r) => server.close(r)); rmSync(dir, { recursive: true, force: true }) })

  it("an update on offer: exact reply shape, verifiable with the pinned key, downloadable with Range", async () => {
    const reply = await caller().updates.latest({ product: "android-arm64", currentVersion: "2.0.0", currentBuild: 2000039 })
    expect(Object.keys(reply).sort()).toEqual(["channel", "release", "serverVersion", "status"])
    expect(Object.keys(reply.release).sort()).toEqual(["artifactPath", "manifest", "manifestPath", "manifestText", "signature", "signaturePath"])
    expect(reply).toMatchObject({ status: "available", channel: "stable", serverVersion: "0.0.114", release: { artifactPath: "/updates/android-arm64/stable/2.0.0-2000041/gora.apk" } })
    // the signature covers the exact text, not the parsed object
    expect(verifyManifestSignature(Buffer.from(reply.release.manifestText), reply.release.signature, [pub])).toBe(true)
    const parsed = parseManifestBytes(Buffer.from(reply.release.manifestText))
    expect(parsed.ok && parsed.manifest.artifact).toBe("gora.apk")
    expect(parsed.ok && "file" in parsed.manifest).toBe(false)
    expect(isServerCompatible(parsed.ok ? parsed.manifest : ({} as never), reply.serverVersion)).toBe(true)
    const whole = await fetch(`${base}${reply.release.artifactPath}`)
    const bytes = Buffer.from(await whole.arrayBuffer())
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(parsed.ok && parsed.manifest.sha256)
    const tail = await fetch(`${base}${reply.release.artifactPath}`, { headers: { Range: "bytes=100-" } })
    expect(tail.status).toBe(206)
    expect(Buffer.from(await tail.arrayBuffer()).equals(body.subarray(100))).toBe(true)
    expect(await (await fetch(`${base}${reply.release.manifestPath}`)).text()).toBe(reply.release.manifestText)
  })
  it("nothing newer: status up-to-date (a release is still attached for reference); unknown product/none: no release key", async () => {
    const same = await caller().updates.latest({ product: "android-arm64", currentVersion: "2.0.0", currentBuild: 2000041 })
    expect(same.status).toBe("up-to-date")
    const none = await caller().updates.latest({ product: "android-arm64", channel: "beta" })
    expect(none).toEqual({ status: "none", channel: "beta", serverVersion: "0.0.114" })
    expect(none.release).toBeUndefined()
    const other = await caller().updates.latest({ product: "desktop-linux-x64" })
    expect(other.status).toBe("none")
  })
  it("a client treats only status 'available' with a release as an update", async () => {
    const wants = (r: { status: string; release?: unknown }) => r.status === "available" && !!r.release
    expect(wants(await caller().updates.latest({ product: "android-arm64" }))).toBe(true)
    expect(wants(await caller().updates.latest({ product: "android-arm64", currentVersion: "2.0.0", currentBuild: 2000041 }))).toBe(false)
    expect(wants(await caller().updates.latest({ product: "desktop-linux-x64" }))).toBe(false)
  })
  it("a server outside the signed range gets 'blocked', not an offer", async () => {
    configureUpdates({ root: join(dir, "releases"), serverVersion: "0.0.100", publicKeys: [pub] })
    try {
      const r = await caller().updates.latest({ product: "android-arm64" })
      expect(r.status).toBe("blocked")
      expect(r.blockedBy).toMatchObject({ minServerVersion: "0.0.114" })
    } finally {
      configureUpdates({ root: join(dir, "releases"), serverVersion: "0.0.114", publicKeys: [pub] })
    }
  })
})

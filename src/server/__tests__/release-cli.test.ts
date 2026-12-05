import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { runReleaseCli } from "../release-cli"
import { dropToStoreOwner, type ProcessIdentity } from "../release-privileges"

let dir: string
let out: string[]
let err: string[]
const run = (...argv: string[]) => runReleaseCli(argv, { out: (l) => out.push(l), err: (l) => err.push(l), env: {} })
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-cli-")); out = []; err = [] })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("gora-release", () => {
  it("keygen, publish, list, set-latest, prune; never prints the private key", async () => {
    const keys = join(dir, "keys")
    const root = join(dir, "store")
    expect(await run("keygen", "--dir", keys)).toBe(0)
    const pem = readFileSync(join(keys, "ed25519"), "utf8")
    const body = pem.split("\n")[1]!
    writeFileSync(join(dir, "a.apk"), "apk-bytes")
    const common = ["--root", root, "--key", join(keys, "ed25519"), "--product", "android-arm64", "--channel", "beta"]
    for (const [v, b] of [["2.0.0-beta.1", "1"], ["2.0.0-beta.2", "2"], ["2.0.0-beta.3", "3"]]) {
      expect(await run("publish", ...common, "--version", v!, "--build", b!, "--min-server", "0.0.114", "--artifact", join(dir, "a.apk"), "--notes-en", "n", "--keep", "2")).toBe(0)
    }
    expect(await run("publish", ...common, "--version", "2.0.0-beta.1", "--build", "1", "--min-server", "0.0.114", "--artifact", join(dir, "a.apk"))).toBe(1)
    expect(err.join("\n")).toMatch(/already published|not newer/)
    out.length = 0
    expect(await run("list", "--root", root, "--key", join(keys, "ed25519"), "--json")).toBe(0)
    expect(JSON.parse(out[0]!).map((r: { version: string; verified: boolean }) => [r.version, r.verified])).toEqual([["2.0.0-beta.3", true], ["2.0.0-beta.2", true]])
    expect(await run("set-latest", "--root", root, "--product", "android-arm64", "--channel", "beta", "--version", "2.0.0-beta.2")).toBe(0)
    expect(await run("set-latest", "--root", root, "--product", "android-arm64", "--channel", "beta", "--version", "2.0.0-beta.3", "--build", "3")).toBe(0)
    expect(out.join("\n")).toMatch(/never downgrade/)
    expect(await run("set-latest", "--root", root, "--product", "android-arm64", "--channel", "beta", "--version", "2.0.0-beta.3", "--build", "9")).toBe(1)
    expect(await run("set-latest", "--root", root, "--product", "android-arm64", "--channel", "beta", "--version", "2.0.0-beta.2")).toBe(0)
    expect(await run("prune", "--root", root, "--product", "android-arm64", "--channel", "beta", "--keep", "1")).toBe(0)
    expect(await run("pubkey", "--key", join(keys, "ed25519"))).toBe(0)
    expect([...out, ...err].join("\n")).not.toContain(body)
    expect([...out, ...err].join("\n")).not.toContain("PRIVATE KEY")
  })
  it("publishing without --min-server or --artifact fails before anything is stored", async () => {
    const keys = join(dir, "keys")
    expect(await run("keygen", "--dir", keys)).toBe(0)
    writeFileSync(join(dir, "a.apk"), "x")
    const common = ["--root", join(dir, "s"), "--key", join(keys, "ed25519"), "--product", "android-arm64", "--channel", "beta", "--version", "1.0.0", "--build", "1"]
    expect(await run("publish", ...common, "--artifact", join(dir, "a.apk"))).toBe(1)
    expect(err.join("\n")).toMatch(/--min-server is required/)
    expect(await run("publish", ...common, "--min-server", "0.0.1")).toBe(1)
    expect(err.join("\n")).toMatch(/--artifact is required/)
  })
  it("rejects unknown commands, options without values and bad products", async () => {
    expect(await run("nope")).toBe(2)
    expect(await run("publish", "--product")).toBe(1)
    expect(await run("prune", "--product", "ios", "--channel", "beta")).toBe(1)
    expect(await run()).toBe(2)
  })
})

describe("the CLI never stays root over the release store", () => {
  const fake = (uid: number, canRegain = false) => {
    const calls: string[] = []
    let current = uid
    const id: ProcessIdentity = {
      getuid: () => current,
      setgroups: (g) => void calls.push(`groups:${g.join(",")}`),
      setgid: (g) => void calls.push(`gid:${g}`),
      setuid: (u) => { if (u === 0 && current !== 0 && !canRegain) throw new Error("EPERM"); calls.push(`uid:${u}`); current = u },
    }
    return { id, calls }
  }
  it("becomes the store owner (groups cleared, gid, then uid) and cannot get root back", () => {
    const root = join(dir, "store")
    mkdirSync(root)
    const f = fake(0)
    const owner = dropToStoreOwner(root, f.id)
    expect(owner).toEqual({ uid: process.getuid!(), gid: process.getgid!() })
    // this test runs as an ordinary user, whose uid is the owner; when it happens to be 0 nothing is dropped
    if (process.getuid!() !== 0) expect(f.calls).toEqual(["groups:", `gid:${owner!.gid}`, `uid:${owner!.uid}`])
  })
  it("does nothing for a process that is not root", () => {
    const f = fake(1000)
    expect(dropToStoreOwner(dir, f.id)).toBeNull()
    expect(f.calls).toEqual([])
  })
  it("fails closed when root could be regained after the drop", () => {
    if (process.getuid!() === 0) return
    const root = join(dir, "store")
    mkdirSync(root)
    expect(() => dropToStoreOwner(root, fake(0, true).id)).toThrow(/could not drop root/)
  })
  it("refuses a store root that is a symlink", () => {
    mkdirSync(join(dir, "real"))
    symlinkSync(join(dir, "real"), join(dir, "link"))
    expect(() => dropToStoreOwner(join(dir, "link"), fake(0).id)).toThrow(/symlink/)
  })
  it("publish through the CLI refuses a planted product link and leaves the victim alone", async () => {
    const keys = join(dir, "keys")
    const root = join(dir, "store")
    const victim = join(dir, "victim")
    expect(await run("keygen", "--dir", keys)).toBe(0)
    writeFileSync(join(dir, "a.apk"), "apk-bytes")
    mkdirSync(root)
    mkdirSync(victim)
    symlinkSync(victim, join(root, "android-arm64"))
    expect(await run("publish", "--root", root, "--key", join(keys, "ed25519"), "--product", "android-arm64", "--channel", "beta", "--version", "2.0.0-beta.1", "--build", "1", "--min-server", "0.0.114", "--artifact", join(dir, "a.apk"))).toBe(1)
    expect(err.join("\n")).toMatch(/not a plain directory/)
    expect(readdirSync(victim)).toEqual([])
  })
  it("refuses a symlinked artifact path", async () => {
    const keys = join(dir, "keys")
    expect(await run("keygen", "--dir", keys)).toBe(0)
    writeFileSync(join(dir, "real.apk"), "x")
    symlinkSync(join(dir, "real.apk"), join(dir, "link.apk"))
    expect(await run("publish", "--root", join(dir, "s"), "--key", join(keys, "ed25519"), "--product", "android-arm64", "--channel", "beta", "--version", "1.0.0", "--build", "1", "--min-server", "0.0.1", "--artifact", join(dir, "link.apk"))).toBe(1)
    expect(err.join("\n")).toMatch(/readable regular file/)
  })
})

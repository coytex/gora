import { generateKeyPairSync } from "node:crypto"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const kvStore = new Map<string, string>()
vi.mock("../../db/kv", () => ({ kv: { get: (k: string) => kvStore.get(k) ?? null, set: (k: string, v: string) => void kvStore.set(k, v as string) } }))

import { compareReleases, compareVersions, isServerCompatible, parseManifestBytes, serializeManifest, validateManifest, type ReleaseManifest } from "../manifest"
import { findLatest, readUpdateChannel, summarizeReleases, writeUpdateChannel } from "../service"
import { generateReleaseKey, publicKeyOf, signManifest, verifyManifestSignature } from "../signing"
import { listReleases, loadRelease, parseReleaseDirName, publishRelease, PublishError, pruneReleases, readPointer, serverPublicKeys, setLatest } from "../store"
import { RELEASE_PUBLIC_KEY_BASE64 } from "../../../../shared/release-key"

let dir: string
let root: string
let pem: string
let pub: string
const artifact = () => { const p = join(dir, "Gora.tar.zst"); writeFileSync(p, Buffer.from("artifact-bytes-0123456789")); return p }
const publish = (over: Record<string, unknown> = {}) => publishRelease({
  root, product: "desktop-mac-arm64", channel: "stable", version: "0.0.114", build: 1, minServerVersion: "0.0.114",
  artifactPath: artifact(), notes: { ru: "р", en: "e" }, privateKeyPem: pem, ...over,
} as never)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gora-upd-"))
  root = join(dir, "releases")
  const k = generateReleaseKey(join(dir, "keys"))
  pem = readFileSync(k.privatePath, "utf8")
  pub = k.publicKey
  kvStore.clear()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("versions", () => {
  it("orders semver with prereleases, then build", () => {
    expect(compareVersions("2.0.0-beta.9", "2.0.0-beta.10")).toBeLessThan(0)
    expect(compareVersions("2.0.0-beta.39", "2.0.0")).toBeLessThan(0)
    expect(compareVersions("0.0.114", "0.0.114")).toBe(0)
    expect(compareReleases({ version: "0.0.114", build: 2 }, { version: "0.0.114", build: 1 })).toBe(1)
    expect(compareReleases({ version: "0.0.115", build: 0 }, { version: "0.0.114", build: 9 })).toBe(1)
  })
  it("server compatibility window", () => {
    expect(isServerCompatible({ minServerVersion: "0.0.114" }, "0.0.113")).toBe(false)
    expect(isServerCompatible({ minServerVersion: "0.0.114", maxServerVersion: "0.0.120" }, "0.0.121")).toBe(false)
    expect(isServerCompatible({ minServerVersion: "0.0.114", maxServerVersion: "0.0.120" }, "0.0.114")).toBe(true)
  })
})

describe("manifest", () => {
  const good: ReleaseManifest = { product: "android-arm64", channel: "beta", version: "2.0.0-beta.39", build: 2000040, minServerVersion: "0.0.114", artifact: "gora.apk", sha256: "a".repeat(64), size: 10, notes: { ru: "", en: "" }, publishedAt: new Date().toISOString() }
  it("accepts a good one and refuses bad fields, unknown keys and path-like artifacts", () => {
    expect(validateManifest(good).ok).toBe(true)
    for (const bad of [{ product: "ios" }, { channel: "nightly" }, { version: "1.0" }, { build: -1 }, { sha256: "xyz" }, { size: 0 }, { artifact: "../x" }, { artifact: "manifest.json" }, { extra: 1 }, { maxServerVersion: "0.0.1" }]) {
      expect(validateManifest({ ...good, ...bad }).ok, JSON.stringify(bad)).toBe(false)
    }
    expect(parseManifestBytes(Buffer.from("{nope")).ok).toBe(false)
  })
})

describe("signing", () => {
  it("round-trips and refuses tampering, wrong keys and junk", () => {
    const bytes = serializeManifest({ product: "android-arm64", channel: "beta", version: "1.0.0", build: 1, minServerVersion: "0.0.1", artifact: "a.apk", sha256: "b".repeat(64), size: 1, notes: { ru: "", en: "" }, publishedAt: new Date().toISOString() })
    const sig = signManifest(bytes, pem)
    expect(verifyManifestSignature(bytes, sig, [pub])).toBe(true)
    expect(verifyManifestSignature(Buffer.concat([bytes, Buffer.from(" ")]), sig, [pub])).toBe(false)
    const other = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }) as string
    expect(verifyManifestSignature(bytes, sig, [publicKeyOf(other)])).toBe(false)
    expect(verifyManifestSignature(bytes, "AAAA", [pub])).toBe(false)
    expect(verifyManifestSignature(bytes, sig, ["not-a-key"])).toBe(false)
  })
  it("keygen makes a 0600 private key, never overwrites, and the public key matches", () => {
    const k = generateReleaseKey(join(dir, "k2"))
    expect(statSync(k.privatePath).mode & 0o777).toBe(0o600)
    expect(publicKeyOf(readFileSync(k.privatePath, "utf8"))).toBe(k.publicKey)
    expect(() => generateReleaseKey(join(dir, "k2"))).toThrow(/already exists/)
  })
})

describe("publish", () => {
  it("installs atomically with manifest, signature, SHA256 and pointer, and leaves no staging", async () => {
    const r = await publish()
    expect(r.verified).toBe(true)
    expect(readdirSync(r.dir).sort()).toEqual(["Gora.tar.zst", "SHA256", "manifest.json", "manifest.sig"])
    expect(readPointer(root, "desktop-mac-arm64", "stable")).toMatchObject({ version: "0.0.114", build: 1 })
    expect(readdirSync(join(root, ".staging"))).toEqual([])
    expect(readFileSync(join(root, "release.pub"), "utf8").trim()).toBe(pub)
    expect(loadRelease(root, "desktop-mac-arm64", "stable", "0.0.114", 1, [pub])?.verified).toBe(true)
  })
  it("is monotonic per channel, immutable, and allows a forced rollback", async () => {
    await publish({ version: "0.0.115", build: 5 })
    await expect(publish({ version: "0.0.114", build: 9 })).rejects.toThrow(/not newer/)
    await expect(publish({ version: "0.0.115", build: 5 })).rejects.toThrow(/immutable|already published/)
    await publish({ version: "0.0.114", build: 9, forceRollback: true })
    expect(readPointer(root, "desktop-mac-arm64", "stable")?.version).toBe("0.0.114")
    expect(setLatest(root, "desktop-mac-arm64", "stable", "0.0.115").manifest.version).toBe("0.0.115")
    expect(readPointer(root, "desktop-mac-arm64", "stable")?.version).toBe("0.0.115")
  })
  it("two builds of one version coexist (package.json version unchanged)", async () => {
    await publish({ version: "0.0.114", build: 200, keep: 10 })
    await publish({ version: "0.0.114", build: 201, keep: 10 })
    expect(listReleases(root).map((r) => `${r.manifest.version}/${r.manifest.build}`)).toEqual(["0.0.114/201", "0.0.114/200"])
    expect(readPointer(root, "desktop-mac-arm64", "stable")).toMatchObject({ version: "0.0.114", build: 201 })
    await expect(publish({ version: "0.0.114", build: 201 })).rejects.toThrow(/already published/)
    await expect(publish({ version: "0.0.114", build: 150 })).rejects.toThrow(/not newer/)
    const keys = { root, serverVersion: "0.0.114", publicKeys: [pub] }
    // the pointer addresses one build; set-latest without a build picks the highest of the version
    expect(setLatest(root, "desktop-mac-arm64", "stable", "0.0.114", 200).manifest.build).toBe(200)
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable" }, keys, {}).release?.manifest.build).toBe(200)
    expect(summarizeReleases(keys, {}).releases.map((r) => [r.build, r.isLatest])).toEqual([[201, false], [200, true]])
    expect(setLatest(root, "desktop-mac-arm64", "stable", "0.0.114").manifest.build).toBe(201)
    // retention keys on (version, build): newest + the pointer's target survive
    setLatest(root, "desktop-mac-arm64", "stable", "0.0.114", 200)
    expect(pruneReleases(root, "desktop-mac-arm64", "stable", 1)).toEqual([])
    await publish({ version: "0.0.114", build: 202, keep: 1 })
    expect(listReleases(root).map((r) => r.manifest.build)).toEqual([202])
  })
  it("directory names parse back to (version, build)", () => {
    expect(parseReleaseDirName("2.0.0-beta.39-2000040")).toEqual({ version: "2.0.0-beta.39", build: 2000040 })
    expect(parseReleaseDirName("0.0.114-200")).toEqual({ version: "0.0.114", build: 200 })
    expect(parseReleaseDirName("0.0.114")).toBeNull()
    expect(parseReleaseDirName("latest.json")).toBeNull()
  })
  it("channels are independent", async () => {
    await publish({ version: "0.0.115", build: 5 })
    await publish({ channel: "beta", version: "0.0.100", build: 1 })
    expect(listReleases(root).map((r) => `${r.manifest.channel}/${r.manifest.version}`).sort()).toEqual(["beta/0.0.100", "stable/0.0.115"])
  })
  it("refuses bad product, channel, version, artifact name, missing file and a foreign key", async () => {
    await expect(publish({ product: "ios" })).rejects.toThrow(PublishError)
    await expect(publish({ channel: "nightly" })).rejects.toThrow(/channel/)
    await expect(publish({ version: "v1" })).rejects.toThrow(/version/)
    await expect(publish({ artifactName: "../evil" })).rejects.toThrow(/plain file name/)
    await expect(publish({ artifactPath: join(dir, "missing") })).rejects.toThrow(/regular file/)
    await publish()
    const other = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }) as string
    await expect(publish({ version: "0.0.116", build: 2, privateKeyPem: other })).rejects.toThrow(/different release public key/)
    await publish({ version: "0.0.116", build: 2, privateKeyPem: other, rotateKey: true })
    expect(existsSync(join(root, ".staging")) && readdirSync(join(root, ".staging")).length).toBe(0)
  })
  it("retention keeps the newest N and the pointer target", async () => {
    for (let i = 1; i <= 4; i++) await publish({ version: `0.0.${110 + i}`, build: i, keep: 10 })
    setLatest(root, "desktop-mac-arm64", "stable", "0.0.111")
    const removed = pruneReleases(root, "desktop-mac-arm64", "stable", 2)
    expect(removed).toEqual(["0.0.112-2"])
    expect(listReleases(root).map((r) => r.manifest.version)).toEqual(["0.0.114", "0.0.113", "0.0.111"])
    await publish({ version: "0.0.120", build: 9, keep: 2 })
    expect(listReleases(root).map((r) => r.manifest.version)).toEqual(["0.0.120", "0.0.114"])
  })
})

describe("what the server offers", () => {
  const cfg = () => ({ root, serverVersion: "0.0.114", publicKeys: [pub] })
  it("offers a newer release, says up-to-date, and reports none/unavailable", async () => {
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable" }, { root: null, serverVersion: "0.0.114" }).reason).toBe("no-store")
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable" }, { root, serverVersion: "0.0.114", publicKeys: [] }, {}).reason).toBe("no-key")
    await publish({ version: "0.0.115", build: 3, minServerVersion: "0.0.114" })
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable", currentVersion: "0.0.114", currentBuild: 9 }, cfg(), {})).toMatchObject({ status: "available", release: { artifactPath: "/updates/desktop-mac-arm64/stable/0.0.115-3/Gora.tar.zst" } })
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable", currentVersion: "0.0.115", currentBuild: 3 }, cfg(), {}).status).toBe("up-to-date")
    expect(findLatest({ product: "android-arm64", channel: "stable" }, cfg(), {}).status).toBe("none")
  })
  it("steps back to a release the server is compatible with, or reports blocked", async () => {
    await publish({ version: "0.0.115", build: 3 })
    await publish({ version: "0.0.116", build: 4, minServerVersion: "0.0.116" })
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable" }, cfg(), {}).release?.manifest.version).toBe("0.0.115")
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable" }, { root, serverVersion: "0.0.110", publicKeys: [pub] }, {})).toMatchObject({ status: "blocked", blockedBy: { version: "0.0.116" } })
  })
  it("never offers a release whose manifest was tampered with", async () => {
    const r = await publish({ version: "0.0.115", build: 3 })
    const tampered = r.manifestBytes.toString("utf8").replace('"size": 25', '"size": 25 ')
    writeFileSync(join(r.dir, "manifest.json"), tampered)
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable" }, cfg(), {}).status).toBe("none")
    expect(summarizeReleases(cfg(), {}).releases[0]?.verified).toBe(false)
  })
  it("the server trusts the pinned key and GORA_RELEASE_PUBKEY, never the store's release.pub", async () => {
    expect(serverPublicKeys({})).toEqual([RELEASE_PUBLIC_KEY_BASE64])
    expect(serverPublicKeys({ GORA_RELEASE_PUBKEY: `${pub}, junk, ${RELEASE_PUBLIC_KEY_BASE64}` })).toEqual([RELEASE_PUBLIC_KEY_BASE64, pub])
    await publish({ version: "0.0.115", build: 3 })
    // release.pub in the store (writable by agents) names the signing key but is not a trust root
    expect(readFileSync(join(root, "release.pub"), "utf8").trim()).toBe(pub)
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable" }, { root, serverVersion: "0.0.114" }, {}).status).toBe("none")
    expect(findLatest({ product: "desktop-mac-arm64", channel: "stable" }, { root, serverVersion: "0.0.114" }, { GORA_RELEASE_PUBKEY: pub }).status).toBe("available")
  })
  it("the channel setting defaults to stable and is stored", () => {
    expect(readUpdateChannel()).toBe("stable")
    writeUpdateChannel("beta")
    expect(readUpdateChannel()).toBe("beta")
  })
  it("incomplete release dirs are skipped", async () => {
    const r = await publish({ version: "0.0.115", build: 3 })
    chmodSync(r.dir, 0o755)
    rmSync(join(r.dir, "manifest.sig"))
    expect(listReleases(root)).toEqual([])
  })
})

describe("a hostile release store (writable by the server's user, published into by root)", () => {
  /** The attacker plants `<root>/<link>` -> a victim directory the publisher is allowed to touch but the attacker is not. */
  const victim = () => { const v = join(dir, "victim"); mkdirSync(v, { mode: 0o700 }); writeFileSync(join(v, "keep"), "keep"); return v }
  const untouched = (v: string) => { expect(readdirSync(v)).toEqual(["keep"]); expect(readFileSync(join(v, "keep"), "utf8")).toBe("keep") }

  it("refuses a symlinked product directory and writes nothing through it", async () => {
    const v = victim()
    mkdirSync(root)
    symlinkSync(v, join(root, "desktop-mac-arm64"))
    await expect(publish()).rejects.toThrow(/not a plain directory/)
    untouched(v)
    expect(lstatSync(join(root, "desktop-mac-arm64")).isSymbolicLink()).toBe(true)
  })
  it("refuses a symlinked channel directory", async () => {
    const v = victim()
    mkdirSync(join(root, "desktop-mac-arm64"), { recursive: true })
    symlinkSync(v, join(root, "desktop-mac-arm64", "stable"))
    await expect(publish()).rejects.toThrow(/not a plain directory/)
    untouched(v)
  })
  it("refuses a symlinked .staging directory", async () => {
    const v = victim()
    mkdirSync(root)
    symlinkSync(v, join(root, ".staging"))
    await expect(publish()).rejects.toThrow(/not a plain directory/)
    untouched(v)
  })
  it("refuses a store root that is itself a symlink", async () => {
    const v = victim()
    symlinkSync(v, root)
    await expect(publish()).rejects.toThrow(/symlink/)
    untouched(v)
  })
  it("replaces a planted latest.json and release.pub link instead of writing through it", async () => {
    const victimFile = join(dir, "victim-file")
    writeFileSync(victimFile, "keep")
    mkdirSync(join(root, "desktop-mac-arm64", "stable"), { recursive: true })
    symlinkSync(victimFile, join(root, "desktop-mac-arm64", "stable", "latest.json"))
    symlinkSync(victimFile, join(root, "release.pub"))
    await publish()
    expect(readFileSync(victimFile, "utf8")).toBe("keep")
    expect(lstatSync(join(root, "desktop-mac-arm64", "stable", "latest.json")).isFile()).toBe(true)
    expect(readPointer(root, "desktop-mac-arm64", "stable")).toEqual({ version: "0.0.114", build: 1 })
    expect(lstatSync(join(root, "release.pub")).isFile()).toBe(true)
  })
  it("set-latest and prune do not follow a symlinked channel either", async () => {
    await publish()
    const v = victim()
    rmSync(join(root, "desktop-mac-arm64", "stable"), { recursive: true })
    symlinkSync(v, join(root, "desktop-mac-arm64", "stable"))
    expect(() => setLatest(root, "desktop-mac-arm64", "stable", "0.0.114", 1)).toThrow(PublishError)
    expect(pruneReleases(root, "desktop-mac-arm64", "stable", 1)).toEqual([])
    expect(listReleases(root)).toEqual([])
    untouched(v)
  })
  it("a planted release directory link is not a release and is not overwritten", async () => {
    const v = victim()
    mkdirSync(join(root, "desktop-mac-arm64", "stable"), { recursive: true })
    symlinkSync(v, join(root, "desktop-mac-arm64", "stable", "0.0.114-1"))
    await expect(publish()).rejects.toThrow(/already published/)
    untouched(v)
  })
})

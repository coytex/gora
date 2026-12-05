/**
 * The version manager's rules with fakes for every effect: a version becomes active only after its install and probe
 * passed, a failed one leaves nothing behind, the previous one stays for rollback, at most three stay on disk.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { AcpAgentSpec } from "../../../../shared/acp-agent-spec"
import { AcpBinaryError, KEEP_VERSIONS, createAcpBinaryManager, normalizeBinaryState, type AcpBinaryState } from "../binary"

const root = mkdtempSync(join(tmpdir(), "gora-acp-bin-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const spec = (version: string, platform = "linux-x64"): AcpAgentSpec => ({
  id: "fake", providerId: "acp:fake", label: "Fake", brand: "fake", launch: { bin: "fake", args: ["acp"] },
  install: [{ kind: "download", version, bin: "fake", files: { [platform]: { url: "https://x/y", pack: "raw", hash: { algo: "sha256", value: "0".repeat(64) } } } }],
  auth: [], models: { source: "acp-session", switch: "config-option" }, hint: "", costKind: "api",
})

function harness(over: { install?: (version: string, dir: string) => Promise<string>; probe?: (binary: string) => Promise<{ version: string | null }> } = {}) {
  let state: AcpBinaryState = { active: null, previous: null, activatedAt: null, downloads: {} }
  let changed = 0
  let clock = 1000
  const manager = createAcpBinaryManager({
    root,
    platform: "linux-x64",
    readState: () => state,
    writeState: (_id, next) => { state = next },
    install: async (s, recipe, dir) => {
      if (over.install) return over.install(recipe.version, dir)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, "fake"), "#!/bin/sh\n")
      return "fake"
    },
    probe: async (_s, binary) => (over.probe ? over.probe(binary) : { version: "ok" }),
    onChanged: () => { changed++ },
    now: () => ++clock,
  })
  return { manager, get state() { return state }, set state(next: AcpBinaryState) { state = next }, get changed() { return changed } }
}

const install = async (h: ReturnType<typeof harness>, version: string) => {
  h.manager.startInstall(spec(version))
  await h.manager.idle("fake")
}

beforeEach(() => rmSync(join(root, "fake"), { recursive: true, force: true }))

describe("installing the pinned version", () => {
  it("installs, proves it, activates it and tells the rest of the app", async () => {
    const h = harness()
    const started = h.manager.startInstall(spec("1.0.0"))
    expect(started.job.phase).toBe("downloading")
    await h.manager.idle("fake")
    const status = h.manager.status(spec("1.0.0"))
    expect(status).toMatchObject({ activeVersion: "1.0.0", pinnedVersion: "1.0.0", updateAvailable: false, installable: true, previousVersion: null })
    expect(status.job).toMatchObject({ phase: "done", kind: "install", version: "1.0.0" })
    expect(h.manager.resolve("fake")).toEqual({ path: join(root, "fake", "1.0.0", "fake"), version: "1.0.0" })
    expect(h.changed).toBe(1)
  })

  it("a version that does not answer the probe is deleted and never becomes active", async () => {
    const h = harness({ probe: async () => { throw new Error("no handshake") } })
    await install(h, "1.0.0")
    const status = h.manager.status(spec("1.0.0"))
    expect(status.job.phase).toBe("failed")
    expect(status.job.error).toMatch(/^probe-failed/)
    expect(h.manager.resolve("fake")).toBeNull()
    expect(existsSync(join(root, "fake", "1.0.0"))).toBe(false)
    expect(h.state.downloads).toEqual({})
    expect(h.changed).toBe(0)
  })

  it("a failed install (checksum) leaves the working version running", async () => {
    const h = harness()
    await install(h, "1.0.0")
    const failing = harness({ install: async () => { throw new AcpBinaryError("checksum", "sha256 differs") } })
    failing.state = h.state
    failing.manager.startInstall(spec("2.0.0"))
    await failing.manager.idle("fake")
    expect(failing.manager.status(spec("2.0.0")).job.error).toMatch(/^checksum/)
    expect(failing.manager.resolve("fake")?.version).toBe("1.0.0")
    expect(failing.manager.status(spec("2.0.0"))).toMatchObject({ activeVersion: "1.0.0", pinnedVersion: "2.0.0", updateAvailable: true })
  })

  it("says so on a platform without a pinned build", async () => {
    const h = harness()
    h.manager.startInstall(spec("1.0.0", "freebsd-x64"))
    await h.manager.idle("fake")
    expect(h.manager.status(spec("1.0.0", "freebsd-x64"))).toMatchObject({ installable: false })
    expect(h.manager.status(spec("1.0.0", "freebsd-x64")).job.error).toMatch(/^unsupported-platform/)
  })

  it("does not start a second install while one runs", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const h = harness({ install: async (_v, dir) => { await gate; mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "fake"), ""); return "fake" } })
    h.manager.startInstall(spec("1.0.0"))
    expect(h.manager.startInstall(spec("1.0.0")).job.phase).toBe("downloading")
    await expect(h.manager.rollback(spec("1.0.0"), "previous")).rejects.toMatchObject({ code: "busy" })
    release()
    await h.manager.idle("fake")
    expect(h.manager.status(spec("1.0.0")).activeVersion).toBe("1.0.0")
  })
})

describe("rollback and pruning", () => {
  it("keeps the previous version and goes back to it, re-proving it first", async () => {
    const probed: string[] = []
    const h = harness({ probe: async (binary) => { probed.push(binary); return { version: "x" } } })
    await install(h, "1.0.0")
    await install(h, "2.0.0")
    expect(h.manager.status(spec("2.0.0"))).toMatchObject({ activeVersion: "2.0.0", previousVersion: "1.0.0", downloaded: expect.arrayContaining(["1.0.0", "2.0.0"]) })
    const status = await h.manager.rollback(spec("2.0.0"), "previous")
    expect(status.activeVersion).toBe("1.0.0")
    expect(status.previousVersion).toBe("2.0.0")
    expect(probed.at(-1)).toContain(join("1.0.0", "fake"))
    expect(h.changed).toBe(3)
  })

  it("a rollback target that is not on disk is refused and nothing changes", async () => {
    const h = harness()
    await install(h, "1.0.0")
    await expect(h.manager.rollback(spec("1.0.0"), "previous")).rejects.toMatchObject({ code: "not-installed" })
    await h.manager.rollback(spec("1.0.0"), "9.9.9")
    expect(h.manager.status(spec("1.0.0")).job.error).toMatch(/^not-installed/)
    expect(h.manager.resolve("fake")?.version).toBe("1.0.0")
  })

  it(`keeps at most ${KEEP_VERSIONS} versions, never the active one or the rollback target`, async () => {
    const h = harness()
    for (const version of ["1.0.0", "2.0.0", "3.0.0", "4.0.0", "5.0.0"]) await install(h, version)
    const status = h.manager.status(spec("5.0.0"))
    expect(status.downloaded).toHaveLength(KEEP_VERSIONS)
    expect(status.downloaded).toEqual(expect.arrayContaining(["5.0.0", "4.0.0"]))
    expect(status.activeVersion).toBe("5.0.0")
    expect(status.previousVersion).toBe("4.0.0")
    expect(existsSync(join(root, "fake", "1.0.0"))).toBe(false)
  })

  it("a version whose file vanished from disk is not active any more", async () => {
    const h = harness()
    await install(h, "1.0.0")
    rmSync(join(root, "fake", "1.0.0", "fake"))
    expect(h.manager.resolve("fake")).toBeNull()
  })
})

describe("the stored state", () => {
  it("is repaired: anything that is not a plain version or a relative path is dropped", () => {
    const state = normalizeBinaryState({ active: "../etc", previous: "1.0.0", activatedAt: "x", downloads: { "1.0.0": { at: 1, rel: "bin/x" }, "../evil": { at: 1, rel: "x" }, "2.0.0": { at: 2, rel: "../../x" }, "3.0.0": "no" } })
    expect(state).toEqual({ active: null, previous: "1.0.0", activatedAt: null, downloads: { "1.0.0": { at: 1, rel: "bin/x" } } })
    expect(normalizeBinaryState(null)).toEqual({ active: null, previous: null, activatedAt: null, downloads: {} })
  })
})

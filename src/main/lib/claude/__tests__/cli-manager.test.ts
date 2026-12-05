import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ClaudeCodeModel } from "../../../../shared/claude-code"
import {
  EMPTY_CLAUDE_CODE_STATE,
  claudeCodeVersionBinary,
  normalizeClaudeCodeState,
  resolveClaudeExecutable,
  type ClaudeCodeState,
} from "../cli-active"
import { CLAUDE_CODE_DIST_BASE, ClaudeCodeError, downloadClaudeCode, fetchLatestClaudeCodeVersion } from "../cli-dist"
import { createClaudeCodeManager, KEEP_VERSIONS, LATEST_FORCE_FLOOR_MS, LATEST_MAX_AGE_MS } from "../cli-manager"

const fable = (label: string): ClaudeCodeModel[] => [{ value: "opus", label: "Opus 5.5" }, { value: "fable", label: label }]
const MODELS: Record<string, ClaudeCodeModel[]> = { image: fable("Fable 5.1"), "2.1.330": fable("Fable 5.2"), "2.1.331": fable("Fable 5.2"), "2.1.332": fable("Fable 5.3"), "2.1.333": fable("Fable 5.3") }

let root: string
let image: string
let state: ClaudeCodeState
let latestStored: { version: string; checkedAt: number } | null
let clock: number

function rig(over: { latest?: string; probe?: (binary: string, expected?: string) => Promise<{ version: string; models: ClaudeCodeModel[] }>; download?: (version: string, dir: string) => Promise<string> } = {}) {
  const calls = { download: [] as string[], probe: [] as string[], fetchLatest: 0, activated: 0 }
  const manager = createClaudeCodeManager({
    root,
    imageBinary: () => image,
    imageVersion: () => "2.1.301",
    readState: () => state,
    writeState: (next) => { state = next },
    readLatest: () => latestStored,
    writeLatest: (value) => { latestStored = value },
    fetchLatest: async () => { calls.fetchLatest += 1; return over.latest ?? "2.1.332" },
    download: over.download ?? (async (version, dir) => {
      calls.download.push(version)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, "claude"), `binary ${version}`)
      return join(dir, "claude")
    }),
    probe: over.probe ?? (async (binary, expected) => {
      calls.probe.push(binary)
      const version = binary === image ? "2.1.301" : binary.split("/").at(-2)!
      if (expected && expected !== version) throw new ClaudeCodeError("probe-failed", "wrong version")
      return { version, models: MODELS[binary === image ? "image" : version] ?? fable("Fable X") }
    }),
    onActivated: () => { calls.activated += 1 },
    now: () => (clock += 1000),
  })
  return { manager, calls }
}

const install = (version: string, at: number) => {
  mkdirSync(join(root, version), { recursive: true })
  writeFileSync(claudeCodeVersionBinary(root, version), `binary ${version}`)
  state = { ...state, downloads: { ...state.downloads, [version]: at } }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gora-ccm-"))
  image = join(root, "image-claude")
  writeFileSync(image, "image")
  state = { ...EMPTY_CLAUDE_CODE_STATE, downloads: {} }
  latestStored = null
  clock = 1_000_000
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe("which binary new sessions run (resolver order)", () => {
  const exists = (set: string[]) => (path: string) => set.includes(path)

  it("takes the active profile version first, then the image's", () => {
    const active = claudeCodeVersionBinary("/p", "2.1.332")
    expect(resolveClaudeExecutable({ imagePath: "/img/claude", root: "/p", state: { ...EMPTY_CLAUDE_CODE_STATE, active: "2.1.332" }, exists: exists([active]) }))
      .toEqual({ path: active, source: "update", version: "2.1.332" })
    // nothing stored: the image
    expect(resolveClaudeExecutable({ imagePath: "/img/claude", root: "/p", state: EMPTY_CLAUDE_CODE_STATE, exists: exists([active]) }).path).toBe("/img/claude")
    // stored but the file is gone: the image, not a missing binary
    expect(resolveClaudeExecutable({ imagePath: "/img/claude", root: "/p", state: { ...EMPTY_CLAUDE_CODE_STATE, active: "2.1.332" }, exists: exists([]) })).toEqual({ path: "/img/claude", source: "image", version: null })
  })

  it("never lets a tampered state name a path outside the versions folder", () => {
    const state = normalizeClaudeCodeState({ active: "../../etc", previous: { version: "x/../y" }, activatedAt: "now", downloads: { "../a": 1, "2.1.330": 5 } })
    expect(state).toEqual({ active: null, previous: null, activatedAt: null, downloads: { "2.1.330": 5 } })
  })
})

describe("update", () => {
  it("downloads, proves, then switches; keeps the image as the rollback target and reports the model change", async () => {
    const { manager, calls } = rig()
    const first = manager.startUpdate()
    expect(first.job).toMatchObject({ kind: "update", phase: "checking" })
    await manager.idle()
    const status = manager.status()
    expect(status.job).toMatchObject({ phase: "done", version: "2.1.332", unchanged: false, error: null })
    expect(status.job.change).toEqual({ before: MODELS.image, after: MODELS["2.1.332"] })
    expect(state.active).toBe("2.1.332")
    expect(state.previous).toEqual({ version: null })
    expect(status).toMatchObject({ activeVersion: "2.1.332", source: "update", previous: { version: null }, updateAvailable: false })
    expect(calls.download).toEqual(["2.1.332"])
    // the new binary was probed before it became active, the old one for the «before» list
    expect(calls.probe).toEqual([image, claudeCodeVersionBinary(root, "2.1.332")])
    expect(calls.activated).toBe(1)
  })

  it("reports its phases in order: checking, downloading, verifying, activating, done", async () => {
    const phases: string[] = []
    let manager: ReturnType<typeof rig>["manager"]
    const probe = vi.fn(async (binary: string) => { phases.push(manager.status().job.phase); return { version: binary === image ? "2.1.301" : "2.1.332", models: fable("Fable 5.3") } })
    const download = vi.fn(async (_version: string, dir: string) => { phases.push(manager.status().job.phase); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "claude"), "x"); return join(dir, "claude") })
    ;({ manager } = rig({ probe, download }))
    phases.push(manager.startUpdate().job.phase)
    await manager.idle()
    phases.push(manager.status().job.phase)
    expect(phases).toEqual(["checking", "downloading", "verifying", "verifying", "done"])
  })

  it("deletes a download whose probe fails, keeps the old version and says why", async () => {
    const { manager } = rig({ probe: async (binary) => { if (binary !== image) throw new ClaudeCodeError("probe-failed", "models: timed out"); return { version: "2.1.301", models: MODELS.image! } } })
    manager.startUpdate()
    await manager.idle()
    const status = manager.status()
    expect(status.job).toMatchObject({ phase: "failed", error: { code: "probe-failed", detail: "models: timed out" } })
    expect(existsSync(join(root, "2.1.332"))).toBe(false)
    expect(state.active).toBeNull()
    expect(status.activeVersion).toBe("2.1.301")
  })

  it("is a no-op when the active version is already the latest, and refuses a second update while one runs", async () => {
    install("2.1.332", 1)
    state = { ...state, active: "2.1.332" }
    const { manager, calls } = rig()
    manager.startUpdate()
    const second = manager.startUpdate()
    expect(second.job.phase).toBe("checking")
    await manager.idle()
    expect(manager.status().job).toMatchObject({ phase: "done", unchanged: true })
    expect(calls.download).toEqual([])
    expect(calls.activated).toBe(0)
    expect(calls.fetchLatest).toBe(1)
  })

  it("fails cleanly when the release lookup or the download fails", async () => {
    const lookup = rig({ latest: "bad" })
    const broken = createClaudeCodeManager({ root, imageBinary: () => image, imageVersion: () => null, readState: () => state, writeState: () => {}, readLatest: () => null, writeLatest: () => {}, fetchLatest: async () => { throw new ClaudeCodeError("lookup-failed", "HTTP 503") }, download: async () => "", probe: async () => ({ version: "", models: [] }), onActivated: () => {}, now: () => 1 })
    broken.startUpdate()
    await broken.idle()
    expect(broken.status().job).toMatchObject({ phase: "failed", error: { code: "lookup-failed" } })
    expect(lookup.manager.status().job.phase).toBe("idle")
    const download = rig({ download: async () => { throw new ClaudeCodeError("checksum-mismatch") } })
    download.manager.startUpdate()
    await download.manager.idle()
    expect(download.manager.status().job).toMatchObject({ phase: "failed", error: { code: "checksum-mismatch", detail: "" } })
    expect(state.active).toBeNull()
  })
})

describe("latest version lookups", () => {
  it("asks the bucket at most every 6 hours, and a forced check (card opened) at most once a minute", async () => {
    const { manager, calls } = rig()
    await manager.checkLatest()
    await manager.checkLatest()
    expect(calls.fetchLatest).toBe(1)
    clock += LATEST_FORCE_FLOOR_MS
    await manager.checkLatest({ force: true })
    expect(calls.fetchLatest).toBe(2)
    await manager.checkLatest({ force: true })
    expect(calls.fetchLatest).toBe(2)
    clock += LATEST_MAX_AGE_MS
    await manager.checkLatest()
    expect(calls.fetchLatest).toBe(3)
  })

  it("keeps the last answer when the bucket is unreachable", async () => {
    latestStored = { version: "2.1.331", checkedAt: 0 }
    const manager = createClaudeCodeManager({ root, imageBinary: () => image, imageVersion: () => "2.1.301", readState: () => state, writeState: () => {}, readLatest: () => latestStored, writeLatest: () => {}, fetchLatest: async () => { throw new Error("offline") }, download: async () => "", probe: async () => ({ version: "", models: [] }), onActivated: () => {}, now: () => 99 * LATEST_MAX_AGE_MS })
    const status = await manager.checkLatest()
    expect(status.latest?.version).toBe("2.1.331")
    expect(status.updateAvailable).toBe(true)
  })
})

describe("rollback and pruning", () => {
  it("switches back to the previous version, then forward again, probing the target first", async () => {
    install("2.1.330", 10)
    install("2.1.332", 20)
    state = { ...state, active: "2.1.332", previous: { version: "2.1.330" }, activatedAt: 5 }
    const { manager, calls } = rig()
    const back = await manager.rollback("previous")
    expect(back).toMatchObject({ activeVersion: "2.1.330", source: "update", previous: { version: "2.1.332" } })
    expect(back.job).toMatchObject({ kind: "rollback", phase: "done", version: "2.1.330" })
    expect(back.job.change).toEqual({ before: MODELS["2.1.332"], after: MODELS["2.1.330"] })
    expect(calls.probe[0]).toBe(claudeCodeVersionBinary(root, "2.1.330"))
    const forward = await manager.rollback("previous")
    expect(forward.activeVersion).toBe("2.1.332")
  })

  it("restores the image's own version and can come back to the update", async () => {
    install("2.1.332", 20)
    state = { ...state, active: "2.1.332", previous: { version: null } }
    const { manager } = rig()
    const status = await manager.rollback("image")
    expect(status).toMatchObject({ activeVersion: "2.1.301", source: "image", activatedAt: null, previous: { version: "2.1.332" } })
    expect(state.active).toBeNull()
    expect((await manager.rollback("previous")).activeVersion).toBe("2.1.332")
  })

  it("rolls back to any other downloaded version by number, and refuses what is not on disk", async () => {
    install("2.1.330", 10)
    install("2.1.331", 15)
    install("2.1.332", 20)
    state = { ...state, active: "2.1.332", previous: { version: "2.1.331" } }
    const { manager } = rig()
    expect((await manager.rollback("2.1.330")).activeVersion).toBe("2.1.330")
    await manager.rollback("2.1.399")
    expect(manager.status().job).toMatchObject({ phase: "failed", error: { code: "not-installed" } })
    expect(state.active).toBe("2.1.330")
  })

  it("refuses to switch to a version that fails its probe", async () => {
    install("2.1.330", 10)
    install("2.1.332", 20)
    state = { ...state, active: "2.1.332", previous: { version: "2.1.330" } }
    const { manager } = rig({ probe: async (binary) => { if (binary.includes("2.1.330")) throw new ClaudeCodeError("probe-failed", ""); return { version: "2.1.332", models: MODELS["2.1.332"]! } } })
    await manager.rollback("previous")
    expect(manager.status().job).toMatchObject({ phase: "failed", error: { code: "probe-failed" } })
    expect(state.active).toBe("2.1.332")
    expect(existsSync(join(root, "2.1.330"))).toBe(true)
  })

  it("has nothing to roll back to on a fresh server, and refuses while an update runs", async () => {
    const { manager } = rig()
    await expect(manager.rollback("previous")).rejects.toMatchObject({ code: "not-installed" })
    manager.startUpdate()
    await expect(manager.rollback("image")).rejects.toMatchObject({ code: "busy" })
    await manager.idle()
  })

  it(`keeps ${KEEP_VERSIONS} versions: the active one, the rollback target and the newest; deletes the rest`, async () => {
    for (const [index, version] of ["2.1.328", "2.1.329", "2.1.330", "2.1.331"].entries()) install(version, index + 1)
    state = { ...state, active: "2.1.331", previous: { version: "2.1.328" } }
    const { manager } = rig({ latest: "2.1.332" })
    manager.startUpdate()
    await manager.idle()
    // active 2.1.332, previous 2.1.331, then the newest of the rest
    expect(readdirSync(root).filter((name) => /^\d/.test(name)).sort()).toEqual(["2.1.330", "2.1.331", "2.1.332"])
    expect(Object.keys(state.downloads).sort()).toEqual(["2.1.330", "2.1.331", "2.1.332"])
    expect(state.previous).toEqual({ version: "2.1.331" })
  })

  it("never deletes the active version or the rollback target even when they are the oldest", async () => {
    install("2.1.320", 1)
    install("2.1.321", 2)
    install("2.1.331", 30)
    install("2.1.330", 29)
    state = { ...state, active: "2.1.320", previous: { version: "2.1.321" } }
    const { manager } = rig({ latest: "2.1.332" })
    // update activates 2.1.332: previous becomes 2.1.320; 2.1.321 is now the oldest of the others
    manager.startUpdate()
    await manager.idle()
    const left = readdirSync(root).filter((name) => /^\d/.test(name)).sort()
    expect(left).toContain("2.1.332")
    expect(left).toContain("2.1.320")
    expect(left).toHaveLength(KEEP_VERSIONS)
  })
})

describe("official source and checksums", () => {
  it("uses the same release bucket as scripts/download-claude-binary.mjs", () => {
    const script = readFileSync(join(__dirname, "../../../../../scripts/download-claude-binary.mjs"), "utf8")
    const base = /const DIST_BASE =\s*"([^"]+)"/.exec(script)?.[1]
    expect(base).toBe(CLAUDE_CODE_DIST_BASE)
  })

  it("reads the latest version only from a plain x.y.z answer", async () => {
    const answer = (text: string, ok = true) => (async () => new Response(text, { status: ok ? 200 : 503 })) as never
    await expect(fetchLatestClaudeCodeVersion(answer("2.1.332\n"))).resolves.toBe("2.1.332")
    await expect(fetchLatestClaudeCodeVersion(answer("<html>"))).rejects.toMatchObject({ code: "lookup-failed" })
    await expect(fetchLatestClaudeCodeVersion(answer("2.1.332", false))).rejects.toMatchObject({ code: "lookup-failed" })
  })

  const bucket = (body: string, checksum: string) => (async (url: string) => {
    if (url.endsWith("manifest.json")) return new Response(JSON.stringify({ platforms: { "linux-x64": { checksum } } }))
    return new Response(body)
  }) as never

  it("keeps a file whose SHA-256 matches the manifest, executable, and nothing else", async () => {
    const body = "claude-binary"
    const dest = join(root, "2.1.332")
    const path = await downloadClaudeCode({ version: "2.1.332", destDir: dest, platformKey: "linux-x64", fetchImpl: bucket(body, createHash("sha256").update(body).digest("hex")) })
    expect(readFileSync(path, "utf8")).toBe(body)
    expect(readdirSync(dest)).toEqual(["claude"])
  })

  it("deletes the file and reports a mismatch when the checksum differs", async () => {
    const dest = join(root, "2.1.332")
    await expect(downloadClaudeCode({ version: "2.1.332", destDir: dest, platformKey: "linux-x64", fetchImpl: bucket("tampered", "0".repeat(64)) })).rejects.toMatchObject({ code: "checksum-mismatch" })
    expect(readdirSync(dest)).toEqual([])
  })

  it("refuses a manifest without a checksum, an unsupported platform and a non-version", async () => {
    await expect(downloadClaudeCode({ version: "2.1.332", destDir: join(root, "a"), platformKey: "linux-x64", fetchImpl: bucket("x", "") })).rejects.toMatchObject({ code: "download-failed" })
    await expect(downloadClaudeCode({ version: "2.1.332", destDir: join(root, "b"), platformKey: null, fetchImpl: bucket("x", "") })).rejects.toMatchObject({ code: "unsupported-platform" })
    await expect(downloadClaudeCode({ version: "../x", destDir: join(root, "c"), platformKey: "linux-x64", fetchImpl: bucket("x", "") })).rejects.toBeInstanceOf(ClaudeCodeError)
  })
})

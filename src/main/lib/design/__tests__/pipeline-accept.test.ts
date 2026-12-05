/**
 * The build status of a screen as the tab reads it, and the owner's acceptance: what makes a screen planned, in progress, built, drifted
 * or accepted, and what ends an acceptance (an edit of the screen file, a newer or a vanished picture).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AssetStore, createMemoryAssetRepository } from "../../assets/service"
import { emptyDesignScan, type DesignScan } from "../../../../shared/design-scan"
import { memoryKv, type MemoryKv } from "../../structure/__tests__/memory-kv"
import { buildDesignSnapshot } from "../snapshot"
import { acceptScreenNow, commentScreenNow, unacceptScreenNow } from "../pipeline/accept"
import { claimScreens, saveScan } from "../profile-store"
import { registerDesignTask, loadPipelineState, notesOf } from "../pipeline/state"
import { computePipeline } from "../pipeline/status"
import { runDesignChecks } from "../checks"
import { attachShot, type ShotDeps } from "../shots"
import { readDesignModel, writeDesignFile } from "../store"
import { brandFixture, canon, cleanupRoots, componentFixture, screenFixture, tempRoot } from "./helpers"

cleanupRoots()

const S = "screen:web/orders.list"
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png")])
const NOW = 5_000_000

let dir: string
let kv: MemoryKv
let store: AssetStore
let shots: ShotDeps
let n = 0

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "design-accept-"))
  kv = memoryKv()
  store = new AssetStore({ roots: () => ({ assets: join(dir, "assets"), staging: join(dir, "staging") }), repo: createMemoryAssetRepository() })
  shots = { sqlite: kv, now: () => NOW, assets: () => store, previewRoots: () => [join(dir, "preview")] }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** A clean design: brand, a component and one screen the scan can find. */
async function design(root: string, screenExtra: Record<string, unknown> = {}) {
  await writeDesignFile(root, "brand.json", canon("brand", brandFixture()))
  await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
  await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture("orders.list", { source: { file: "src/orders.tsx" }, ...screenExtra })))
}

const found = (over: Partial<DesignScan> = {}): DesignScan => ({
  ...emptyDesignScan(9), stacks: ["react-router"],
  routes: [{ id: "r-orders", app: "web", route: "/orders", file: "src/orders.tsx", kind: "react-router", confidence: "high" }], ...over,
})

async function shot(state = "ready", viewport: "phone" | "tablet" | "desktop" = "desktop", theme: "light" | "dark" = "light") {
  mkdirSync(join(dir, "preview", "chat-1"), { recursive: true })
  const path = join(dir, "preview", "chat-1", `shot-${++n}.png`)
  writeFileSync(path, PNG)
  return attachShot({ projectId: "p1", chatId: "chat-1", screen: S, declaredStates: [], state, viewport, theme, path }, shots)
}

const statusOf = async (root: string) => {
  const loaded = await readDesignModel(root)
  return computePipeline({ loaded, projectId: "p1", now: NOW, reports: runDesignChecks(loaded), sqlite: kv, shots }).screens.find((s) => s.key === S)!
}
const loadedOf = (root: string) => readDesignModel(root)
const accept = async (root: string, over: Record<string, unknown> = {}) => acceptScreenNow({ projectId: "p1", loaded: await loadedOf(root), screen: S, now: NOW, sqlite: kv, shots, ...over })

describe("the build status of a screen", () => {
  it("is planned until the scan finds the screen's code (a source named in the design is only a plan)", async () => {
    const root = tempRoot()
    await design(root)
    expect((await statusOf(root)).status).toBe("planned")
    saveScan("p1", found({ routes: [] }), kv)
    expect((await statusOf(root)).status).toBe("planned")
    saveScan("p1", found(), kv)
    expect((await statusOf(root)).status).toBe("built")
  })

  it("is in progress while an agent holds the screen, and while its build task runs", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found(), kv)
    claimScreens("p1", "task-chat", [S], undefined, NOW, kv)
    expect((await statusOf(root)).status).toBe("in_progress")
    kv.data.delete("design.claims.v1:p1")
    expect((await statusOf(root)).status).toBe("built")
    registerDesignTask("p1", { key: "design-build:screen:web-orders.list:aaaaaaaaaa", taskId: "t1", taskChatId: "task-chat", kind: "screen", screen: S, status: "running", at: 1 }, kv)
    expect(await statusOf(root)).toMatchObject({ status: "in_progress", task: { id: "t1", status: "running" } })
    // a task that is only queued (waiting for its prerequisites) is not in progress yet; a finished one is not either
    registerDesignTask("p1", { key: "design-build:screen:web-orders.list:aaaaaaaaaa", taskId: "t1", taskChatId: "task-chat", kind: "screen", screen: S, status: "queued", at: 1 }, kv)
    expect((await statusOf(root)).status).toBe("built")
    registerDesignTask("p1", { key: "design-build:screen:web-orders.list:aaaaaaaaaa", taskId: "t1", taskChatId: "task-chat", kind: "screen", screen: S, status: "done", at: 1 }, kv)
    expect((await statusOf(root)).status).toBe("built")
  })

  it("is drifted when the code found no longer matches the design: an unplanned call, or a blocking finding in the schema", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found({ drift: [{ id: "d1", status: "unplanned-call", subject: `${S}:endpoint:GET /api/secret`, message: "calls a request the design does not list" }] }), kv)
    expect((await statusOf(root)).status).toBe("drifted")
    // a guess is not a fact; token drift and raw values are reported elsewhere and do not move the screen
    saveScan("p1", found({ drift: [
      { id: "d2", status: "state-not-found", subject: `${S}#loading`, message: "maybe", probable: true },
      { id: "d3", status: "raw-value", subject: "src/orders.tsx", message: "raw colours" },
      { id: "d4", status: "token-diverged", subject: "token:color.accent", message: "differs" },
    ] }), kv)
    expect((await statusOf(root)).status).toBe("built")
    // a blocking schema finding: the error state is not described
    await design(root, { states: [{ id: "ready" }] })
    expect((await statusOf(root)).status).toBe("drifted")
  })

  it("counts planned and in-progress screens as unbuilt and built ones as waiting for the owner", async () => {
    const root = tempRoot()
    await design(root)
    await writeDesignFile(root, "screens/web/other.json", canon("screen", screenFixture("other", { route: "/other" })))
    saveScan("p1", found(), kv)
    const loaded = await readDesignModel(root)
    const view = computePipeline({ loaded, projectId: "p1", now: NOW, reports: runDesignChecks(loaded), sqlite: kv, shots })
    expect(view.counts).toMatchObject({ total: 2, planned: 1, built: 1, unbuilt: 1, awaiting: 1 })
    expect(view.buildable).toBe(0) // nothing approved yet
  })

  it("rides along in design.get (the snapshot) with shots, thumbnail and notes per screen", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found(), kv)
    const s1 = await shot()
    commentScreenNow({ projectId: "p1", loaded: await loadedOf(root), screen: S, text: "make the title bigger", now: NOW, sqlite: kv })
    const { snapshot } = await buildDesignSnapshot({ projectId: "p1", root, now: NOW, sqlite: kv })
    const view = snapshot.pipeline.screens.find((s) => s.key === S)!
    expect(view).toMatchObject({ status: "built", shots: 1, thumbnail: `gora-asset://${s1.shot.assetId}`, notesTotal: 1 })
    expect(view.notes[0]).toMatchObject({ text: "make the title bigger", kind: "comment" })
    expect(snapshot.pipeline.counts.awaiting).toBe(1)
  })
})

describe("the owner's acceptance", () => {
  it("accepts a built screen with its file hash and the pictures it was shown, and the status reads accepted", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found(), kv)
    const a = await shot("ready")
    const b = await shot("loading", "phone")
    const out = await accept(root, { comment: "good", seenShotIds: [b.shot.id, a.shot.id] })
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.acceptance).toMatchObject({ screen: S, shotIds: [a.shot.id, b.shot.id].sort(), comment: "good", at: NOW })
    expect(out.acceptance.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(out.view).toMatchObject({ status: "accepted", acceptance: "valid", acceptedAt: NOW })
    expect(notesOf(loadPipelineState("p1", kv), S)).toEqual([expect.objectContaining({ kind: "accepted", text: "good" })])
    expect((await statusOf(root)).status).toBe("accepted")
  })

  it("an edit of the screen file ends it: the screen reads built again", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found(), kv)
    await shot()
    expect((await accept(root)).ok).toBe(true)
    expect((await statusOf(root)).status).toBe("accepted")
    // a one-word edit of the purpose
    await design(root, { purpose: "See today's orders, now with a filter" })
    expect(await statusOf(root)).toMatchObject({ status: "built", acceptance: "design-changed" })
  })

  it("a newer picture ends it, whether it replaces a slot or adds a new one; a vanished one does too", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found(), kv)
    await shot("ready")
    expect((await accept(root)).ok).toBe(true)
    await shot("ready") // the same slot: a newer picture
    expect(await statusOf(root)).toMatchObject({ status: "built", acceptance: "shots-changed" })
    expect((await accept(root)).ok).toBe(true)
    expect((await statusOf(root)).status).toBe("accepted")
    await shot("loading", "phone") // a new slot
    expect((await statusOf(root)).status).toBe("built")
    expect((await accept(root)).ok).toBe(true)
    const [one] = (await import("../shots")).loadShots("p1", kv)
    store.remove(one!.assetId) // the picture is gone from disk
    expect(await statusOf(root)).toMatchObject({ status: "built", acceptance: "shots-changed", shots: 1 })
  })

  it("an accepted screen that someone claims again is in progress; the acceptance is not lost until the file or a shot changes", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found(), kv)
    await shot()
    expect((await accept(root)).ok).toBe(true)
    claimScreens("p1", "task-chat", [S], undefined, NOW, kv)
    expect(await statusOf(root)).toMatchObject({ status: "in_progress", acceptance: "valid" })
    kv.data.delete("design.claims.v1:p1")
    expect((await statusOf(root)).status).toBe("accepted")
  })

  it("is refused for a screen that is not built, drifted, unknown, or has no pictures (unless the owner says so)", async () => {
    const root = tempRoot()
    await design(root)
    expect(await accept(root)).toMatchObject({ ok: false, code: "not-built" })
    saveScan("p1", found(), kv)
    expect(await accept(root)).toMatchObject({ ok: false, code: "no-shots" })
    const bare = await accept(root, { withoutShots: true })
    expect(bare.ok).toBe(true)
    if (bare.ok) expect(bare.acceptance).toMatchObject({ shotIds: [], withoutShots: true })
    expect(await accept(root, { screen: "screen:web/nope" })).toMatchObject({ ok: false, code: "no-screen" })
    saveScan("p1", found({ drift: [{ id: "d1", status: "binding-without-call", subject: `${S}:endpoint:GET /api/orders`, message: "no call" }] }), kv)
    expect(await accept(root, { withoutShots: true })).toMatchObject({ ok: false, code: "not-built" })
  })

  it("is refused when the pictures changed while the owner was looking", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found(), kv)
    const seen = await shot("ready")
    await shot("loading", "phone")
    expect(await accept(root, { seenShotIds: [seen.shot.id] })).toMatchObject({ ok: false, code: "shots-changed" })
  })

  it("taking the acceptance back keeps the comment on the card as what to fix", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found(), kv)
    await shot()
    await accept(root)
    const out = unacceptScreenNow({ projectId: "p1", loaded: await loadedOf(root), screen: S, comment: "the empty state is missing", now: NOW + 1, sqlite: kv, shots })
    expect(out).toMatchObject({ ok: true, wasAccepted: true, view: { status: "built", acceptance: "none", notesTotal: 1 } })
    expect(notesOf(loadPipelineState("p1", kv), S).map((x) => [x.kind, x.text])).toEqual([["unaccepted", "the empty state is missing"]])
    // taking back what was not accepted still records the note, and says it was not accepted
    const again = unacceptScreenNow({ projectId: "p1", loaded: await loadedOf(root), screen: S, comment: "and the error one", now: NOW + 2, sqlite: kv, shots })
    expect(again).toMatchObject({ ok: true, wasAccepted: false })
    expect(unacceptScreenNow({ projectId: "p1", loaded: await loadedOf(root), screen: "screen:web/nope", now: NOW, sqlite: kv })).toMatchObject({ ok: false, code: "no-screen" })
  })

  it("a comment on the card changes nothing about the acceptance", async () => {
    const root = tempRoot()
    await design(root)
    saveScan("p1", found(), kv)
    await shot()
    await accept(root)
    expect(commentScreenNow({ projectId: "p1", loaded: await loadedOf(root), screen: S, text: "nice", now: NOW, sqlite: kv })).toMatchObject({ ok: true, note: { kind: "comment" } })
    expect((await statusOf(root)).status).toBe("accepted")
  })

  it("the notes are capped per screen, oldest first", async () => {
    const root = tempRoot()
    await design(root)
    const loaded = await loadedOf(root)
    for (let i = 0; i < 35; i++) commentScreenNow({ projectId: "p1", loaded, screen: S, text: `note ${i}`, now: NOW + i, sqlite: kv })
    const notes = notesOf(loadPipelineState("p1", kv), S)
    expect(notes).toHaveLength(30)
    expect(notes[0]!.text).toBe("note 5")
    expect(notes[29]!.text).toBe("note 34")
  })
})

import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { memoryKv } from "../../structure/__tests__/memory-kv"
import { approveStage, loadApprovals, revokeStage, stageStates } from "../approval"
import { claimScreens, claimOn, loadClaims, releaseScreens } from "../profile-store"
import { readDesignModel, writeDesignFile } from "../store"
import { brandFixture, canon, historyFixture, cleanupRoots, componentFixture, journeyFixture, screenFixture, tempRoot } from "./helpers"

cleanupRoots()

async function seeded() {
  const root = tempRoot()
  await writeDesignFile(root, "brand.json", canon("brand", brandFixture()))
  await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
  await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture()))
  await writeDesignFile(root, "journeys/cancel.json", canon("journey", journeyFixture()))
  return root
}

describe("approval by content hash", () => {
  it("is proposed until the owner approves, then approved", async () => {
    const root = await seeded()
    const kv = memoryKv()
    const before = stageStates(await readDesignModel(root), loadApprovals("p", kv))
    expect(before.brand.status).toBe("proposed")
    expect(before.ux.status).toBe("proposed")
    const r = approveStage("p", "brand", await readDesignModel(root), 5000, kv)
    expect(r.ok).toBe(true)
    const after = stageStates(await readDesignModel(root), loadApprovals("p", kv))
    expect(after.brand).toMatchObject({ status: "approved", approvedAt: 5000, changedSinceApproval: false })
    expect(after.ux.status).toBe("proposed")
    expect(loadApprovals("p", kv).brand).toMatchObject({ stage: "brand", at: 5000 })
    expect(loadApprovals("p", kv).brand?.hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it("any change to a stage file, even whitespace, makes it proposed again; other stages are unaffected", async () => {
    const root = await seeded()
    const kv = memoryKv()
    approveStage("p", "brand", await readDesignModel(root), 1, kv)
    approveStage("p", "ux", await readDesignModel(root), 1, kv)
    // a component (stage brand) changes
    await writeDesignFile(root, "components/button.json", canon("component", { ...componentFixture(), purpose: "Changed" }))
    let s = stageStates(await readDesignModel(root), loadApprovals("p", kv))
    expect(s.brand).toMatchObject({ status: "proposed", changedSinceApproval: true })
    expect(s.ux.status).toBe("approved")
    // re-approving the new content works; a trailing space in a screen file breaks the ux approval
    approveStage("p", "brand", await readDesignModel(root), 2, kv)
    writeFileSync(join(root, ".gora/design/screens/web/orders.list.json"), canon("screen", screenFixture()) + " ")
    s = stageStates(await readDesignModel(root), loadApprovals("p", kv))
    expect(s.brand.status).toBe("approved")
    expect(s.ux).toMatchObject({ status: "proposed", changedSinceApproval: true })
  })

  it("a new, removed or reverted file changes the hash; reverting restores the approval", async () => {
    const root = await seeded()
    const kv = memoryKv()
    approveStage("p", "ux", await readDesignModel(root), 1, kv)
    await writeDesignFile(root, "screens/web/other.json", canon("screen", screenFixture("other")))
    expect(stageStates(await readDesignModel(root), loadApprovals("p", kv)).ux.status).toBe("proposed")
    const { deleteDesignFile } = await import("../store")
    await deleteDesignFile(root, "screens/web/other.json")
    expect(stageStates(await readDesignModel(root), loadApprovals("p", kv)).ux.status).toBe("approved")
  })

  it("the manifest and the brand history are outside both stages", async () => {
    const root = await seeded()
    const kv = memoryKv()
    approveStage("p", "brand", await readDesignModel(root), 1, kv)
    approveStage("p", "ux", await readDesignModel(root), 1, kv)
    await writeDesignFile(root, "design.json", canon("manifest", { version: 1, apps: [{ id: "web", kind: "web" }] }))
    await writeDesignFile(root, "brand.options/20261201-100000.json", canon("brandOption", historyFixture()))
    const s = stageStates(await readDesignModel(root), loadApprovals("p", kv))
    expect([s.brand.status, s.ux.status]).toEqual(["approved", "approved"])
  })

  it("refuses an empty stage and a stage with an invalid file; revoking returns it to proposed", async () => {
    const empty = tempRoot()
    expect(approveStage("p", "brand", await readDesignModel(empty), 1, memoryKv())).toMatchObject({ ok: false })
    const root = await seeded()
    mkdirSync(join(root, ".gora/design/screens/web"), { recursive: true })
    writeFileSync(join(root, ".gora/design/screens/web/broken.json"), "{ nope")
    const kv = memoryKv()
    const refused = approveStage("p", "ux", await readDesignModel(root), 1, kv)
    expect(refused).toMatchObject({ ok: false })
    expect((refused as { error: string }).error).toMatch(/broken\.json/)
    expect(loadApprovals("p", kv).ux).toBeUndefined()
    // the invalid file is in the brand stage? no: brand is approvable
    expect(approveStage("p", "brand", await readDesignModel(root), 1, kv).ok).toBe(true)
    revokeStage("p", "brand", kv)
    expect(stageStates(await readDesignModel(root), loadApprovals("p", kv)).brand.status).toBe("proposed")
  })

  it("ignores a corrupt stored value (reads as nothing approved)", async () => {
    const root = await seeded()
    const kv = memoryKv()
    kv.data.set("design.approvals.v1:p", "{not json")
    expect(loadApprovals("p", kv)).toEqual({})
    kv.data.set("design.approvals.v1:p", JSON.stringify({ brand: { stage: "brand", hash: "short", at: 1 } }))
    expect(loadApprovals("p", kv)).toEqual({})
    expect(stageStates(await readDesignModel(root), loadApprovals("p", kv)).brand.status).toBe("proposed")
  })
})

describe("claims", () => {
  const S = "screen:web/orders.list"
  it("claims, renews, refuses a screen held by another chat, releases, and ignores expired ones", () => {
    const kv = memoryKv()
    expect(claimScreens("p", "a", [S], "building", 1000, kv).claimed.map((c) => c.key)).toEqual([S])
    const other = claimScreens("p", "b", [S], undefined, 2000, kv)
    expect(other.claimed).toEqual([])
    expect(other.rejected[0]).toMatchObject({ key: S, heldBy: "a" })
    // the holder renews and keeps the original start
    const renewed = claimScreens("p", "a", [S], undefined, 5000, kv).claimed[0]!
    expect(renewed.since).toBe(1000)
    expect(claimOn("p", S, 5000, kv)?.by).toBe("a")
    expect(releaseScreens("p", "b", "all", 6000, kv)).toEqual([])
    expect(releaseScreens("p", "a", [S], 6000, kv)).toEqual([S])
    expect(loadClaims("p", 6000, kv)).toEqual([])
    claimScreens("p", "a", [S], undefined, 1000, kv)
    expect(loadClaims("p", 1000 + 6 * 3_600_000 + 1, kv)).toEqual([])
    expect(claimScreens("p", "b", [S], undefined, 1000 + 6 * 3_600_000 + 1, kv).claimed).toHaveLength(1)
  })
})
